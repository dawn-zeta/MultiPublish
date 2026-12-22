package com.multipublish.mobile.publish

import android.content.Context
import android.net.Uri
import android.os.SystemClock
import com.multipublish.mobile.data.Draft
import com.multipublish.mobile.platform.ConfigLogin
import com.multipublish.mobile.platform.PlatformPluginConfig
import com.multipublish.mobile.platform.PluginConfig
import com.multipublish.mobile.platform.PluginStep
import com.multipublish.mobile.platform.PluginVerifyConfig
import com.multipublish.mobile.util.MediaUtils
import com.multipublish.mobile.web.ManagedWebView
import kotlinx.coroutines.delay
import org.json.JSONObject
import org.json.JSONTokener
import java.text.Normalizer

/** 执行 JSON 插件的 publish.steps 配方与作品管理页核验，语义对齐桌面端 plugin-engine.ts */
class PluginRecipeRunner(
    private val web: ManagedWebView,
    private val plugin: PlatformPluginConfig,
    private val draft: Draft,
    private val videoUri: Uri,
    private val appContext: Context,
    private val log: (String) -> Unit,
    private val stage: (String, String?) -> Unit,
) {
    sealed interface Result {
        data class Success(val message: String) : Result
        data class ManualRequired(val message: String) : Result
    }

    private sealed interface VerifyOutcome {
        data class Ok(val url: String) : VerifyOutcome
        data class LoginRequired(val url: String) : VerifyOutcome
        data class Timeout(val url: String) : VerifyOutcome
    }

    private val timeouts get() = plugin.publish.timeouts
    private val defaultTimeoutMs get() = timeouts.defaultMs ?: 15_000L
    private val uploadTimeoutMs get() = timeouts.uploadMs ?: 60_000L
    private var uploadingReported = false

    private fun fail(message: String): Nothing = throw PublishException("[${plugin.name}] $message")

    suspend fun run(): Result {
        val steps = plugin.publish.steps
        for ((index, step) in steps.withIndex()) {
            log("步骤 #${index + 1}/${steps.size}：${step.action}")
            executeStep(step)
        }
        val verify = plugin.publish.verify
        if (verify.url == null) {
            return Result.ManualRequired(
                "${plugin.name}已执行完插件步骤，但插件未配置 publish.verify.url，无法自动确认发布结果，请到平台后台核对",
            )
        }
        stage("核验作品", "正在${plugin.name}后台确认发布结果…")
        log("正在${plugin.name}后台确认发布结果…")
        val timeout = verify.timeoutMs ?: timeouts.verifyMs ?: 180_000L
        return when (val outcome = verifyPublishedTitle(verify, timeout)) {
            is VerifyOutcome.Ok -> {
                log("作品管理页已找到目标标题：${outcome.url}")
                Result.Success("${plugin.name}作品管理已找到目标标题，发布成功：${outcome.url}")
            }
            is VerifyOutcome.LoginRequired -> {
                log("作品管理页要求重新登录：${outcome.url}")
                Result.ManualRequired(
                    "${plugin.name}作品管理要求重新登录，无法自动确认发布结果；请到账号管理重新登录后核对",
                )
            }
            is VerifyOutcome.Timeout -> {
                log("作品管理页未找到目标标题（当前地址：${outcome.url}）")
                Result.ManualRequired(
                    "${plugin.name}已提交发布，但未在作品管理中找到目标标题（${outcome.url}）。请到平台后台核对；如未发布可点重新发布",
                )
            }
        }
    }

    private suspend fun executeStep(step: PluginStep) {
        when (step) {
            is PluginStep.WaitFor -> stepWaitFor(step)
            is PluginStep.Wait -> if (step.ms > 0) delay(step.ms)
            is PluginStep.WaitUrl -> stepWaitUrl(step)
            is PluginStep.Goto -> stepGoto(step)
            is PluginStep.Upload -> stepUpload(step)
            is PluginStep.Fill -> stepFill(step)
            is PluginStep.Click -> stepClick(step)
            is PluginStep.Check -> stepCheck(step)
            is PluginStep.AssertText -> stepAssertText(step)
            is PluginStep.Evaluate -> stepEvaluate(step)
        }
    }

    private suspend fun stepWaitFor(step: PluginStep.WaitFor) {
        val timeout = step.timeoutMs ?: defaultTimeoutMs
        val payload = JSONObject()
            .put("selector", step.selector ?: "")
            .put("text", step.text ?: "")
            .put("exact", step.exact)
        val matched = pollUntil(timeout, 500L) {
            val res = runCatching {
                web.call("function(){ return __mp.recipeFindState(${payload.toString()}); }")
            }.getOrNull()
            if (res?.optBoolean("found") == true) res else null
        }
        if (matched == null && !step.optional) {
            fail("等待页面元素超时：${step.selector ?: step.text ?: ""}")
        }
    }

    private suspend fun stepWaitUrl(step: PluginStep.WaitUrl) {
        val timeout = step.timeoutMs ?: defaultTimeoutMs
        val regex = try {
            Regex(step.pattern)
        } catch (_: Exception) {
            fail("waitUrl 正则表达式无效：${step.pattern}")
        }
        val matched = pollUntil(timeout, 500L) {
            if (regex.containsMatchIn(web.currentUrl())) true else null
        }
        if (matched == null) {
            fail("等待页面跳转超时（${step.pattern}），当前地址：${web.currentUrl()}")
        }
    }

    private suspend fun stepGoto(step: PluginStep.Goto) {
        val url = PluginConfig.renderTemplate(step.url, draft)
        log("打开地址：$url")
        val loaded = web.loadUrlAndWait(url, 65_000L)
        if (!loaded) {
            fail("打开页面失败：${web.lastError() ?: url}")
        }
        delay(1500)
    }

    private suspend fun stepUpload(step: PluginStep.Upload) {
        val fileLabel = when (step.file) {
            "images" -> "图片"
            "cover" -> "封面"
            else -> "视频"
        }
        val (uri, error) = resolveUploadFile(step.file)
        if (uri == null) {
            if (step.optional) {
                log("跳过${fileLabel}上传：${error ?: "文件不可用"}")
                return
            }
            fail(error ?: "草稿没有选择${fileLabel}文件")
        }
        if (!uploadingReported) {
            uploadingReported = true
            stage("上传文件", "正在上传${fileLabel}到${plugin.name}…")
            log("正在上传${fileLabel}到${plugin.name}…")
        }
        val accept = step.accept ?: if (step.file == "images" || step.file == "cover") "image" else "video"
        val timeout = step.timeoutMs ?: uploadTimeoutMs
        val payload = JSONObject()
            .put("selector", step.selector ?: "")
            .put("nearText", step.nearText ?: "")
            .put("accept", accept)
        val quotedPayload = payload.toString()
        val started = SystemClock.elapsedRealtime()
        var attempts = 0
        var lastError = ""
        var delivered = false
        while (true) {
            val remaining = timeout - (SystemClock.elapsedRealtime() - started)
            if (remaining <= 0L) break
            attempts++
            val outcome = runCatching {
                web.uploadWithChooser(
                    uri = uri,
                    trigger = { web.call("function(){ return __mp.recipeUploadClick($quotedPayload); }") },
                    chooserTimeoutMs = minOf(4000L, remaining),
                )
            }.onFailure { lastError = it.message.orEmpty() }.getOrNull()
            if (outcome?.delivered == true) {
                delivered = true
                break
            }
            val left = timeout - (SystemClock.elapsedRealtime() - started)
            if (left <= 0L) break
            delay(minOf(600L, left))
        }
        if (!delivered) {
            if (lastError.isNotBlank()) log("上传控件定位异常：$lastError")
            if (step.optional) {
                log("未找到文件上传控件，跳过${fileLabel}上传")
                return
            }
            val parts = ArrayList<String>()
            parts.add("selector=${step.selector ?: ""}")
            if (!step.nearText.isNullOrEmpty()) parts.add("nearText=${step.nearText}")
            fail("未找到文件上传控件（${parts.joinToString(" ")}）")
        }
        log("${fileLabel}已提交到上传控件（尝试 $attempts 次）")
        delay(1000)
    }

    private fun resolveUploadFile(file: String): Pair<Uri?, String?> = when (file) {
        "video" -> if (draft.videoUri.isBlank()) {
            null to "草稿没有选择视频文件"
        } else {
            videoUri to null
        }
        "cover" -> {
            if (draft.coverPath.isBlank()) {
                null to "草稿没有封面图片"
            } else {
                val uri = MediaUtils.resolveWebUri(appContext, draft.coverPath)
                if (uri == null) null to "封面文件不存在或为空：${draft.coverPath}" else uri to null
            }
        }
        else -> null to "草稿没有选择图片文件"
    }

    private suspend fun stepFill(step: PluginStep.Fill) {
        val value = PluginConfig.renderTemplate(step.text, draft)
        val timeout = step.timeoutMs ?: defaultTimeoutMs
        val payload = JSONObject()
            .put("selector", step.selector ?: "")
            .put("placeholder", step.placeholder ?: "")
            .put("label", step.label ?: "")
            .put("target", step.target ?: "")
            .put("value", value)
        val result = pollUntil(timeout, 600L) {
            val res = runCatching {
                web.call("function(){ return __mp.recipeFill(${payload.toString()}); }")
            }.getOrNull()
            if (res?.optBoolean("found") == true) res else null
        }
        if (result == null) {
            if (step.optional) return
            val parts = ArrayList<String>()
            parts.add("selector=${step.selector ?: ""}")
            if (!step.placeholder.isNullOrEmpty()) parts.add("placeholder=${step.placeholder}")
            if (!step.label.isNullOrEmpty()) parts.add("label=${step.label}")
            fail("未找到输入框（${parts.joinToString(" ")}）")
        }
        if (step.verify) {
            val actual = result.optString("actual")
            if (cleanZeroWidth(actual).trim() != cleanZeroWidth(value).trim()) {
                fail("输入未生效：期望「$value」，实际「${actual.take(60)}」")
            }
        }
    }

    private suspend fun stepClick(step: PluginStep.Click) {
        val timeout = step.timeoutMs ?: defaultTimeoutMs
        val payload = JSONObject()
            .put("selector", step.selector ?: "")
            .put("text", step.text ?: "")
            .put("exact", step.exact)
            .put("within", step.within ?: "")
        val result = pollUntil(timeout, 500L) {
            val res = runCatching {
                web.call("function(){ return __mp.recipeClick(${payload.toString()}); }")
            }.getOrNull()
            if (res?.optBoolean("clicked") == true) res else null
        }
        if (result == null) {
            if (step.optional) return
            fail("未找到可点击元素：${step.selector ?: step.text ?: ""}")
        }
        log("点击元素：${result.optString("label").take(40).ifBlank { step.selector ?: step.text.orEmpty() }}")
        delay(step.waitAfterMs ?: 800L)
    }

    private suspend fun stepCheck(step: PluginStep.Check) {
        val timeout = step.timeoutMs ?: defaultTimeoutMs
        val payload = JSONObject()
            .put("selector", step.selector ?: "")
            .put("text", step.text ?: "")
        val result = pollUntil(timeout, 500L) {
            val res = runCatching {
                web.call("function(){ return __mp.recipeCheck(${payload.toString()}); }")
            }.getOrNull()
            if (res?.optBoolean("checked") == true) res else null
        }
        if (result == null && !step.optional) {
            fail("未找到勾选项：${step.selector ?: step.text ?: ""}")
        }
    }

    private suspend fun stepAssertText(step: PluginStep.AssertText) {
        val text = PluginConfig.renderTemplate(step.text, draft)
        val timeout = step.timeoutMs ?: defaultTimeoutMs
        val quoted = JSONObject.quote(text)
        val matched = pollUntil(timeout, 600L) {
            val res = runCatching {
                web.call("function(){ return __mp.recipeHasText($quoted); }")
            }.getOrNull()
            if (res?.optBoolean("found") == true) true else null
        }
        if (matched == null) {
            fail("页面未出现预期内容：「$text」，当前地址：${web.currentUrl()}")
        }
    }

    private suspend fun stepEvaluate(step: PluginStep.Evaluate) {
        val error = runEvaluateScript(step.script)
        if (error != null) {
            if (step.optional) {
                log("evaluate 脚本执行失败，已跳过：$error")
                return
            }
            fail("执行 evaluate 脚本失败：$error")
        }
    }

    private suspend fun runEvaluateScript(script: String): String? {
        val wrapped = "(function(){ try { $script\n; } catch (e) { return 'MP_EVAL_ERROR::' + String(e && e.message || e); } return 'MP_EVAL_OK'; })()"
        val raw = web.evalRawScript(wrapped)
        if (raw == null || raw == "null" || raw == "undefined") {
            return "页面脚本未返回执行结果（可能是语法错误）"
        }
        val value = runCatching { JSONTokener(raw).nextValue() }.getOrNull()
        val text = value as? String ?: return null
        if (text == "MP_EVAL_OK") return null
        if (text.startsWith("MP_EVAL_ERROR::")) {
            return text.removePrefix("MP_EVAL_ERROR::").ifBlank { "脚本执行异常" }
        }
        return null
    }

    private suspend fun <T> pollUntil(timeoutMs: Long, intervalMs: Long, check: suspend () -> T?): T? {
        val started = SystemClock.elapsedRealtime()
        while (true) {
            val result = check()
            if (result != null) return result
            val elapsed = SystemClock.elapsedRealtime() - started
            if (elapsed >= timeoutMs) return null
            delay(minOf(intervalMs, timeoutMs - elapsed).coerceAtLeast(1L))
        }
    }

    private suspend fun verifyPublishedTitle(verify: PluginVerifyConfig, defaultTimeoutMs: Long): VerifyOutcome {
        val verifyUrl = verify.url ?: return VerifyOutcome.Timeout(web.currentUrl())
        val trimmedTitle = verify.titleTrimLength?.let { takeCodePoints(draft.title, it) } ?: draft.title
        val expected = normalizeText(trimmedTitle)
        val timeout = verify.timeoutMs ?: defaultTimeoutMs
        val interval = verify.intervalMs ?: 5000L
        val started = SystemClock.elapsedRealtime()
        var lastUrl = verifyUrl
        var loadLogged = false
        while (SystemClock.elapsedRealtime() - started < timeout) {
            if (!loadLogged) {
                log("打开作品管理页核验：$verifyUrl")
                loadLogged = true
            }
            val loaded = web.loadUrlAndWait(verifyUrl, 60_000L)
            if (!loaded) {
                val err = web.lastError()
                if (web.currentUrl().isBlank()) {
                    fail("作品管理页加载失败：${err ?: "超时"}")
                }
                log("作品管理页加载未完成：${err ?: "超时"}，继续核验")
            }
            delay(minOf(interval, 5000L).coerceAtLeast(1L))
            lastUrl = web.currentUrl().ifBlank { lastUrl }
            if (ConfigLogin.isLoginPath(lastUrl)) {
                return VerifyOutcome.LoginRequired(lastUrl)
            }
            if (verify.inputSelector != null || verify.inputPlaceholder != null) {
                val fillCfg = JSONObject()
                    .put("selector", verify.inputSelector ?: "")
                    .put("placeholder", verify.inputPlaceholder ?: "")
                    .put("label", "")
                    .put("target", "")
                    .put("value", trimmedTitle)
                runCatching {
                    web.call("function(){ return __mp.recipeFill(${fillCfg.toString()}); }")
                }
                delay(800L)
                if (verify.buttonSelector != null || verify.buttonText != null) {
                    val clickCfg = JSONObject()
                        .put("selector", verify.buttonSelector ?: "")
                        .put("text", verify.buttonText ?: "")
                        .put("exact", false)
                        .put("within", "")
                    val clicked = runCatching {
                        web.call("function(){ return __mp.recipeClick(${clickCfg.toString()}); }")
                    }.getOrNull()
                    if (clicked?.optBoolean("clicked") == true) delay(2000L)
                }
            }
            val bodyText = runCatching {
                web.call("function(){ return __mp.recipeReadBody(); }")
            }.getOrNull()?.optString("text").orEmpty()
            val body = normalizeText(bodyText)
            if (expected.length >= 2 && body.contains(expected)) {
                return VerifyOutcome.Ok(lastUrl)
            }
            val remaining = timeout - (SystemClock.elapsedRealtime() - started)
            if (remaining > 0L) {
                delay(minOf(interval, remaining).coerceAtLeast(1L))
            }
        }
        return VerifyOutcome.Timeout(lastUrl)
    }

    private fun cleanZeroWidth(value: String): String =
        value.replace(Regex("[\\u200b\\ufeff]"), "")

    private fun normalizeText(value: String): String =
        Normalizer.normalize(value, Normalizer.Form.NFKC)
            .lowercase()
            .replace(Regex("[^\\p{L}\\p{N}]+"), "")

    private fun takeCodePoints(value: String, limit: Int): String {
        val codePoints = value.codePoints().toArray()
        return if (codePoints.size <= limit) value else String(codePoints, 0, limit)
    }
}
