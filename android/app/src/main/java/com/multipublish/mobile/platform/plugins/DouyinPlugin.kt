package com.multipublish.mobile.platform.plugins

import com.multipublish.mobile.platform.AppTarget
import com.multipublish.mobile.platform.BasePlatformPlugin
import com.multipublish.mobile.platform.LoginBase
import com.multipublish.mobile.platform.PlatformDef

object DouyinPlugin : BasePlatformPlugin() {
    override val def = PlatformDef(
        id = "douyin",
        name = "抖音",
        colorHex = "#111827",
        homeUrl = "https://creator.douyin.com/",
        publishUrl = "https://creator.douyin.com/creator-micro/content/upload",
        verifyUrl = "https://creator.douyin.com/creator-micro/content/manage",
        verifyUrlPattern = Regex("creator\\.douyin\\.com/creator-micro/content/manage"),
        titleLimit = 30,
        verifyTitleTrim = 30,
        supportsSchedule = true,
        supportsOriginal = true,
        supportsCover = true,
    )

    override val appTarget =
        AppTarget("抖音", listOf("com.ss.android.ugc.aweme", "com.ss.android.ugc.aweme.lite"))

    override val uploadEntryTexts =
        listOf("上传视频", "点击上传", "选择视频", "上传作品", "添加视频")

    /** 抖音原创声明需在平台页面人工确认，跳过自动勾选 */
    override val originalAutoClick = false

    // 未登录直开创作页时会短暂出现公开营销落地页（含“我是创作者”等文案），需排除
    private val landingText =
        Regex("我是创作者|我是MCN机构|一站式创作与服务平台|AI 赋能创作者|助力创作者高效运营|机构服务权益")

    private val workspaceText = Regex(
        "上传视频|发布视频|作品描述|视频标题|作品标题|作品管理|视频管理|内容管理|数据中心|互动管理|创作服务|创作中心|我的作品|草稿箱|定时发布|选择视频|点击上传|添加视频|上传作品|高清上传|保存草稿",
    )

    override fun isLoggedIn(base: LoginBase, text: String, host: String): Boolean =
        host == "creator.douyin.com" && !landingText.containsMatchIn(text) && workspaceText.containsMatchIn(text)

    override fun validateSchedule(scheduledAt: Long, now: Long): String? {
        super.validateSchedule(scheduledAt, now)?.let { return it }
        val delta = scheduledAt - now
        if (delta < 2 * 3600_000L) return "抖音要求定时发布时间至少在 2 小时后"
        if (delta > 14L * 24 * 3600_000L) return "抖音要求定时发布时间在 14 天以内"
        return null
    }
}
