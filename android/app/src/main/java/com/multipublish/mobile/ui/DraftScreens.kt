package com.multipublish.mobile.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.multipublish.mobile.data.Account
import com.multipublish.mobile.data.AccountStatus
import com.multipublish.mobile.data.AppRepository
import com.multipublish.mobile.data.Draft
import com.multipublish.mobile.data.TaskStatus
import com.multipublish.mobile.platform.Platforms
import com.multipublish.mobile.platform.PluginRegistry
import com.multipublish.mobile.platform.formatScheduleTime
import com.multipublish.mobile.platform.validateSchedule
import com.multipublish.mobile.publish.AppFallback
import com.multipublish.mobile.util.MediaUtils
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.Calendar

private fun String.cpCount(): Int = codePoints().toArray().size

private fun String.cpTake(limit: Int): String {
    val array = codePoints().toArray()
    return if (array.size <= limit) this else String(array, 0, limit)
}

private fun defaultScheduledAt(now: Long = System.currentTimeMillis()): Long {
    val cal = Calendar.getInstance()
    cal.timeInMillis = now + 3 * 3600_000L
    cal.set(Calendar.SECOND, 0)
    cal.set(Calendar.MILLISECOND, 0)
    val minute = cal.get(Calendar.MINUTE)
    val add = (5 - minute % 5) % 5
    cal.add(Calendar.MINUTE, add)
    return cal.timeInMillis
}

@Composable
fun DraftListScreen(
    drafts: List<Draft>,
    accounts: List<Account>,
    onNew: () -> Unit,
    onEdit: (Draft) -> Unit,
) {
    val context = LocalContext.current
    var deleteTarget by remember { mutableStateOf<Draft?>(null) }
    val sorted = drafts.sortedByDescending { it.updatedAt }

    LazyColumn(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "header") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("草稿箱", style = MaterialTheme.typography.titleLarge)
                    Text(
                        if (drafts.isEmpty()) "创建草稿并从手机端发布到多个平台" else "共 ${drafts.size} 篇草稿",
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                }
                Button(onClick = onNew, shape = RoundedCornerShape(12.dp)) {
                    Text("新建草稿", fontWeight = FontWeight.SemiBold)
                }
            }
        }

        if (sorted.isEmpty()) {
            item(key = "empty") {
                MpCard {
                    Text("还没有草稿", style = MaterialTheme.typography.titleMedium)
                    Text(
                        "新建草稿 → 选择视频（自动抽帧封面）→ 填写标题、描述与话题 → 勾选账号，即可自动发布，或调用已安装的官方 App 完成发布。",
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    Button(onClick = onNew, shape = RoundedCornerShape(12.dp)) {
                        Text("新建第一篇草稿")
                    }
                }
            }
        } else {
            items(sorted, key = { it.id }) { draft ->
                val accountText = draft.accountIds
                    .mapNotNull { id -> accounts.firstOrNull { it.id == id }?.name }
                    .joinToString("、")
                    .ifBlank { "未选择账号" }
                MpCard(modifier = Modifier.clickable { onEdit(draft) }) {
                    Row {
                        CoverThumb(
                            coverPath = draft.coverPath,
                            modifier = Modifier.width(92.dp).height(122.dp),
                            placeholderText = "无封面",
                        )
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .padding(start = 12.dp),
                        ) {
                            Text(
                                text = draft.title.ifBlank { "未命名草稿" },
                                style = MaterialTheme.typography.titleMedium,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = buildString {
                                    append(formatDuration(draft.durationMs))
                                    if (draft.width > 0 && draft.height > 0) append(" · ${draft.width}×${draft.height}")
                                },
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(top = 4.dp),
                            )
                            Text(
                                text = "账号：$accountText",
                                style = MaterialTheme.typography.bodySmall,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(top = 3.dp),
                            )
                            if (draft.scheduledAt > 0L) {
                                Text(
                                    text = "定时 ${formatScheduleTime(draft.scheduledAt)}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = BrandBlue,
                                    modifier = Modifier.padding(top = 3.dp),
                                )
                            }
                            Text(
                                text = "更新 ${formatDateTime(draft.updatedAt)}",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextTertiary,
                                modifier = Modifier.padding(top = 3.dp),
                            )
                            Row(
                                modifier = Modifier.padding(top = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                TextButton(
                                    onClick = { onEdit(draft) },
                                    contentPadding = PaddingValues(horizontal = 4.dp, vertical = 2.dp),
                                ) { Text("编辑", fontSize = 13.sp) }
                                TextButton(
                                    onClick = { deleteTarget = draft },
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                ) { Text("删除", fontSize = 13.sp, color = ErrorRed) }
                            }
                        }
                    }
                }
            }
        }
    }

    deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { deleteTarget = null },
            title = { Text("删除草稿？") },
            text = { Text("将删除草稿「${target.title.ifBlank { "未命名草稿" }}」及其自动生成的封面文件；已创建的任务不受影响。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        AppRepository.deleteDraft(target.id)
                        context.toast("草稿已删除")
                        deleteTarget = null
                    },
                ) { Text("删除", color = ErrorRed) }
            },
            dismissButton = {
                TextButton(onClick = { deleteTarget = null }) { Text("取消") }
            },
        )
    }
}

@Composable
fun DraftEditorScreen(
    draftId: String,
    initial: Draft?,
    accounts: List<Account>,
    onClose: () -> Unit,
    onGoAccounts: () -> Unit,
    onWebPublish: (List<String>) -> Unit,
    onAppPublish: (List<String>) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val pluginState by PluginRegistry.state.collectAsStateWithLifecycle()
    val platformDefs = pluginState.platforms.ifEmpty { Platforms.all }

    var title by rememberSaveable { mutableStateOf(initial?.title ?: "") }
    var description by rememberSaveable { mutableStateOf(initial?.description ?: "") }
    var topicsInput by rememberSaveable { mutableStateOf(initial?.topics?.joinToString(" ") { "#$it" } ?: "") }
    var videoUri by rememberSaveable { mutableStateOf(initial?.videoUri ?: "") }
    var videoName by rememberSaveable { mutableStateOf(initial?.videoName ?: "") }
    var durationMs by rememberSaveable { mutableStateOf(initial?.durationMs ?: 0L) }
    var videoWidth by rememberSaveable { mutableStateOf(initial?.width ?: 0) }
    var videoHeight by rememberSaveable { mutableStateOf(initial?.height ?: 0) }
    var coverPath by rememberSaveable { mutableStateOf(initial?.coverPath ?: "") }
    var coverIsCustom by rememberSaveable { mutableStateOf(initial?.coverIsCustom ?: false) }
    var scheduledAt by rememberSaveable { mutableStateOf(initial?.scheduledAt ?: 0L) }
    var declareOriginal by rememberSaveable { mutableStateOf(initial?.declareOriginal ?: false) }
    var selectedIds by remember { mutableStateOf(initial?.accountIds?.toSet() ?: emptySet()) }
    var extracting by remember { mutableStateOf(false) }
    var errorText by remember { mutableStateOf("") }
    var showLoginWarning by remember { mutableStateOf(false) }
    var showAppConfirm by remember { mutableStateOf(false) }

    BackHandler { onClose() }

    val videoPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            runCatching {
                context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            extracting = true
            errorText = ""
            scope.launch {
                val result = withContext(Dispatchers.IO) {
                    val name = MediaUtils.displayName(context, uri)
                    val existingCustom = coverIsCustom && coverPath.isNotBlank() && File(coverPath).exists()
                    val targetCover = if (existingCustom) {
                        File(context.cacheDir, "auto_cover_$draftId.jpg")
                    } else {
                        MediaUtils.coverFile(context, draftId)
                    }
                    val meta = MediaUtils.extractVideoMeta(context, uri, targetCover)
                    Triple(name, targetCover, meta)
                }
                videoUri = uri.toString()
                videoName = result.first
                durationMs = result.third.durationMs
                videoWidth = result.third.width
                videoHeight = result.third.height
                val existingCustom = coverIsCustom && coverPath.isNotBlank() && File(coverPath).exists()
                if (existingCustom) {
                    runCatching { result.second.delete() }
                } else {
                    coverIsCustom = false
                    coverPath = if (result.third.coverSaved) result.second.absolutePath else ""
                }
                extracting = false
            }
        }
    }

    val coverPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            scope.launch {
                val file = MediaUtils.coverFile(context, draftId)
                val ok = withContext(Dispatchers.IO) { MediaUtils.saveImageAsCover(context, uri, file) }
                if (ok) {
                    coverPath = file.absolutePath
                    coverIsCustom = true
                    errorText = ""
                } else {
                    errorText = "封面图片读取失败，请更换图片"
                }
            }
        }
    }

    fun restoreAutoCover() {
        if (videoUri.isBlank()) return
        scope.launch {
            extracting = true
            val file = withContext(Dispatchers.IO) {
                val uri = MediaUtils.resolveWebUri(context, videoUri)
                if (uri == null) null else {
                    val target = MediaUtils.coverFile(context, draftId)
                    val meta = MediaUtils.extractVideoMeta(context, uri, target)
                    if (meta.coverSaved) target else null
                }
            }
            extracting = false
            if (file != null) {
                coverPath = file.absolutePath
                coverIsCustom = false
            } else {
                errorText = "无法读取视频首帧，请手动选择封面"
            }
        }
    }

    val selectedAccounts = accounts.filter { it.id in selectedIds }
    val topics = parseTopics(topicsInput)
    val titleTrimmed = title.trim()
    val platformById = remember(platformDefs) { platformDefs.associateBy { it.id } }
    val titleLimitNotes = selectedAccounts.mapNotNull { acc ->
        val def = platformById[acc.platformId] ?: return@mapNotNull null
        val limit = def.titleLimit ?: return@mapNotNull null
        if (titleTrimmed.cpCount() > limit) "${def.name}将截断为「${titleTrimmed.cpTake(limit)}」" else null
    }.distinct()
    val scheduleErrors = if (scheduledAt > 0L) {
        selectedAccounts.mapNotNull { validateSchedule(it.platformId, scheduledAt) }.distinct()
    } else emptyList()
    val originalUnsupported = if (declareOriginal) {
        selectedAccounts.mapNotNull { platformById[it.platformId] }.filter { !it.supportsOriginal }.map { it.name }.distinct()
    } else emptyList()
    val notLoggedIn = selectedAccounts.filter { it.status != AccountStatus.LOGGED_IN }
    val grouped = platformDefs.mapNotNull { def ->
        val list = accounts.filter { it.platformId == def.id }
        if (list.isEmpty()) null else def to list
    }
    val orphanAccounts = accounts.filter { platformById[it.platformId] == null }

    fun buildDraft(): Draft = Draft(
        id = draftId,
        title = titleTrimmed,
        description = description.trim(),
        topics = topics,
        videoUri = videoUri,
        videoName = videoName,
        durationMs = durationMs,
        width = videoWidth,
        height = videoHeight,
        coverPath = coverPath,
        coverIsCustom = coverIsCustom,
        scheduledAt = scheduledAt,
        declareOriginal = declareOriginal,
        accountIds = selectedAccounts.map { it.id },
        createdAt = initial?.createdAt ?: 0L,
        updatedAt = initial?.updatedAt ?: 0L,
    )

    fun validateForPublish(): String? {
        if (videoUri.isBlank()) return "请先选择视频文件"
        if (MediaUtils.resolveWebUri(context, videoUri) == null) return "视频文件已失效，请重新选择视频"
        if (titleTrimmed.isEmpty()) return "请填写作品标题"
        if (selectedAccounts.isEmpty()) return "请至少勾选一个发布账号"
        val orphan = selectedAccounts.firstOrNull { platformById[it.platformId] == null }
        if (orphan != null) return "「${orphan.name}」的平台插件未加载，请重新导入插件或取消勾选该账号"
        if (scheduledAt > 0L) {
            val err = selectedAccounts.mapNotNull { validateSchedule(it.platformId, scheduledAt) }.firstOrNull()
            if (err != null) return err
        }
        return null
    }

    fun saveOnly() {
        errorText = ""
        AppRepository.saveDraft(buildDraft())
        context.toast("草稿已保存")
        onClose()
    }

    fun startWebPublish() {
        errorText = ""
        val saved = AppRepository.saveDraft(buildDraft())
        val created = AppRepository.createTasks(saved, selectedAccounts)
        if (created.isEmpty()) {
            errorText = "创建发布任务失败，请重试"
            return
        }
        onWebPublish(created.map { it.id })
    }

    fun startAppPublish() {
        errorText = ""
        val saved = AppRepository.saveDraft(buildDraft())
        val created = AppRepository.createTasks(saved, selectedAccounts)
        created.forEach { t ->
            AppRepository.updateTask(t.id) {
                it.copy(
                    status = TaskStatus.MANUAL_REQUIRED,
                    stage = "等待 App 发布",
                    message = "请用手机 App 完成发布后回到任务页点「标记已发布」",
                )
            }
        }
        onAppPublish(created.map { it.id })
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.systemBars)
            .imePadding(),
    ) {
        MpTopBar(
            title = if (initial == null) "新建草稿" else "编辑草稿",
            onBack = onClose,
            actions = {
                TextButton(onClick = { saveOnly() }) {
                    Text("保存", fontSize = 14.sp, fontWeight = FontWeight.Medium)
                }
            },
        )
        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "media") {
                MpCard {
                    Text("视频与封面", style = MaterialTheme.typography.titleMedium)
                    Spacer(modifier = Modifier.height(10.dp))
                    Row {
                        CoverThumb(
                            coverPath = coverPath,
                            modifier = Modifier.width(102.dp).height(136.dp),
                            placeholderText = if (extracting) "抽帧中…" else "暂无封面",
                        )
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .padding(start = 12.dp),
                        ) {
                            Text(
                                text = if (videoUri.isBlank()) "尚未选择视频" else videoName.ifBlank { "已选择视频" },
                                style = MaterialTheme.typography.titleSmall,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = if (videoUri.isBlank()) {
                                    "支持相册或文件中的视频，选择后自动读取时长并抽取首帧封面"
                                } else {
                                    buildString {
                                        append(formatDuration(durationMs))
                                        if (videoWidth > 0 && videoHeight > 0) append(" · ${videoWidth}×${videoHeight}")
                                        if (coverIsCustom) append(" · 自定义封面") else append(" · 自动封面")
                                    }
                                },
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(top = 4.dp),
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                OutlinedButton(
                                    onClick = { videoPicker.launch(arrayOf("video/*")) },
                                    modifier = Modifier.weight(1f),
                                    shape = RoundedCornerShape(12.dp),
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
                                ) {
                                    Text(if (videoUri.isBlank()) "选择视频" else "更换视频", fontSize = 13.sp, maxLines = 1)
                                }
                                OutlinedButton(
                                    onClick = { coverPicker.launch(arrayOf("image/*")) },
                                    modifier = Modifier.weight(1f),
                                    shape = RoundedCornerShape(12.dp),
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
                                ) {
                                    Text("选择封面", fontSize = 13.sp, maxLines = 1)
                                }
                            }
                            if (coverIsCustom && videoUri.isNotBlank()) {
                                TextButton(
                                    onClick = { restoreAutoCover() },
                                    contentPadding = PaddingValues(horizontal = 4.dp, vertical = 2.dp),
                                ) { Text("恢复视频自动封面", fontSize = 12.sp) }
                            }
                        }
                    }
                    if (extracting) {
                        Text(
                            "正在读取视频信息并抽取封面…",
                            style = MaterialTheme.typography.bodySmall,
                            color = WarnAmber,
                            modifier = Modifier.padding(top = 8.dp),
                        )
                    }
                    Text(
                        "自定义封面自动上传仅支持抖音、头条；其它平台可在官方 App 内更换封面。",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextTertiary,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
            }

            item(key = "copy") {
                MpCard {
                    Text("作品文案", style = MaterialTheme.typography.titleMedium)
                    OutlinedTextField(
                        value = title,
                        onValueChange = { title = it },
                        singleLine = true,
                        label = { Text("标题") },
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 8.dp),
                    )
                    Text(
                        text = "标题 ${titleTrimmed.cpCount()} 字（小红书/视频号限 20 字，抖音/头条限 30 字）",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                    titleLimitNotes.forEach { note ->
                        Text(
                            note,
                            style = MaterialTheme.typography.bodySmall,
                            color = WarnAmber,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                    OutlinedTextField(
                        value = description,
                        onValueChange = { description = it },
                        label = { Text("描述 / 正文") },
                        minLines = 4,
                        maxLines = 8,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 10.dp),
                    )
                    OutlinedTextField(
                        value = topicsInput,
                        onValueChange = { topicsInput = it },
                        singleLine = true,
                        label = { Text("话题") },
                        shape = RoundedCornerShape(12.dp),
                        supportingText = {
                            Text(
                                if (topics.isEmpty()) "用空格或 # 分隔多个话题，例如：记录生活 手机摄影"
                                else "将写入 ${topics.size} 个话题：" + topics.joinToString(" ") { "#$it" },
                            )
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 6.dp),
                    )
                }
            }

            item(key = "accounts") {
                MpCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("发布账号", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                        Text(
                            "已选 ${selectedAccounts.size} / ${accounts.size}",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    if (accounts.isEmpty()) {
                        Text(
                            "还没有账号。请先在「账号」页添加并完成登录，再回来勾选。",
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(top = 8.dp),
                        )
                        TextButton(onClick = onGoAccounts) { Text("去添加账号") }
                    } else {
                        grouped.forEach { (def, list) ->
                            Text(
                                def.name,
                                style = MaterialTheme.typography.labelMedium,
                                color = TextSecondary,
                                modifier = Modifier.padding(top = 10.dp, bottom = 2.dp),
                            )
                            list.forEach { account ->
                                AccountPickRow(
                                    account = account,
                                    checked = account.id in selectedIds,
                                    onCheckedChange = { value ->
                                        selectedIds = if (value) selectedIds + account.id else selectedIds - account.id
                                    },
                                )
                            }
                        }
                        if (orphanAccounts.isNotEmpty()) {
                            Text(
                                "插件未加载的账号",
                                style = MaterialTheme.typography.labelMedium,
                                color = WarnAmber,
                                modifier = Modifier.padding(top = 10.dp, bottom = 2.dp),
                            )
                            Text(
                                "以下账号所在平台的插件已移除，重新导入插件前无法发布；可取消勾选将其移出本草稿。",
                                style = MaterialTheme.typography.bodySmall,
                                color = WarnAmber,
                            )
                            orphanAccounts.forEach { account ->
                                AccountPickRow(
                                    account = account,
                                    checked = account.id in selectedIds,
                                    onCheckedChange = { value ->
                                        selectedIds = if (value) selectedIds + account.id else selectedIds - account.id
                                    },
                                )
                            }
                        }
                        if (notLoggedIn.isNotEmpty() && selectedAccounts.isNotEmpty()) {
                            Text(
                                "已选账号中有 ${notLoggedIn.size} 个未登录或未检测：自动发布会在登录检测处停下；也可以使用手机 App 发布。",
                                style = MaterialTheme.typography.bodySmall,
                                color = WarnAmber,
                                modifier = Modifier.padding(top = 8.dp),
                            )
                        }
                    }
                }
            }

            item(key = "advanced") {
                MpCard {
                    Text("高级选项", style = MaterialTheme.typography.titleMedium)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("定时发布", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                            Text(
                                "支持抖音、快手、小红书、头条、哔哩哔哩；抖音要求 2 小时至 14 天内",
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(top = 2.dp),
                            )
                        }
                        Switch(
                            checked = scheduledAt > 0L,
                            onCheckedChange = { enabled ->
                                scheduledAt = if (enabled) defaultScheduledAt() else 0L
                                errorText = ""
                            },
                        )
                    }
                    if (scheduledAt > 0L) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 8.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            val cal = Calendar.getInstance().apply { timeInMillis = scheduledAt }
                            OutlinedButton(
                                onClick = {
                                    val c = Calendar.getInstance().apply { timeInMillis = scheduledAt }
                                    DatePickerDialog(
                                        context,
                                        { _, year, month, day ->
                                            val picked = Calendar.getInstance().apply { timeInMillis = scheduledAt }
                                            picked.set(Calendar.YEAR, year)
                                            picked.set(Calendar.MONTH, month)
                                            picked.set(Calendar.DAY_OF_MONTH, day)
                                            scheduledAt = picked.timeInMillis
                                        },
                                        c.get(Calendar.YEAR),
                                        c.get(Calendar.MONTH),
                                        c.get(Calendar.DAY_OF_MONTH),
                                    ).show()
                                },
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
                            ) {
                                Text(
                                    String.format(java.util.Locale.CHINA, "%04d-%02d-%02d", cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH)),
                                    fontSize = 13.sp,
                                )
                            }
                            OutlinedButton(
                                onClick = {
                                    val c = Calendar.getInstance().apply { timeInMillis = scheduledAt }
                                    TimePickerDialog(
                                        context,
                                        { _, hour, minute ->
                                            val picked = Calendar.getInstance().apply { timeInMillis = scheduledAt }
                                            picked.set(Calendar.HOUR_OF_DAY, hour)
                                            picked.set(Calendar.MINUTE, minute)
                                            picked.set(Calendar.SECOND, 0)
                                            picked.set(Calendar.MILLISECOND, 0)
                                            scheduledAt = picked.timeInMillis
                                        },
                                        c.get(Calendar.HOUR_OF_DAY),
                                        c.get(Calendar.MINUTE),
                                        true,
                                    ).show()
                                },
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
                            ) {
                                Text(
                                    String.format(java.util.Locale.CHINA, "%02d:%02d", cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE)),
                                    fontSize = 13.sp,
                                )
                            }
                        }
                        Text(
                            "计划发布时间：${formatScheduleTime(scheduledAt)}（晚于当前时间至少 5 分钟）",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary,
                            modifier = Modifier.padding(top = 6.dp),
                        )
                        scheduleErrors.forEach { err ->
                            Text(
                                err,
                                style = MaterialTheme.typography.bodySmall,
                                color = ErrorRed,
                                modifier = Modifier.padding(top = 2.dp),
                            )
                        }
                    }

                    HorizontalLine(modifier = Modifier.padding(vertical = 10.dp))

                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("声明原创", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                            Text(
                                "支持抖音、小红书、视频号；自动勾选效果以平台页面为准",
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(top = 2.dp),
                            )
                        }
                        Switch(checked = declareOriginal, onCheckedChange = { declareOriginal = it })
                    }
                    if (originalUnsupported.isNotEmpty()) {
                        Text(
                            "以下已选平台不支持原创声明，将自动忽略：${originalUnsupported.joinToString("、")}",
                            style = MaterialTheme.typography.bodySmall,
                            color = WarnAmber,
                            modifier = Modifier.padding(top = 6.dp),
                        )
                    }
                }
            }
        }

        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = Color.White,
            shadowElevation = 8.dp,
        ) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
                if (errorText.isNotBlank()) {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 8.dp),
                        shape = RoundedCornerShape(10.dp),
                        color = ErrorSoft,
                    ) {
                        Text(
                            errorText,
                            color = ErrorRed,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                        )
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedButton(
                        onClick = { saveOnly() },
                        modifier = Modifier.weight(0.8f),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 10.dp),
                    ) { Text("保存", fontSize = 13.sp, maxLines = 1) }
                    OutlinedButton(
                        onClick = {
                            errorText = ""
                            val problem = validateForPublish()
                            if (problem != null) {
                                errorText = problem
                            } else {
                                showAppConfirm = true
                            }
                        },
                        modifier = Modifier.weight(1.1f),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 10.dp),
                    ) { Text("手机 App 发布", fontSize = 13.sp, maxLines = 1) }
                    Button(
                        onClick = {
                            errorText = ""
                            val problem = validateForPublish()
                            if (problem != null) {
                                errorText = problem
                            } else if (selectedAccounts.any { it.status != AccountStatus.LOGGED_IN }) {
                                showLoginWarning = true
                            } else {
                                startWebPublish()
                            }
                        },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 10.dp),
                    ) { Text("自动发布", fontSize = 13.sp, maxLines = 1) }
                }
                Text(
                    "「自动发布」在本 App 内自动操作平台网页；「手机 App 发布」调用已安装的官方 App，文案自动复制，定时/原创/封面在官方 App 内设置。",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextTertiary,
                    modifier = Modifier.padding(top = 6.dp),
                )
            }
        }
    }

    if (showLoginWarning) {
        AlertDialog(
            onDismissRequest = { showLoginWarning = false },
            title = { Text("部分账号未登录") },
            text = {
                Text(
                    "以下账号当前未登录或未检测：\n" +
                        notLoggedIn.joinToString("\n") { "· ${Platforms.name(it.platformId)} — ${it.name}（${it.status.label}）" } +
                        "\n\n自动发布遇到未登录会在任务中停下并提示，可改用「手机 App 发布」兜底。",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showLoginWarning = false
                        startWebPublish()
                    },
                ) { Text("仍要自动发布") }
            },
            dismissButton = {
                Row {
                    TextButton(
                        onClick = {
                            showLoginWarning = false
                            onGoAccounts()
                        },
                    ) { Text("去账号页") }
                    TextButton(onClick = { showLoginWarning = false }) { Text("取消") }
                }
            },
        )
    }

    if (showAppConfirm) {
        val first = selectedAccounts.firstOrNull()
        val appName = first?.let { AppFallback.target(it.platformId)?.appName } ?: "官方 App"
        AlertDialog(
            onDismissRequest = { showAppConfirm = false },
            title = { Text("用手机 App 发布？") },
            text = {
                Text(
                    "将创建 ${selectedAccounts.size} 个任务，并打开 $appName 的发布入口：\n" +
                        "· 自动复制标题、描述和话题到剪贴板，并尝试附带视频\n" +
                        "· 如安装了对应官方 App，会优先跳转官方 App；否则打开系统分享面板\n" +
                        "· 定时发布、声明原创、自定义封面请在官方 App 内设置\n" +
                        "· 发布完成后回到本 App 的「任务」页点「标记已发布」",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showAppConfirm = false
                        startAppPublish()
                    },
                ) { Text("去发布") }
            },
            dismissButton = {
                TextButton(onClick = { showAppConfirm = false }) { Text("取消") }
            },
        )
    }
}

@Composable
private fun AccountPickRow(
    account: Account,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onCheckedChange(!checked) }
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(
            checked = checked,
            onCheckedChange = onCheckedChange,
        )
        Text(
            account.name,
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        StatusBadge(
            text = account.status.label,
            color = account.status.badgeColor(),
            background = account.status.badgeBackground(),
        )
    }
}
