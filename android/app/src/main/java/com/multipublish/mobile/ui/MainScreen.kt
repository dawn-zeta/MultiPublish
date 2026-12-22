package com.multipublish.mobile.ui

import android.app.Activity
import android.os.SystemClock
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.multipublish.mobile.data.Account
import com.multipublish.mobile.data.AccountStatus
import com.multipublish.mobile.data.AppRepository
import com.multipublish.mobile.data.Draft
import com.multipublish.mobile.platform.Platforms
import com.multipublish.mobile.web.DomScript
import com.multipublish.mobile.web.ManagedWebView
import com.multipublish.mobile.web.WebTools
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

private suspend fun performAccountCheck(activity: Activity, holder: FrameLayout, account: Account) {
    val def = Platforms.get(account.platformId) ?: return
    var web: ManagedWebView? = null
    try {
        val mw = ManagedWebView(activity, account.profileName, DomScript.helper(activity.applicationContext, account.platformId))
        web = mw
        holder.addView(mw.webView)
        val loaded = mw.loadUrlAndWait(def.homeUrl, 45_000L)
        if (!loaded && mw.currentUrl().isBlank()) return
        delay(2000)
        var finalSnap: WebTools.LoginSnapshot? = null
        var candidate: Boolean? = null
        var stableCount = 0
        val deadline = SystemClock.elapsedRealtime() + 22_000L
        while (SystemClock.elapsedRealtime() < deadline) {
            val s = runCatching { WebTools.probeLogin(mw, account) }.getOrNull()
            if (s != null) {
                if (s.result.pending) {
                    candidate = null
                    stableCount = 0
                } else {
                    val decision = s.result.loggedIn
                    if (candidate == decision) stableCount += 1 else {
                        candidate = decision
                        stableCount = 1
                    }
                    if (stableCount >= 2) {
                        finalSnap = s
                        break
                    }
                }
            }
            delay(1000)
        }
        val result = finalSnap ?: return
        if (result.result.loggedIn) {
            AppRepository.setAccountStatus(account.id, AccountStatus.LOGGED_IN, result.name.takeIf { it.isNotBlank() })
        } else {
            AppRepository.setAccountStatus(account.id, AccountStatus.LOGGED_OUT)
        }
    } finally {
        val mw = web
        if (mw != null) {
            runCatching { (mw.webView.parent as? ViewGroup)?.removeView(mw.webView) }
            runCatching { mw.destroy() }
        }
    }
}

@Composable
private fun TabIcon(kind: Int, selected: Boolean) {
    val color = if (selected) BrandBlue else TextSecondary
    Canvas(modifier = Modifier.size(22.dp)) {
        val strokeWidth = 1.8.dp.toPx()
        when (kind) {
            0 -> {
                drawCircle(
                    color = color,
                    radius = size.minDimension / 2f - strokeWidth,
                    style = Stroke(width = strokeWidth),
                )
                val cx = size.width / 2f
                val cy = size.height / 2f
                val arm = 4.5.dp.toPx()
                drawLine(color, Offset(cx - arm, cy), Offset(cx + arm, cy), strokeWidth = strokeWidth, cap = StrokeCap.Round)
                drawLine(color, Offset(cx, cy - arm), Offset(cx, cy + arm), strokeWidth = strokeWidth, cap = StrokeCap.Round)
            }
            1 -> {
                val cap = StrokeCap.Round
                for (i in 0..2) {
                    val y = size.height * (0.24f + i * 0.26f)
                    drawCircle(color = color, radius = 1.4.dp.toPx(), center = Offset(2.6.dp.toPx(), y))
                    drawLine(
                        color = color,
                        start = Offset(8.dp.toPx(), y),
                        end = Offset(size.width - 2.dp.toPx(), y),
                        strokeWidth = strokeWidth,
                        cap = cap,
                    )
                }
            }
            else -> {
                drawCircle(
                    color = color,
                    radius = size.minDimension * 0.19f,
                    center = Offset(size.width / 2f, size.height * 0.31f),
                    style = Stroke(width = strokeWidth),
                )
                drawArc(
                    color = color,
                    startAngle = 200f,
                    sweepAngle = 140f,
                    useCenter = false,
                    topLeft = Offset(size.width * 0.15f, size.height * 0.56f),
                    size = Size(size.width * 0.7f, size.height * 0.62f),
                    style = Stroke(width = strokeWidth, cap = StrokeCap.Round),
                )
            }
        }
    }
}

@Composable
fun MainScreen() {
    val context = LocalContext.current
    val activity = context.findActivity() as? ComponentActivity
    val accounts by AppRepository.accounts.collectAsStateWithLifecycle()
    val drafts by AppRepository.drafts.collectAsStateWithLifecycle()
    val tasks by AppRepository.tasks.collectAsStateWithLifecycle()

    var tab by rememberSaveable { mutableStateOf(0) }
    var editorDraftId by rememberSaveable { mutableStateOf<String?>(null) }
    var editorIsNew by rememberSaveable { mutableStateOf(false) }
    var checkingIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    val hiddenHolder = remember { mutableStateOf<FrameLayout?>(null) }
    val checkScope = rememberCoroutineScope()
    val checkSemaphore = remember { Semaphore(2) }

    fun checkAccount(account: Account) {
        val act = activity ?: return
        val holder = hiddenHolder.value ?: return
        if (account.id in checkingIds) return
        if (Platforms.get(account.platformId) == null) {
            context.toast("平台插件已移除，请重新导入插件或删除该账号")
            return
        }
        checkingIds = checkingIds + account.id
        checkScope.launch {
            try {
                checkSemaphore.withPermit { performAccountCheck(act, holder, account) }
            } finally {
                checkingIds = checkingIds - account.id
            }
        }
    }

    fun checkAllAccounts() {
        val list = AppRepository.accounts.value
        if (list.isEmpty()) {
            context.toast("还没有账号，请先添加账号")
            return
        }
        val idle = list.filter { it.id !in checkingIds }
        val missing = idle.count { Platforms.get(it.platformId) == null }
        if (missing > 0) context.toast("有 $missing 个账号的平台插件已移除，已跳过检测")
        idle.filter { Platforms.get(it.platformId) != null }.forEach { checkAccount(it) }
    }

    fun openLogin(account: Account) {
        val def = Platforms.get(account.platformId)
        if (def == null) {
            context.toast("平台插件已移除，请重新导入插件或删除该账号")
            return
        }
        context.startActivity(
            WebSessionActivity.intent(
                context = context,
                accountId = account.id,
                url = def.homeUrl,
                title = "登录 " + Platforms.name(account.platformId),
            ),
        )
    }

    fun openTaskWeb(task: com.multipublish.mobile.data.PublishTask) {
        val account = AppRepository.accountById(task.accountId)
        if (account == null) {
            context.toast("该任务的账号已删除，请使用「手机 App 发布」兜底")
            return
        }
        val def = Platforms.get(task.platformId)
        if (def == null) {
            context.toast("平台插件已移除，请重新导入插件后再打开网页处理")
            return
        }
        context.startActivity(
            WebSessionActivity.intent(
                context = context,
                accountId = account.id,
                url = def.publishUrl,
                title = def.name + " · 网页处理",
            ),
        )
    }

    Box(modifier = Modifier.fillMaxSize()) {
        AndroidView(
            modifier = Modifier
                .size(360.dp, 640.dp)
                .alpha(0f)
                .align(Alignment.Center),
            factory = { ctx ->
                FrameLayout(ctx).also { hiddenHolder.value = it }
            },
        )

        if (editorDraftId != null) {
            val draftId = editorDraftId.orEmpty()
            val initial: Draft? = if (editorIsNew) null else drafts.firstOrNull { it.id == draftId }
            DraftEditorScreen(
                draftId = draftId,
                initial = initial,
                accounts = accounts,
                onClose = {
                    editorDraftId = null
                    editorIsNew = false
                },
                onGoAccounts = {
                    editorDraftId = null
                    editorIsNew = false
                    tab = 2
                },
                onWebPublish = { ids ->
                    editorDraftId = null
                    editorIsNew = false
                    tab = 1
                    context.startActivity(RunnerActivity.intent(context, ids))
                },
                onAppPublish = { ids ->
                    editorDraftId = null
                    editorIsNew = false
                    tab = 1
                    ids.drop(1).takeIf { it.isNotEmpty() }?.let { rest ->
                        context.toast("其余 ${rest.size} 个任务请在任务页逐个点击「手机 App 发布」")
                    }
                    AppRepository.taskById(ids.firstOrNull().orEmpty())?.let { task ->
                        launchAppForTask(context, task)
                    }
                },
            )
        } else {
            Scaffold(
                modifier = Modifier.fillMaxSize(),
                containerColor = PageBg,
                bottomBar = {
                    NavigationBar(containerColor = Color.White, tonalElevation = 0.dp) {
                        NavigationBarItem(
                            selected = tab == 0,
                            onClick = { tab = 0 },
                            icon = { TabIcon(0, tab == 0) },
                            label = { Text("发布") },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = BrandBlue,
                                selectedTextColor = BrandBlue,
                                indicatorColor = BrandBlueSoft,
                                unselectedIconColor = TextSecondary,
                                unselectedTextColor = TextSecondary,
                            ),
                        )
                        NavigationBarItem(
                            selected = tab == 1,
                            onClick = { tab = 1 },
                            icon = { TabIcon(1, tab == 1) },
                            label = {
                                val queuedCount = tasks.count { it.status == com.multipublish.mobile.data.TaskStatus.QUEUED }
                                Text(if (queuedCount > 0) "任务($queuedCount)" else "任务")
                            },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = BrandBlue,
                                selectedTextColor = BrandBlue,
                                indicatorColor = BrandBlueSoft,
                                unselectedIconColor = TextSecondary,
                                unselectedTextColor = TextSecondary,
                            ),
                        )
                        NavigationBarItem(
                            selected = tab == 2,
                            onClick = { tab = 2 },
                            icon = { TabIcon(2, tab == 2) },
                            label = { Text("账号") },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = BrandBlue,
                                selectedTextColor = BrandBlue,
                                indicatorColor = BrandBlueSoft,
                                unselectedIconColor = TextSecondary,
                                unselectedTextColor = TextSecondary,
                            ),
                        )
                    }
                },
            ) { innerPadding ->
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding),
                ) {
                    when (tab) {
                        0 -> DraftListScreen(
                            drafts = drafts,
                            accounts = accounts,
                            onNew = {
                                editorDraftId = AppRepository.newId()
                                editorIsNew = true
                            },
                            onEdit = { draft ->
                                editorDraftId = draft.id
                                editorIsNew = false
                            },
                        )
                        1 -> TaskScreen(
                            tasks = tasks,
                            accounts = accounts,
                            onStartQueue = { ids ->
                                if (ids.isNotEmpty()) {
                                    context.startActivity(RunnerActivity.intent(context, ids))
                                }
                            },
                            onOpenWeb = { task -> openTaskWeb(task) },
                        )
                        else -> AccountScreen(
                            accounts = accounts,
                            checkingIds = checkingIds,
                            onAdd = { platformId ->
                                val account = AppRepository.addAccount(platformId)
                                openLogin(account)
                            },
                            onLogin = { account -> openLogin(account) },
                            onCheck = { account -> checkAccount(account) },
                            onCheckAll = { checkAllAccounts() },
                            onRename = { account, name -> AppRepository.renameAccount(account.id, name) },
                            onDelete = { account ->
                                AppRepository.deleteAccount(account.id)
                                context.toast("账号已删除")
                            },
                        )
                    }
                }
            }
        }
    }
}
