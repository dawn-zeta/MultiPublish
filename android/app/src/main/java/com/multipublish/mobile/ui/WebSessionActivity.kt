package com.multipublish.mobile.ui

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.multipublish.mobile.data.Account
import com.multipublish.mobile.data.AccountStatus
import com.multipublish.mobile.data.AppRepository
import com.multipublish.mobile.platform.Platforms
import com.multipublish.mobile.web.DomScript
import com.multipublish.mobile.web.ManagedWebView
import com.multipublish.mobile.web.WebTools
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

class WebSessionActivity : ComponentActivity() {
    companion object {
        const val EXTRA_ACCOUNT_ID = "accountId"
        const val EXTRA_URL = "url"
        const val EXTRA_TITLE = "title"

        fun intent(context: Context, accountId: String, url: String? = null, title: String? = null): Intent =
            Intent(context, WebSessionActivity::class.java)
                .putExtra(EXTRA_ACCOUNT_ID, accountId)
                .putExtra(EXTRA_URL, url)
                .putExtra(EXTRA_TITLE, title)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val accountId = intent.getStringExtra(EXTRA_ACCOUNT_ID).orEmpty()
        val customUrl = intent.getStringExtra(EXTRA_URL)
        val customTitle = intent.getStringExtra(EXTRA_TITLE)
        setContent {
            MpTheme {
                SessionScreen(accountId, customUrl, customTitle)
            }
        }
    }
}

@Composable
private fun SessionScreen(accountId: String, customUrl: String?, customTitle: String?) {
    val accounts by AppRepository.accounts.collectAsStateWithLifecycle()
    val account = accounts.firstOrNull { it.id == accountId }
    val def = account?.let { Platforms.get(it.platformId) }
    val startUrl = customUrl?.takeIf { it.isNotBlank() } ?: def?.homeUrl.orEmpty()
    val pageTitle = customTitle?.takeIf { it.isNotBlank() } ?: "登录 ${def?.name ?: "平台"}"
    val pageContext = LocalContext.current
    val scope = rememberCoroutineScope()

    var webRef by remember { mutableStateOf<ManagedWebView?>(null) }
    var statusText by remember { mutableStateOf("页面加载中，请完成平台登录") }
    var loggedIn by remember { mutableStateOf(false) }
    var statusChecked by remember { mutableStateOf(false) }

    fun applyDecision(acc: Account, snap: WebTools.LoginSnapshot) {
        statusChecked = true
        if (snap.result.loggedIn) {
            loggedIn = true
            val detected = snap.name.takeIf { it.isNotBlank() }
            if (acc.status != AccountStatus.LOGGED_IN ||
                (!acc.customName && detected != null && detected != acc.name) ||
                acc.lastCheckedAt == 0L
            ) {
                AppRepository.setAccountStatus(acc.id, AccountStatus.LOGGED_IN, detected)
            }
            statusText = "已登录" + if (detected != null) "：$detected" else ""
        } else {
            loggedIn = false
            if (acc.status != AccountStatus.LOGGED_OUT) {
                AppRepository.setAccountStatus(acc.id, AccountStatus.LOGGED_OUT)
            }
            statusText = "尚未登录，请在下方页面完成扫码或登录操作"
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            webRef?.let { runCatching { it.destroy() } }
            webRef = null
        }
    }

    LaunchedEffect(accountId) {
        var candidate: Boolean? = null
        var count = 0
        while (isActive) {
            delay(2600)
            val mw = webRef ?: continue
            val acc = AppRepository.accountById(accountId) ?: continue
            val snap = runCatching { WebTools.probeLogin(mw, acc) }.getOrNull()
            if (snap == null) {
                candidate = null
                count = 0
                continue
            }
            if (snap.result.pending) {
                candidate = null
                count = 0
                if (!statusChecked) {
                    loggedIn = false
                    statusText = "等待页面加载或登录完成…"
                }
                continue
            }
            val decision = snap.result.loggedIn
            if (candidate == decision) count += 1 else {
                candidate = decision
                count = 1
            }
            if (count < 2) {
                statusText = if (decision) "检测到登录状态，正在确认…" else "正在确认登录状态…"
                continue
            }
            applyDecision(acc, snap)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(PageBg)
            .windowInsetsPadding(WindowInsets.systemBars)
            .imePadding(),
    ) {
        if (account == null || def == null) {
            MpTopBar(title = pageTitle, onBack = { pageContext.findActivity()?.finish() })
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    if (account == null) "账号不存在或已删除" else "平台插件已移除，无法打开登录页",
                    color = TextSecondary,
                )
            }
        } else {
            MpTopBar(
                title = pageTitle,
                subtitle = account.name,
                actions = {
                    val mw = webRef
                    TextButton(
                        onClick = {
                            if (mw == null) return@TextButton
                            scope.launch {
                                val first = runCatching { WebTools.probeLogin(mw, account) }.getOrNull()
                                if (first == null) {
                                    statusText = "登录检测失败，请等待页面加载完成后重试"
                                    return@launch
                                }
                                if (first.result.pending) {
                                    statusText = "页面尚未就绪，暂未判定为登录"
                                    return@launch
                                }
                                delay(800)
                                val second = runCatching { WebTools.probeLogin(mw, account) }.getOrNull()
                                if (second == null) {
                                    statusText = "登录检测失败，请等待页面加载完成后重试"
                                    return@launch
                                }
                                if (second.result.pending || second.result.loggedIn != first.result.loggedIn) {
                                    statusText = "登录状态尚未稳定，请稍候再试"
                                    return@launch
                                }
                                applyDecision(account, second)
                            }
                        },
                    ) { Text("检测并保存", fontSize = 13.sp, fontWeight = FontWeight.Medium) }
                    TextButton(onClick = { pageContext.findActivity()?.finish() }) {
                        Text("完成", fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    }
                },
            )
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                shape = RoundedCornerShape(12.dp),
                color = when {
                    loggedIn -> SuccessSoft
                    !statusChecked -> NeutralSoft
                    else -> WarnSoft
                },
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .background(
                                color = if (loggedIn) SuccessGreen else if (!statusChecked) TextTertiary else WarnAmber,
                                shape = RoundedCornerShape(4.dp),
                            ),
                    )
                    Text(
                        text = statusText,
                        modifier = Modifier.padding(start = 8.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = if (loggedIn) Color(0xFF166534) else TextPrimary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            AndroidView(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .padding(top = 6.dp),
                factory = { ctx ->
                    val frame = FrameLayout(ctx)
                    val mw = ManagedWebView(
                        activity = ctx.findActivity() ?: error("缺少 Activity"),
                        profileName = account.profileName,
                        helperJs = DomScript.helper(ctx.applicationContext, account.platformId),
                    )
                    frame.addView(mw.webView)
                    webRef?.destroy()
                    webRef = mw
                    if (startUrl.isNotBlank()) mw.loadUrl(startUrl)
                    frame
                },
            )
        }
    }
}
