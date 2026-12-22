package com.multipublish.mobile.web

import com.multipublish.mobile.data.Account
import com.multipublish.mobile.platform.LoginBase
import com.multipublish.mobile.platform.LoginResult
import com.multipublish.mobile.platform.Platforms
import org.json.JSONObject

/** 手机端统一使用桌面 Chrome UA，让各平台创作者后台呈现与桌面端一致的页面结构 */
object WebTools {
    private const val DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36"

    fun desktopUserAgent(): String = DESKTOP_UA

    data class LoginSnapshot(
        val result: LoginResult,
        val url: String,
        val title: String,
        val name: String,
    )

    suspend fun probeLogin(mw: ManagedWebView, account: Account? = null): LoginSnapshot {
        val info = mw.call("function(){ return __mp.pageInfo(); }")
        val url = info.optString("url").ifBlank { mw.currentUrl() }
        val plugin = account?.let { Platforms.plugin(it.platformId) }
        val base = LoginBase(
            url = url,
            host = info.optString("host").ifBlank { Platforms.hostOf(url) },
            path = info.optString("path").ifBlank { Platforms.pathOf(url) },
            name = info.optString("name"),
            visibleLogin = info.optBoolean("visibleLogin"),
            loginText = info.optBoolean("loginText"),
            text = info.optString("text"),
        )
        val result = if (plugin != null) {
            plugin.evaluateLogin(base)
        } else {
            LoginResult(loggedIn = false, pending = true, name = base.name)
        }
        return LoginSnapshot(
            result = result,
            url = url,
            title = info.optString("title"),
            name = result.name.ifBlank { base.name },
        )
    }
}
