package com.multipublish.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.multipublish.mobile.data.Account
import com.multipublish.mobile.data.AppRepository
import com.multipublish.mobile.data.PublishTask
import com.multipublish.mobile.data.TaskStatus
import com.multipublish.mobile.platform.Platforms
import com.multipublish.mobile.platform.formatScheduleTime
import com.multipublish.mobile.publish.AppFallback

@Composable
fun TaskScreen(
    tasks: List<PublishTask>,
    accounts: List<Account>,
    onStartQueue: (List<String>) -> Unit,
    onOpenWeb: (PublishTask) -> Unit,
) {
    val context = LocalContext.current
    var deleteTarget by remember { mutableStateOf<PublishTask?>(null) }
    var markTarget by remember { mutableStateOf<PublishTask?>(null) }

    val sorted = tasks.sortedByDescending { it.createdAt }
    val queued = tasks.filter { it.status == TaskStatus.QUEUED }.sortedBy { it.createdAt }
    val accountsById = accounts.associateBy { it.id }

    fun openApp(task: PublishTask) = launchAppForTask(context, task)

    LazyColumn(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "header") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("发布任务", style = MaterialTheme.typography.titleLarge)
                    Text(
                        if (tasks.isEmpty()) "暂无发布任务" else {
                            "排队 ${queued.size} · 发布中/需处理 ${tasks.count { it.status == TaskStatus.RUNNING || it.status == TaskStatus.MANUAL_REQUIRED }} · 已发布 ${tasks.count { it.status == TaskStatus.SUCCESS }}"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                }
                if (queued.isNotEmpty()) {
                    TextButton(onClick = { onStartQueue(queued.map { it.id }) }) {
                        Text("开始发布队列", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }

        if (sorted.isEmpty()) {
            item(key = "empty") {
                MpCard {
                    Text("还没有发布任务", style = MaterialTheme.typography.titleMedium)
                    Text(
                        "在「发布」页新建草稿并选择账号后即可创建任务。自动发布失败或需要人工处理时，可在任务卡片上一键调用手机官方 App 发布。",
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
            }
        } else {
            sorted.forEach { task ->
                item(key = "task_${task.id}") {
                    val account = accountsById[task.accountId]
                    TaskCard(
                        task = task,
                        account = account,
                        onAppPublish = { openApp(task) },
                        onOpenWeb = { onOpenWeb(task) },
                        onRetry = {
                            AppRepository.resetTask(task.id)
                            onStartQueue(listOf(task.id))
                        },
                        onMarkPublished = { markTarget = task },
                        onDelete = { deleteTarget = task },
                    )
                }
            }
        }
    }

    markTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { markTarget = null },
            title = { Text("标记为已发布？") },
            text = { Text("确认已在「${Platforms.name(target.platformId)}」完成发布？任务将标记为已发布，不会再次自动提交。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        AppRepository.updateTask(target.id) {
                            it.copy(
                                status = TaskStatus.SUCCESS,
                                stage = "已发布",
                                message = "已手动标记为已发布",
                            )
                        }
                        AppRepository.appendLog(target.id, "已手动标记为已发布")
                        markTarget = null
                    },
                ) { Text("确认已发布") }
            },
            dismissButton = {
                TextButton(onClick = { markTarget = null }) { Text("取消") }
            },
        )
    }

    deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { deleteTarget = null },
            title = { Text("删除任务？") },
            text = { Text("将删除「${Platforms.name(target.platformId)}」的这条任务记录；不会影响已提交到平台的内容。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        AppRepository.deleteTask(target.id)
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
private fun TaskCard(
    task: PublishTask,
    account: Account?,
    onAppPublish: () -> Unit,
    onOpenWeb: () -> Unit,
    onRetry: () -> Unit,
    onMarkPublished: () -> Unit,
    onDelete: () -> Unit,
) {
    var expanded by remember(task.id) { mutableStateOf(false) }
    val logScroll = rememberScrollState()
    LaunchedEffect(task.logs.size, expanded) {
        if (expanded) runCatching { logScroll.scrollTo(logScroll.maxValue) }
    }
    val platformName = Platforms.name(task.platformId)
    val appName = AppFallback.target(task.platformId)?.appName ?: "官方 App"

    MpCard {
        Row(verticalAlignment = Alignment.Top) {
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    PlatformDot(task.platformId, 10.dp)
                    Text(
                        platformName,
                        style = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.padding(start = 6.dp),
                    )
                    Text(
                        " · ${account?.name ?: "账号已删除"}",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                }
                Text(
                    text = task.title.ifBlank { "（无标题）" },
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
            StatusBadge(
                text = task.status.label,
                color = task.status.badgeColor(),
                background = task.status.badgeBackground(),
            )
        }

        Text(
            text = "阶段：" + task.stage.ifBlank { "等待开始" },
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(top = 6.dp),
        )
        if (task.message.isNotBlank()) {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 6.dp),
                shape = RoundedCornerShape(10.dp),
                color = when (task.status) {
                    TaskStatus.FAILED -> ErrorSoft
                    TaskStatus.MANUAL_REQUIRED, TaskStatus.RUNNING -> WarnSoft
                    TaskStatus.SUCCESS -> SuccessSoft
                    else -> NeutralSoft
                },
            ) {
                Text(
                    text = task.message,
                    style = MaterialTheme.typography.bodySmall,
                    color = when (task.status) {
                        TaskStatus.FAILED -> ErrorRed
                        else -> TextPrimary
                    },
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                )
            }
        }

        val meta = buildString {
            append("创建 ").append(formatDateTime(task.createdAt))
            if (task.draft.scheduledAt > 0L) {
                append(" · 定时 ").append(formatScheduleTime(task.draft.scheduledAt))
            }
            if (task.draft.declareOriginal) append(" · 声明原创")
            task.draft.videoName.takeIf { it.isNotBlank() }?.let { append(" · ").append(it) }
        }
        Text(
            text = meta,
            style = MaterialTheme.typography.bodySmall,
            color = TextTertiary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(top = 6.dp),
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(
                onClick = { expanded = !expanded },
                contentPadding = PaddingValues(horizontal = 4.dp, vertical = 2.dp),
            ) {
                Text(
                    if (expanded) "收起日志（${task.logs.size}）" else "查看日志（${task.logs.size}）",
                    fontSize = 12.sp,
                    color = BrandBlue,
                )
            }
        }

        if (expanded) {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 80.dp, max = 220.dp),
                shape = RoundedCornerShape(10.dp),
                color = Color(0xFF0F172A),
            ) {
                Column(
                    modifier = Modifier
                        .verticalScroll(logScroll)
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                ) {
                    if (task.logs.isEmpty()) {
                        Text(
                            "暂无日志",
                            color = Color(0xFF94A3B8),
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                        )
                    } else {
                        task.logs.takeLast(80).forEach { line ->
                            Text(
                                text = line,
                                color = if (line.contains("失败") || line.contains("中断") || line.contains("异常")) {
                                    Color(0xFFFCA5A5)
                                } else {
                                    Color(0xFFE2E8F0)
                                },
                                fontSize = 11.sp,
                                lineHeight = 16.sp,
                                fontFamily = FontFamily.Monospace,
                            )
                        }
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(4.dp))
        if (task.status != TaskStatus.RUNNING) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                when (task.status) {
                    TaskStatus.QUEUED -> {
                        TextButton(onClick = onAppPublish, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                            Text("用${appName}发布", fontSize = 13.sp)
                        }
                        TextButton(onClick = onDelete, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                            Text("删除", fontSize = 13.sp, color = ErrorRed)
                        }
                    }
                    TaskStatus.SUCCESS -> {
                        TextButton(onClick = onDelete, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                            Text("删除", fontSize = 13.sp, color = ErrorRed)
                        }
                    }
                    TaskStatus.FAILED, TaskStatus.MANUAL_REQUIRED, TaskStatus.CANCELED -> {
                        Column {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                TextButton(onClick = onAppPublish, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                                    Text("手机 App 发布", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                }
                                TextButton(onClick = onRetry, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                                    Text("重新自动发布", fontSize = 13.sp)
                                }
                                TextButton(onClick = onOpenWeb, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                                    Text("网页处理", fontSize = 13.sp)
                                }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                TextButton(onClick = onMarkPublished, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                                    Text("标记已发布", fontSize = 13.sp, color = SuccessGreen)
                                }
                                TextButton(onClick = onDelete, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                                    Text("删除", fontSize = 13.sp, color = ErrorRed)
                                }
                            }
                        }
                    }
                    else -> Unit
                }
            }
        }
    }
}
