package com.multipublish.mobile.platform

import java.net.URI

/** JSON 配置插件的登录判定，规则对齐桌面端 src/main/plugin-engine.ts 的 evaluatePluginLogin */
object ConfigLogin {
    val DEFAULT_LOGIN_SELECTORS = listOf(
        "main#login-form",
        ".login-box-container",
        "[class*=login-box]",
        "[class*=login-container]",
        "[class*=qrcode]",
        "[class*=qr-code]",
        "img[alt*=qrcode i]",
        "img[src*=qrcode i]",
    )
    val DEFAULT_LOGIN_TEXT_PATTERNS = listOf(
        "扫码登录",
        "手机号登录",
        "验证码登录",
        "QQ登录",
        "微信登录",
        "APP扫一扫登录",
    )
    val DEFAULT_NAME_SELECTORS = listOf(
        "[class*=user-name]",
        "[class*=username]",
        "[class*=nickname]",
        "[class*=account-name]",
        "[class*=userName]",
        "[class*=nickName]",
    )
    const val DEFAULT_LOGGED_OUT_PATH_PATTERN = "^/(login|passport|signin|auth)(/|\$)"

    data class Settings(
        val loginSelectors: List<String>,
        val loggedInSelectors: List<String>,
        val nameSelectors: List<String>,
        val loginTextPatterns: List<String>,
    )

    data class Probe(
        val url: String,
        val host: String,
        val path: String,
        val loginEl: Boolean,
        val loggedInEl: Boolean,
        val loginText: Boolean,
        val name: String,
        val text: String,
    )

    fun resolve(config: PlatformPluginConfig): Settings {
        val login = config.login
        val loginSelectors = login.loginSelectors.ifEmpty { DEFAULT_LOGIN_SELECTORS }
        val nameSelectors = login.nameSelectors.ifEmpty { DEFAULT_NAME_SELECTORS }
        val loginTextPatterns = when {
            login.loginTextPatterns.isNotEmpty() -> login.loginTextPatterns
            login.loginSelectors.isNotEmpty() -> emptyList()
            else -> DEFAULT_LOGIN_TEXT_PATTERNS
        }
        return Settings(
            loginSelectors = loginSelectors,
            loggedInSelectors = login.loggedInSelectors,
            nameSelectors = nameSelectors,
            loginTextPatterns = loginTextPatterns,
        )
    }

    fun pluginHosts(config: PlatformPluginConfig): List<String> {
        if (config.login.hosts.isNotEmpty()) return config.login.hosts
        val hosts = ArrayList<String>()
        for (url in listOf(config.homeUrl, config.publishUrl)) {
            runCatching { URI(url).host }.getOrNull()?.takeIf { it.isNotBlank() }?.let { hosts.add(it) }
        }
        return hosts
    }

    fun hostMatches(host: String, targets: List<String>): Boolean {
        val normalizedHost = host.lowercase()
        if (normalizedHost.isEmpty()) return false
        return targets.any { raw ->
            val target = raw.trim().lowercase()
            if (target.isEmpty()) return@any false
            normalizedHost == target || normalizedHost.endsWith(".$target")
        }
    }

    fun isLoginPath(url: String): Boolean {
        val path = Platforms.pathOf(url)
        if (path.isEmpty()) return false
        return Regex(DEFAULT_LOGGED_OUT_PATH_PATTERN, RegexOption.IGNORE_CASE).containsMatchIn(path)
    }

    fun evaluate(config: PlatformPluginConfig, probe: Probe): LoginResult {
        val settings = resolve(config)
        val host = probe.host.lowercase()
        val pathPattern = config.login.loggedOutPathPattern?.let { raw ->
            runCatching { Regex(raw, RegexOption.IGNORE_CASE) }.getOrNull()
        } ?: Regex(DEFAULT_LOGGED_OUT_PATH_PATTERN, RegexOption.IGNORE_CASE)
        val pathLogin = pathPattern.containsMatchIn(probe.path)
        val hostOk = hostMatches(host, pluginHosts(config))
        val loginSignals = probe.loginEl || probe.loginText
        val loggedIn = if (hostOk && !pathLogin) {
            if (settings.loggedInSelectors.isNotEmpty()) {
                probe.loggedInEl && !loginSignals
            } else {
                !loginSignals
            }
        } else {
            false
        }
        val pending = !loggedIn && (
            loginSignals ||
                pathLogin ||
                host.isEmpty() ||
                Regex("login|passport|signin|sso|auth", RegexOption.IGNORE_CASE).containsMatchIn(host) ||
                probe.text.trim().length < 20
            )
        return LoginResult(loggedIn = loggedIn, pending = pending, name = probe.name)
    }
}
