package com.multipublish.mobile.ui

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.windowInsetsPadding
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.multipublish.mobile.data.AppRepository
import com.multipublish.mobile.data.PublishTask
import com.multipublish.mobile.data.TaskStatus
import com.multipublish.mobile.platform.Platforms
import com.multipublish.mobile.publish.PublishEngine
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class RunnerActivity : ComponentActivity() {
    companion object {
        const val EXTRA_TASK_IDS = "taskIds"
        const val EXTRA_TASK_ID = "taskId"

        fun intent(context: Context, taskIds: List<String>): Intent =
            Intent(context, RunnerActivity::class.java)
                .putStringArrayListExtra(EXTRA_TASK_IDS, ArrayList(taskIds))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val ids = intent.getStringArrayListExtra(EXTRA_TASK_IDS)
            ?.filter { it.isNotBlank() }
            ?: listOfNotNull(intent.getStringExtra(EXTRA_TASK_ID)).filter { it.isNotBlank() }
        setContent {
            MpTheme {
                RunnerScreen(ids)
            }
        }
    }
}

@Composable
private fun RunnerScreen(taskIds: List<String>) {
    val context = LocalContext.current
    val activity = context.findActivity() as? ComponentActivity
    val tasks by AppRepository.tasks.collectAsStateWithLifecycle()
    val accounts by AppRepository.accounts.collectAsStateWithLifecycle()
    var currentTaskId by remember { mutableStateOf(taskIds.firstOrNull().orEmpty()) }
    var container by remember { mutableStateOf<FrameLayout?>(null) }
    var activeJob by remember { mutableStateOf<Job?>(null) }
    var confirmAbort by remember { mutableStateOf(false) }
    var aborting by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    var queueStarted by remember { mutableStateOf(false) }

    BackHandler { confirmAbort = true }

    val currentTask: PublishTask? = tasks.firstOrNull { it.id == currentTaskId }
    val accountName = currentTask?.let { t -> accounts.firstOrNull { it.id == t.accountId }?.name }
        ?: "未知账号"
    val total = taskIds.size.coerceAtLeast(1)
    val index = taskIds.indexOf(currentTaskId).let { if (it < 0) 0 else it } + 1
    val logs = currentTask?.logs.orEmpty()
    val logScroll = rememberScrollState()

    LaunchedEffect(logs.size) {
        runCatching { logScroll.animateScrollTo(logScroll.maxValue) }
    }

    // container 由 AndroidView 工厂在首次组合时赋值，LaunchedEffect 会因 key 变化重启；
    // 队列协程挂在组合级 scope 上，只启动一次，避免被 effect 重启连带取消。
    LaunchedEffect(container) {
        val box = container ?: return@LaunchedEffect
        val act = activity ?: return@LaunchedEffect
        if (queueStarted) return@LaunchedEffect
        queueStarted = true
        val job = scope.launch {
            try {
                for (id in taskIds) {
                    val task = AppRepository.taskById(id) ?: continue
                    if (task.status != TaskStatus.QUEUED) continue
                    currentTaskId = task.id
                    val engine = PublishEngine(act, task, box)
                    engine.run()
                    delay(800)
                }
                delay(450)
                runCatching { act.finish() }
            } catch (e: CancellationException) {
                AppRepository.cancelQueuedTasks()
                withContext(NonCancellable) {
                    delay(250)
                    runCatching { act.finish() }
                }
                throw e
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    runCatching { act.toast("发布队列异常：${t.message ?: t.javaClass.simpleName}") }
                    runCatching { act.finish() }
                }
            }
        }
        activeJob = job
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(PageBg)
            .windowInsetsPadding(WindowInsets.systemBars)
            .imePadding(),
    ) {
        MpTopBar(
            title = "自动发布",
            subtitle = "任务 $index / $total",
            actions = {
                TextButton(
                    onClick = { confirmAbort = true },
                    enabled = !aborting,
                ) {
                    Text("中止", color = if (aborting) TextTertiary else ErrorRed, fontWeight = FontWeight.SemiBold)
                }
            },
        )
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 4.dp),
            shape = RoundedCornerShape(14.dp),
            color = Color.White,
        ) {
            Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
                if (currentTask == null) {
                    Text("没有待执行的任务", style = MaterialTheme.typography.bodyMedium, color = TextSecondary)
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        PlatformDot(currentTask.platformId, 9.dp)
                        Text(
                            Platforms.name(currentTask.platformId),
                            modifier = Modifier.padding(start = 6.dp),
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Text(
                            "· $accountName",
                            modifier = Modifier.padding(start = 6.dp),
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            color = TextSecondary,
                        )
                        Spacer(modifier = Modifier.weight(1f))
                        StatusBadge(
                            text = currentTask.status.label,
                            color = currentTask.status.badgeColor(),
                            background = currentTask.status.badgeBackground(),
                        )
                    }
                    Text(
                        text = currentTask.title.ifBlank { "（无标题）" },
                        modifier = Modifier.padding(top = 5.dp),
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val detail = buildString {
                        append("阶段：").append(currentTask.stage.ifBlank { "等待开始" })
                        if (currentTask.message.isNotBlank()) append("  ·  ").append(currentTask.message)
                    }
                    Text(
                        text = detail,
                        modifier = Modifier.padding(top = 3.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = if (currentTask.status == TaskStatus.FAILED) ErrorRed else TextSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 6.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(Color.White),
        ) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    FrameLayout(ctx).also { container = it }
                },
            )
        }
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 112.dp, max = 156.dp)
                .padding(horizontal = 12.dp, vertical = 6.dp),
            shape = RoundedCornerShape(14.dp),
            color = Color(0xFF0F172A),
        ) {
            Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                Text(
                    text = "运行日志（${logs.size}）",
                    color = Color(0xFFCBD5E1),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Column(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .verticalScroll(logScroll)
                        .padding(top = 4.dp),
                ) {
                    if (logs.isEmpty()) {
                        Text("等待日志输出…", color = Color(0xFF94A3B8), fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                    } else {
                        logs.takeLast(60).forEach { line ->
                            Text(
                                text = line,
                                color = if (line.contains("失败") || line.contains("中断") || line.contains("异常")) {
                                    Color(0xFFFCA5A5)
                                } else {
                                    Color(0xFFE2E8F0)
                                },
                                fontSize = 11.sp,
                                lineHeight = 15.sp,
                                fontFamily = FontFamily.Monospace,
                            )
                        }
                    }
                }
            }
        }
    }

    if (confirmAbort) {
        AlertDialog(
            onDismissRequest = { confirmAbort = false },
            title = { Text("中止发布队列？") },
            text = { Text("当前任务会标记为已取消，剩余排队任务也会全部取消；已提交到平台的操作不会撤销。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmAbort = false
                        aborting = true
                        AppRepository.cancelQueuedTasks()
                        val job = activeJob
                        if (job != null) {
                            job.cancel()
                        } else {
                            activity?.finish()
                        }
                    },
                ) { Text("中止队列", color = ErrorRed) }
            },
            dismissButton = {
                TextButton(onClick = { confirmAbort = false }) { Text("继续发布") }
            },
        )
    }
}
