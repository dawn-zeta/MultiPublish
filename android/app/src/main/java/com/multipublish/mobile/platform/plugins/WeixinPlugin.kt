package com.multipublish.mobile.platform.plugins

import com.multipublish.mobile.platform.AppTarget
import com.multipublish.mobile.platform.BasePlatformPlugin
import com.multipublish.mobile.platform.LoginBase
import com.multipublish.mobile.platform.PlatformDef

object WeixinPlugin : BasePlatformPlugin() {
    override val def = PlatformDef(
        id = "weixin",
        name = "视频号",
        colorHex = "#07C160",
        homeUrl = "https://channels.weixin.qq.com/",
        publishUrl = "https://channels.weixin.qq.com/platform/post/create",
        verifyUrl = "https://channels.weixin.qq.com/platform/post/list",
        verifyUrlPattern = Regex("channels\\.weixin\\.qq\\.com/platform/post/list"),
        titleLimit = 20,
        supportsOriginal = true,
    )

    override val appTarget = AppTarget(
        "微信",
        listOf("com.tencent.mm"),
        "微信可能无法直达视频号发表页，可在微信内打开发布入口",
    )

    override val uploadEntryTexts =
        listOf("上传视频", "添加视频", "上传作品", "选择视频", "点击上传")

    private val workspaceRoute = Regex("^/platform(/|$)")
    private val workspaceText = Regex("发表视频|内容管理|数据概览|动态管理|视频号助手|创作管理|数据中心")

    override fun isLoggedIn(base: LoginBase, text: String, host: String): Boolean =
        host == "channels.weixin.qq.com" &&
            (workspaceRoute.containsMatchIn(base.path) || workspaceText.containsMatchIn(text))
}
