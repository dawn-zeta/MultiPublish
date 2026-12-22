package com.multipublish.mobile.platform

/**
 * 内置平台插件接口：对齐桌面端 BuiltinPlatformPlugin 的职责划分。
 * 平台差异（选择器、登录判定、定时/原创/封面等能力、App 兜底包名）全部由插件提供，
 * PublishEngine 只保留与平台无关的通用流水线。
 */
interface PlatformPlugin {
    val def: PlatformDef

    /** 手机端官方 App 兜底：App 名称、包名与备注 */
    val appTarget: AppTarget? get() = null

    /** 上传入口候选文案，按优先级排序 */
    val uploadEntryTexts: List<String> get() = DEFAULT_UPLOAD_ENTRY_TEXTS

    /** 是否在 App 内自动勾选「声明原创」；抖音需在平台页面人工确认，故为 false */
    val originalAutoClick: Boolean get() = true

    /** 上传完成后是否延迟再次回填文案（头条上传后会重置表单） */
    val refillAfterUpload: Boolean get() = false

    fun evaluateLogin(base: LoginBase): LoginResult

    /** 作品管理页地址，默认取 def.verifyUrl；平台可按当前域名改写（如小红书 rednote 站点） */
    fun verifyUrlFor(currentUrl: String): String = def.verifyUrl

    /** 定时发布前置校验：返回 null 表示通过，否则返回可直接展示的中文原因 */
    fun validateSchedule(scheduledAt: Long, now: Long = System.currentTimeMillis()): String?

    companion object {
        val DEFAULT_UPLOAD_ENTRY_TEXTS: List<String> =
            listOf("上传视频", "发布视频", "发布作品", "上传作品", "添加视频", "选择视频", "点击上传")
    }
}

/**
 * 内置插件基类：统一处理登录/登出路径、登录域名、加载中（正文过短）与 pending 语义，
 * 子类只需实现 isLoggedIn 判断已登录工作区特征。
 */
abstract class BasePlatformPlugin : PlatformPlugin {
    final override fun evaluateLogin(base: LoginBase): LoginResult {
        val host = base.host.lowercase()
        val urlLooksLogin = LOGIN_PATH_PATTERN.containsMatchIn(base.path)
        val hostLooksLogin = LOGIN_HOST_PATTERN.containsMatchIn(host)
        val looksLoggedOut = base.visibleLogin || base.loginText || urlLooksLogin || hostLooksLogin
        val loading = base.text.trim().length < 20
        val loggedIn = if (looksLoggedOut || loading) false else isLoggedIn(base, base.text, host)
        // 既无登录中标记、也未达到已登录工作区特征时视为“尚未就绪”，不要写成已登录或已登出
        return LoginResult(loggedIn = loggedIn, pending = !loggedIn && !looksLoggedOut, name = base.name.trim())
    }

    protected abstract fun isLoggedIn(base: LoginBase, text: String, host: String): Boolean

    override fun validateSchedule(scheduledAt: Long, now: Long): String? {
        if (scheduledAt <= 0L) return null
        if (!def.supportsSchedule) {
            return def.name + "暂不支持定时发布，请取消定时或取消勾选该账号"
        }
        if (scheduledAt - now < 5 * 60_000L) return "定时发布时间必须晚于当前时间至少 5 分钟"
        return null
    }

    companion object {
        private val LOGIN_PATH_PATTERN =
            Regex("^/(login|passport|signin|auth|sso|userauth)(\\.|/|$)", RegexOption.IGNORE_CASE)
        private val LOGIN_HOST_PATTERN =
            Regex("^(login|passport|signin|auth|sso)\\.", RegexOption.IGNORE_CASE)
    }
}
