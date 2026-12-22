package com.multipublish.mobile.publish

import android.app.Activity
import android.net.Uri
import android.os.SystemClock
import android.view.ViewGroup
import com.multipublish.mobile.data.Account
import com.multipublish.mobile.data.AccountStatus
import com.multipublish.mobile.data.AppRepository
import com.multipublish.mobile.data.Draft
import com.multipublish.mobile.data.PublishOutcome
import com.multipublish.mobile.data.PublishTask
import com.multipublish.mobile.data.TaskStatus
import com.multipublish.mobile.platform.PlatformPlugin
import com.multipublish.mobile.platform.PlatformPluginConfig
import com.multipublish.mobile.platform.Platforms
import com.multipublish.mobile.platform.formatScheduleTime
import com.multipublish.mobile.platform.titleForPlatform
import com.multipublish.mobile.platform.topicsForPlatform
import com.multipublish.mobile.util.MediaUtils
import com.multipublish.mobile.web.DomScript
import com.multipublish.mobile.web.ManagedWebView
import com.multipublish.mobile.web.WebTools
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** manual = true 表示页面已产生不确定副作用或遇到登录/入口问题，需要人工确认，可改用官方 App 兜底 */
class PublishException(message: String, val manual: Boolean = false) : RuntimeException(message)

/** 平台无关的发布流水线：具体选择器、成功判定、定时/原创差异都由 PlatformPlugin 及其前端脚本提供 */
class PublishEngine(
    private val activity: Activity,
    private val task: PublishTask,
    private val container: ViewGroup? = null,
) {
    private val appContext = activity.applicationContext
    private var mw: ManagedWebView? = null
    private val draft: Draft get() = task.draft

    private fun log(line: String) {
        AppRepository.appendLog(task.id, line)
    }

    private fun stage(name: String, message: String? = null) {
        AppRepository.setTaskProgress(task.id, name, message)
    }

    private fun mark(status: TaskStatus, stageName: String, message: String) {
        AppRepository.updateTask(task.id) { it.copy(status = status, stage = stageName, message = message) }
    }

    suspend fun run(): PublishOutcome = withContext(Dispatchers.Main.immediate) {
        val builtin = Platforms.plugin(task.platformId)
        val config = Platforms.config(task.platformId)
        val def = builtin?.def ?: Platforms.get(task.platformId)
        if (def == null || (builtin == null && config == null)) {
            mark(TaskStatus.FAILED, "失败", "平台插件未安装或已失效：${task.platformId}")
            return@withContext PublishOutcome.FAILED
        }
        val account = AppRepository.accountById(task.accountId)
        if (account == null) {
            mark(TaskStatus.MANUAL_REQUIRED, "需人工处理", "账号已删除，可使用下方「手机 App 发布」或重新创建任务")
            return@withContext PublishOutcome.MANUAL_REQUIRED
        }
        val videoUri = MediaUtils.resolveWebUri(appContext, draft.videoUri)
        if (videoUri == null) {
            mark(TaskStatus.FAILED, "失败", "草稿视频文件已失效，请编辑草稿重新选择视频")
            return@withContext PublishOutcome.FAILED
        }
        AppRepository.updateTask(task.id) {
            it.copy(status = TaskStatus.RUNNING, stage = "准备发布", message = "")
        }
        AppRepository.appendLog(task.id, "开始自动发布到 ${def.name}，账号：${account.name}")

        var outcome: PublishOutcome
        try {
            val web = ManagedWebView(activity, account.profileName, DomScript.helper(appContext, def.id))
            mw = web
            container?.addView(web.webView)
            outcome = if (config != null) {
                executeConfig(config, account, videoUri, web)
            } else {
                execute(builtin!!, account, videoUri, web)
            }
        } catch (e: CancellationException) {
            AppRepository.appendLog(task.id, "任务已中止")
            mark(TaskStatus.CANCELED, "已取消", "用户中止了发布队列")
            throw e
        } catch (e: PublishException) {
            AppRepository.appendLog(task.id, "中断：${e.message}")
            if (e.manual) {
                mark(TaskStatus.MANUAL_REQUIRED, "需人工处理", e.message ?: "需要人工处理")
                outcome = PublishOutcome.MANUAL_REQUIRED
            } else {
                mark(TaskStatus.FAILED, "失败", e.message ?: "发布失败")
                outcome = PublishOutcome.FAILED
            }
        } catch (t: Throwable) {
            val msg = t.message?.takeIf { it.isNotBlank() } ?: t.javaClass.simpleName
            AppRepository.appendLog(task.id, "异常：$msg")
            mark(TaskStatus.FAILED, "失败", "发布异常：$msg")
            outcome = PublishOutcome.FAILED
        } finally {
            val web = mw
            mw = null
            if (web != null) {
                runCatching { container?.removeView(web.webView) }
                runCatching { web.destroy() }
            }
        }
        outcome
    }

    private suspend fun executeConfig(
        plugin: PlatformPluginConfig,
        account: Account,
        videoUri: Uri,
        web: ManagedWebView,
    ): PublishOutcome {
        stage("准备发布", "正在准备${plugin.name}发布任务…")
        log("正在准备${plugin.name}发布任务…")
        if (draft.scheduledAt > 0L) {
            throw PublishException("[${plugin.name}] 自定义插件暂不支持定时发布，请取消定时时间后重新发布")
        }
        if ("video" !in plugin.contentTypes) {
            val msg = "${plugin.name}插件未声明支持视频发布"
            log(msg)
            mark(TaskStatus.MANUAL_REQUIRED, "需人工处理", msg)
            return PublishOutcome.MANUAL_REQUIRED
        }
        stage("打开创作平台", "正在进入${plugin.name}发布页面")
        log("正在进入${plugin.name}发布页面")
        var loaded = false
        var lastFailure = "加载超时"
        for (attempt in 1..3) {
            log("加载发布页（第 $attempt 次）：${plugin.publishUrl}")
            loaded = web.loadUrlAndWait(plugin.publishUrl, 65_000L)
            if (loaded) break
            lastFailure = web.lastError() ?: "加载超时"
            log("页面加载失败：$lastFailure")
            if (attempt < 3) delay(5000)
        }
        if (!loaded) {
            throw PublishException("[${plugin.name}] 加载发布页失败：$lastFailure")
        }
        log("开始执行插件步骤（共 ${plugin.publish.steps.size} 步）")
        val runner = PluginRecipeRunner(
            web = web,
            plugin = plugin,
            draft = draft,
            videoUri = videoUri,
            appContext = appContext,
            log = { log(it) },
            stage = { name, message -> stage(name, message) },
        )
        return when (val result = runner.run()) {
            is PluginRecipeRunner.Result.Success -> {
                log("插件步骤执行完成，核验通过")
                mark(TaskStatus.SUCCESS, "已发布", result.message)
                PublishOutcome.SUCCESS
            }
            is PluginRecipeRunner.Result.ManualRequired -> {
                log("插件步骤执行完成，需要人工确认")
                mark(TaskStatus.MANUAL_REQUIRED, "需人工处理", result.message)
                PublishOutcome.MANUAL_REQUIRED
            }
        }
    }

    private suspend fun execute(
        plugin: PlatformPlugin,
        account: Account,
        videoUri: Uri,
        web: ManagedWebView,
    ): PublishOutcome {
        val def = plugin.def
        openPublishPage(plugin, account, web)
        waitForUploadEntry(plugin, videoUri, web)
        waitEditorReady(web)
        fillContentWithRetry(plugin, web)
        waitUploadDone(web)
        if (def.supportsCover) {
            runCatching { uploadCover(plugin, web) }.onFailure { log("封面上传跳过：${it.message}") }
        }
        if (plugin.refillAfterUpload) {
            delay(1500)
            fillContentWithRetry(plugin, web, timeoutMs = 12_000L, strict = true)
        }
        val scheduled = draft.scheduledAt > 0L
        if (scheduled) {
            val invalid = plugin.validateSchedule(draft.scheduledAt)
            if (invalid != null) throw PublishException(invalid)
            configureSchedule(web)
        }
        if (draft.declareOriginal) applyOriginal(plugin, web)
        delay(800)
        submitForm(scheduled, web)
        if (scheduled) {
            stage("提交定时发布")
            val accepted = waitSubmitEvidence(web, timeoutMs = 30_000L)
            if (!accepted) {
                throw PublishException("未确认定时发布提交成功，请到平台或官方 App 核对", manual = true)
            }
            mark(
                TaskStatus.SUCCESS,
                "已提交",
                "已设为定时发布 ${formatScheduleTime(draft.scheduledAt)}，请在平台核对定时设置",
            )
            log("定时发布提交成功：${formatScheduleTime(draft.scheduledAt)}")
            return PublishOutcome.SUCCESS
        }
        stage("等待发布结果")
        val submitted = waitSubmitEvidence(web, timeoutMs = 45_000L)
        if (!submitted) {
            throw PublishException("未检测到发布成功提示，请到作品管理页核对，或使用「手机 App 发布」兜底", manual = true)
        }
        stage("核验作品")
        val verified = verifyInManager(plugin, web)
        if (verified) {
            mark(TaskStatus.SUCCESS, "已发布", "作品管理页核验通过，已发布到 ${def.name}")
            log("发布成功，作品管理页核验通过")
            return PublishOutcome.SUCCESS
        }
        mark(TaskStatus.MANUAL_REQUIRED, "需人工处理", "已提交，但未在作品管理页核验到标题，请人工确认")
        return PublishOutcome.MANUAL_REQUIRED
    }

    private suspend fun openPublishPage(plugin: PlatformPlugin, account: Account, web: ManagedWebView) {
        val def = plugin.def
        stage("打开创作平台")
        var loaded = false
        for (attempt in 1..2) {
            log("加载发布页（第 $attempt 次）：${def.publishUrl}")
            loaded = web.loadUrlAndWait(def.publishUrl, 65_000L)
            if (loaded) break
            val err = web.lastError()
            log(if (err != null) "页面加载失败：$err" else "页面加载超时，准备重试")
            delay(1500)
        }
        if (!loaded && web.currentUrl().isBlank()) {
            throw PublishException("无法打开${def.name}创作平台，请检查网络连接")
        }
        delay(1800)

        stage("检查登录状态")
        var snapshot: WebTools.LoginSnapshot? = null
        var loggedIn = false
        var candidate: Boolean? = null
        var stableCount = 0
        val deadline = SystemClock.elapsedRealtime() + 30_000L
        while (SystemClock.elapsedRealtime() < deadline) {
            val snap = runCatching { WebTools.probeLogin(web, account) }.getOrNull()
            if (snap != null) {
                if (snap.result.pending) {
                    candidate = null
                    stableCount = 0
                } else {
                    val decision = snap.result.loggedIn
                    if (candidate == decision) stableCount += 1 else {
                        candidate = decision
                        stableCount = 1
                    }
                    // 页面可能先渲染“加载中”或公开落地页，连续两次一致才采信
                    if (stableCount >= 2) {
                        snapshot = snap
                        loggedIn = decision
                        break
                    }
                }
            }
            delay(1200)
        }
        if (!loggedIn) {
            AppRepository.setAccountStatus(account.id, AccountStatus.LOGGED_OUT)
            throw PublishException(
                "${def.name}账号「${account.name}」未登录或登录已失效，请先在账号页重新登录，或使用「手机 App 发布」兜底",
                manual = true,
            )
        }
        val detected = snapshot?.name.orEmpty()
        AppRepository.setAccountStatus(account.id, AccountStatus.LOGGED_IN, detected.takeIf { it.isNotBlank() })
        log("登录状态正常" + if (detected.isNotBlank()) "：$detected" else "")
    }

    private suspend fun waitForUploadEntry(plugin: PlatformPlugin, videoUri: Uri, web: ManagedWebView) {
        stage("上传视频")
        val meta = buildString {
            append(draft.videoName.ifBlank { draft.videoUri })
            if (draft.durationMs > 0) append("（${draft.durationMs / 1000}s）")
        }
        log("准备上传视频：$meta")
        val textsJson = JSONArray(plugin.uploadEntryTexts).toString()
        val deadline = SystemClock.elapsedRealtime() + 80_000L
        var round = 0
        var lastLog = 0L
        while (SystemClock.elapsedRealtime() < deadline) {
            round++
            val direct = web.uploadWithChooser(
                uri = videoUri,
                trigger = { web.call("function(){ return __mp.clickFileInput('video'); }") },
                chooserTimeoutMs = 4000L,
            )
            if (direct.delivered) {
                log("已通过文件控件提交视频（第 $round 轮）")
                return
            }
            val viaText = web.uploadWithChooser(
                uri = videoUri,
                trigger = {
                    web.call("function(){ return __mp.clickText($textsJson, { exact: false, preferBottom: false }); }")
                },
                chooserTimeoutMs = 4500L,
            )
            if (viaText.delivered) {
                log("已通过上传入口提交视频：${viaText.click.optString("text")}")
                return
            }
            val now = SystemClock.elapsedRealtime()
            if (now - lastLog > 15_000L) {
                lastLog = now
                log("等待 ${plugin.def.name} 上传入口响应…（第 $round 轮）")
            }
            if (round % 4 == 0) {
                val nav = runCatching {
                    web.call("function(){ return __mp.clickText(['发布作品','发布视频','上传视频','投稿'], { exact: true, preferBottom: false }); }")
                }.getOrNull()
                if (nav?.optBoolean("clicked") == true) delay(2500)
            }
            delay(1500)
        }
        throw PublishException("未找到视频上传入口，页面可能改版或账号权限异常，可使用「手机 App 发布」兜底", manual = true)
    }

    private suspend fun waitEditorReady(web: ManagedWebView) {
        stage("等待编辑器就绪")
        log("等待发布编辑器加载…")
        val started = SystemClock.elapsedRealtime()
        val deadline = started + 190_000L
        var lastLog = 0L
        while (SystemClock.elapsedRealtime() < deadline) {
            val res = runCatching {
                web.call("function(){ return { ready: __mp.editorReady() ? true : false, up: __mp.uploadStatus() }; }")
            }.getOrNull()
            if (res != null) {
                val up = res.optJSONObject("up") ?: JSONObject()
                if (up.optBoolean("failed")) {
                    throw PublishException(
                        "视频上传失败：${up.optString("errorMatch").ifBlank { "平台提示上传失败" }}，可检查视频格式或使用「手机 App 发布」兜底",
                    )
                }
                if (res.optBoolean("ready")) {
                    log("编辑器已就绪（用时 ${(SystemClock.elapsedRealtime() - started) / 1000}s）")
                    return
                }
                val now = SystemClock.elapsedRealtime()
                if (now - lastLog > 25_000L) {
                    lastLog = now
                    val tail = if (up.optBoolean("uploading")) "视频上传/转码中" else "页面处理中"
                    log("$tail，继续等待编辑器（已等待 ${(now - started) / 1000}s）")
                }
            }
            delay(2000)
        }
        throw PublishException("等待发布编辑器超时，视频可能仍在处理或页面已改版，可使用「手机 App 发布」兜底", manual = true)
    }

    private fun cleanText(value: String): String = value.replace(Regex("\\s+"), "")

    private fun valueMatches(expected: String, actual: String): Boolean {
        val e = cleanText(expected)
        val a = cleanText(actual)
        if (e.isEmpty()) return true
        if (a.isEmpty()) return false
        if (a == e) return true
        val probe = e.take(minOf(e.length, 8))
        return a.contains(probe)
    }

    private suspend fun fillContentWithRetry(
        plugin: PlatformPlugin,
        web: ManagedWebView,
        timeoutMs: Long = 16_000L,
        strict: Boolean = false,
    ) {
        stage("填写作品信息")
        val title = draft.titleForPlatform(plugin.def.id).trim()
        val description = draft.description.trim()
        val topics = draft.topicsForPlatform()
        if (title.isBlank() && description.isBlank() && topics.isEmpty()) {
            log("草稿未填写标题/描述/话题，跳过文案填写")
            return
        }
        val payload = JSONObject()
            .put("title", title)
            .put("description", description)
            .put("tags", JSONArray(topics))
        val deadline = SystemClock.elapsedRealtime() + timeoutMs
        var last: JSONObject? = null
        var attempts = 0
        while (SystemClock.elapsedRealtime() < deadline) {
            attempts++
            val res = runCatching {
                web.call("function(){ return __mp.fillContent(${payload.toString()}); }")
            }.getOrNull()
            if (res != null) {
                last = res
                val titleValue = res.optString("titleValue")
                val descValue = res.optString("descValue")
                val titleOk = title.isBlank() || valueMatches(title, titleValue)
                val descOk = description.isBlank() || descValue.isNotBlank()
                val fieldsOk = (title.isBlank() || res.optBoolean("titleSet")) &&
                    (description.isBlank() || res.optBoolean("descriptionSet"))
                if (titleOk && descOk && fieldsOk) {
                    if (attempts > 1) log("文案已生效（第 $attempts 次尝试）")
                    val parts = ArrayList<String>()
                    if (title.isNotBlank()) parts.add("标题（${title.length}字）")
                    if (description.isNotBlank()) parts.add("描述（${description.length}字）")
                    if (topics.isNotEmpty()) parts.add("话题 ${topics.size} 个")
                    log("已填写：" + parts.joinToString("、"))
                    return
                }
            }
            delay(1100)
        }
        val res = last
        val titleValue = res?.optString("titleValue").orEmpty()
        val descValue = res?.optString("descValue").orEmpty()
        log(
            if (strict) "再次回填未完全生效：titleLen=${titleValue.length}, descLen=${descValue.length}"
            else "文案回读：titleSet=${res?.optBoolean("titleSet")}, descSet=${res?.optBoolean("descriptionSet")}, titleLen=${titleValue.length}",
        )
        if (strict) return
        if (title.isNotBlank() && !valueMatches(title, titleValue)) {
            throw PublishException(
                "自动填写标题失败（页面可能改版），已停止提交以避免发出空标题作品；可使用「手机 App 发布」兜底",
                manual = true,
            )
        }
        if (description.isNotBlank() && res?.optBoolean("descriptionSet") != true) {
            log("提示：未找到独立的描述输入框，若平台描述可选则忽略")
        }
    }

    private suspend fun waitUploadDone(web: ManagedWebView) {
        stage("等待视频上传完成")
        val started = SystemClock.elapsedRealtime()
        val deadline = started + 240_000L
        var lastLog = 0L
        var doneRounds = 0
        while (SystemClock.elapsedRealtime() < deadline) {
            val up = runCatching {
                web.call(
                    "function(){ var u = __mp.uploadStatus(); u.button = __mp.findPublish(${draft.scheduledAt > 0L}); return u; }",
                )
            }.getOrNull()
            if (up != null) {
                if (up.optBoolean("failed")) {
                    throw PublishException(
                        "视频上传失败：${up.optString("errorMatch").ifBlank { "平台提示上传失败" }}",
                    )
                }
                val uploading = up.optBoolean("uploading")
                if (uploading) {
                    doneRounds = 0
                } else {
                    val button = up.optJSONObject("button")
                    val buttonReady = button != null && button.optBoolean("found")
                    if (buttonReady || up.optBoolean("uploadDone")) {
                        doneRounds++
                        if (doneRounds >= 2 || up.optBoolean("uploadDone")) {
                            log("视频上传完成（用时 ${(SystemClock.elapsedRealtime() - started) / 1000}s）")
                            return
                        }
                    }
                }
                val now = SystemClock.elapsedRealtime()
                if (now - lastLog > 20_000L) {
                    lastLog = now
                    val phase = if (uploading) "视频上传/转码中" else "等待发布按钮出现"
                    log("$phase…（已等待 ${(now - started) / 1000}s）")
                }
            }
            delay(2500)
        }
        throw PublishException("等待视频上传完成超时，视频可能仍在转码，请稍后查看或使用「手机 App 发布」兜底", manual = true)
    }

    private suspend fun uploadCover(plugin: PlatformPlugin, web: ManagedWebView) {
        if (draft.coverPath.isBlank()) return
        val coverUri = MediaUtils.resolveWebUri(appContext, draft.coverPath)
        if (coverUri == null) {
            log("封面文件不存在，跳过封面上传")
            return
        }
        stage("设置封面")
        log("尝试设置自定义封面（${plugin.def.name}）")
        val entryTexts = JSONArray(listOf("选择封面", "上传封面", "设置封面", "更换封面", "修改封面", "编辑封面", "视频封面")).toString()
        val clicked = web.call("function(){ return __mp.clickText($entryTexts, { exact: false, preferBottom: false }); }")
        if (!clicked.optBoolean("clicked")) {
            log("未找到封面入口，跳过封面上传")
            return
        }
        delay(1500)
        var delivered = web.uploadWithChooser(
            uri = coverUri,
            trigger = { web.call("function(){ return __mp.clickFileInput('image'); }") },
            chooserTimeoutMs = 4000L,
        ).delivered
        if (!delivered) {
            val uploadTexts = JSONArray(listOf("上传封面", "本地上传", "上传图片", "选择图片", "点击上传", "选择封面", "更换封面")).toString()
            delivered = web.uploadWithChooser(
                uri = coverUri,
                trigger = {
                    web.call("function(){ return __mp.clickText($uploadTexts, { exact: true, preferBottom: false }); }")
                },
                chooserTimeoutMs = 4500L,
            ).delivered
        }
        if (!delivered) {
            log("未能触发封面文件选择，跳过封面上传")
            return
        }
        log("封面图片已提交，等待裁切/确认弹窗")
        delay(2500)
        for (round in 0..4) {
            val confirm = runCatching {
                web.call("function(){ return __mp.clickInDialog(['裁剪完成','下一步','确定','完成','确认','保存','使用封面'], false); }")
            }.getOrNull()
            if (confirm == null || !confirm.optBoolean("clicked")) {
                if (round >= 2) break
                delay(1200)
                continue
            }
            val label = confirm.optString("text")
            log("封面弹窗操作：$label")
            delay(1500)
            if (round >= 1 && (label.contains("完成") || label.contains("确定") || label.contains("确认"))) break
        }
        log("封面上传流程结束（结果以平台页面为准）")
    }

    private suspend fun configureSchedule(web: ManagedWebView) {
        stage("设置定时发布")
        val target = formatScheduleTime(draft.scheduledAt)
        log("定时发布时间：$target")
        // 平台前置提示（如头条竖版视频不支持定时）：命中时直接中止，不再操作开关
        val block = runCatching { web.call("function(){ return __mp.preSchedule(); }") }
            .getOrNull()?.optString("block").orEmpty()
        if (block.isNotBlank()) throw PublishException(block)
        var on = false
        val toggleDeadline = SystemClock.elapsedRealtime() + 20_000L
        while (SystemClock.elapsedRealtime() < toggleDeadline) {
            val res = runCatching { web.call("function(){ return __mp.toggleSchedule(); }") }.getOrNull()
            if (res != null && res.optBoolean("found") && res.optBoolean("on")) {
                on = true
                break
            }
            delay(1200)
        }
        if (!on) throw PublishException("未找到定时发布开关，页面可能改版，可使用「手机 App 发布」兜底")
        log("定时发布开关已开启")

        var inputReady = false
        val inputDeadline = SystemClock.elapsedRealtime() + 15_000L
        while (SystemClock.elapsedRealtime() < inputDeadline) {
            val ready = runCatching { web.callBool("function(){ return !!__mp.scheduleInput(); }") }.getOrDefault(false)
            if (ready) {
                inputReady = true
                break
            }
            delay(1000)
        }
        if (!inputReady) throw PublishException("未找到定时时间输入框，无法保证定时生效，已停止发布")

        var matched = false
        var lastValue = ""
        val quoted = JSONObject.quote(target)
        for (attempt in 1..5) {
            val write = runCatching {
                web.call("function(){ return __mp.writeScheduleInput($quoted); }")
            }.getOrNull()
            delay(700)
            val read = runCatching { web.call("function(){ return __mp.readSchedule(); }") }.getOrNull()
            lastValue = read?.optString("value").orEmpty()
            val switchOn = read?.optBoolean("on") == true
            val normalized = lastValue.trim().replace('/', '-')
            val valueOk = normalized == target || normalized.startsWith("$target:")
            if (write?.optBoolean("ok") == true && valueOk && switchOn) {
                matched = true
                break
            }
            delay(800)
        }
        if (!matched) {
            throw PublishException(
                "定时时间写入校验失败（期望 $target，实际 ${lastValue.ifBlank { "空" }}），已停止提交以避免按错误时间发布",
                manual = true,
            )
        }
        log("已写入定时时间并通过回读校验：$target")
    }

    private suspend fun applyOriginal(plugin: PlatformPlugin, web: ManagedWebView) {
        val def = plugin.def
        if (!def.supportsOriginal) {
            log("${def.name}不支持声明原创选项，已忽略")
            return
        }
        stage("声明原创")
        if (!plugin.originalAutoClick) {
            log("${def.name}原创声明跳过自动勾选（平台页面需人工确认）")
            return
        }
        val res = runCatching { web.call("function(){ return __mp.applyOriginal(); }") }.getOrNull()
        if (res == null) {
            log("未找到原创声明控件，跳过（可在平台或官方 App 内补充）")
            return
        }
        if (res.optBoolean("hasPatch")) {
            log(if (res.optBoolean("patched")) "${def.name}已启用原创声明请求补丁" else "${def.name}原创补丁安装失败")
            if (!res.optBoolean("found")) {
                log("未找到独立原创开关，依赖发布请求补丁生效")
                return
            }
        } else if (!res.optBoolean("found")) {
            log("未找到原创声明控件，跳过（可在平台或官方 App 内补充）")
            return
        }
        log(if (res.optBoolean("checked")) "已勾选原创声明" else "尝试勾选原创声明，但回读未确认")
    }

    private suspend fun submitForm(scheduled: Boolean, web: ManagedWebView) {
        stage(if (scheduled) "提交定时发布" else "提交发布")
        runCatching { web.scrollToBottom() }
        delay(700)
        var clicked: JSONObject? = null
        val deadline = SystemClock.elapsedRealtime() + 25_000L
        while (SystemClock.elapsedRealtime() < deadline) {
            val cand = runCatching {
                web.call("function(){ return __mp.publishButtonInfo($scheduled); }")
            }.getOrNull()
            if (cand != null && cand.optBoolean("found")) {
                val c = runCatching {
                    web.call("function(){ return __mp.clickPublish($scheduled); }")
                }.getOrNull()
                if (c?.optBoolean("clicked") == true) {
                    clicked = c
                    break
                }
            }
            runCatching { web.scrollToBottom() }
            delay(1500)
        }
        if (clicked == null && scheduled) {
            val fallback = runCatching {
                web.call("function(){ return __mp.clickPublish(false); }")
            }.getOrNull()
            if (fallback?.optBoolean("clicked") == true) clicked = fallback
        }
        if (clicked == null) {
            val errText = runCatching {
                web.call("function(){ var e=__mp.visibleErrors(); return { text: e.join('；') }; }")
            }.getOrNull()?.optString("text").orEmpty()
            throw PublishException(
                "未找到可点击的发布按钮" + if (errText.isNotBlank()) "（页面提示：$errText）" else "，页面可能改版",
                manual = true,
            )
        }
        log("已点击发布按钮：${clicked.optString("text")}")
    }

    private fun isNoiseMessage(text: String): Boolean =
        Regex("复制成功|已复制|保存成功|上传成功|加载中|同意|协议|隐私|网络较慢").containsMatchIn(text)

    private suspend fun waitSubmitEvidence(
        web: ManagedWebView,
        timeoutMs: Long,
    ): Boolean {
        val deadline = SystemClock.elapsedRealtime() + timeoutMs
        var dialogClicks = 0
        var lastErrors: List<String> = emptyList()
        while (SystemClock.elapsedRealtime() < deadline) {
            val state = runCatching { web.call("function(){ return __mp.submitState(); }") }.getOrNull()
            if (state != null) {
                if (state.optBoolean("login")) {
                    AppRepository.setAccountStatus(task.accountId, AccountStatus.LOGGED_OUT)
                    throw PublishException("提交时登录状态失效，请在账号页重新登录或使用「手机 App 发布」兜底", manual = true)
                }
                if (state.optBoolean("successText") || state.optBoolean("successUrl")) {
                    val by = if (state.optBoolean("successUrl")) "页面已跳转到作品管理" else "页面出现成功提示"
                    log("检测到提交成功证据：$by")
                    return true
                }
                if (dialogClicks < 3) {
                    val dialog = runCatching {
                        web.call("function(){ return __mp.clickInDialog(['确认发布','确定发布','确认定时发布','确定定时发布','确定','确认','立即发布','预约发布','发布'], true); }")
                    }.getOrNull()
                    if (dialog?.optBoolean("clicked") == true) {
                        dialogClicks++
                        log("处理发布确认弹窗：${dialog.optString("text")}")
                        delay(1500)
                        continue
                    }
                }
                val errors = state.optJSONArray("errors")
                if (errors != null && errors.length() > 0 && !state.optBoolean("busy")) {
                    val list = (0 until errors.length())
                        .map { errors.optString(it) }
                        .filter { it.isNotBlank() && !isNoiseMessage(it) }
                    if (list.isNotEmpty()) lastErrors = list
                }
            }
            delay(1800)
        }
        if (lastErrors.isNotEmpty()) log("页面提示：${lastErrors.joinToString("；")}")
        return false
    }

    private fun takeCodePoints(value: String, limit: Int): String {
        val cps = value.codePoints().toArray()
        return if (cps.size <= limit) value else String(cps, 0, limit)
    }

    private suspend fun verifyInManager(plugin: PlatformPlugin, web: ManagedWebView): Boolean {
        val def = plugin.def
        stage("核验作品")
        if (def.verifyUrlPattern == null) {
            log("${def.name}暂不支持自动核验作品，请人工确认发布结果")
            return false
        }
        val target = plugin.verifyUrlFor(web.currentUrl())
        if (target.isBlank()) return false
        var opened = false
        for (attempt in 1..2) {
            log("打开作品管理页核验（第 $attempt 次）：$target")
            opened = web.loadUrlAndWait(target, 60_000L)
            if (opened) break
            delay(1500)
        }
        if (!opened && web.currentUrl().isBlank()) {
            log("作品管理页加载失败：${web.lastError() ?: "超时"}")
            return false
        }
        delay(2000)
        val snap = runCatching { WebTools.probeLogin(web, AppRepository.accountById(task.accountId)) }.getOrNull()
        if (snap != null && !snap.result.loggedIn) {
            log("作品管理页要求重新登录，跳过自动核验")
            return false
        }
        val fullTitle = draft.titleForPlatform(def.id).trim()
        val trimLength = def.verifyTitleTrim ?: def.titleLimit
        val normalizedTitle = cleanText(fullTitle).let { if (trimLength != null) takeCodePoints(it, trimLength) else it }
        if (normalizedTitle.isBlank()) {
            log("标题为空，无法自动核验")
            return false
        }
        val quoted = JSONObject.quote(normalizedTitle)
        var searched = false
        val started = SystemClock.elapsedRealtime()
        val deadline = started + 110_000L
        var lastLog = 0L
        while (SystemClock.elapsedRealtime() < deadline) {
            val state = runCatching {
                web.call("function(){ return { url: location.href, hit: __mp.bodyContainsText($quoted) ? true : false }; }")
            }.getOrNull()
            if (state != null) {
                val url = state.optString("url")
                if (url.contains("/login") || url.contains("passport")) {
                    log("核验过程中进入登录页，停止自动核验")
                    return false
                }
                if (state.optBoolean("hit")) {
                    log("作品管理页已找到作品标题：${normalizedTitle.take(24)}")
                    return true
                }
                if (!searched) {
                    val did = runCatching {
                        web.call("function(){ return { searched: __mp.trySearchTitle($quoted) ? true : false }; }")
                    }.getOrNull()
                    if (did?.optBoolean("searched") == true) {
                        searched = true
                        log("已尝试在作品管理页搜索标题")
                    }
                }
                val now = SystemClock.elapsedRealtime()
                if (now - lastLog > 20_000L) {
                    lastLog = now
                    log("等待作品出现在管理页…（已等待 ${(now - started) / 1000}s）")
                }
            }
            delay(2500)
        }
        log("作品管理页未找到标题，可能仍在审核或同步中")
        return false
    }
}
