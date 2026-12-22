package com.multipublish.mobile.platform.plugins

import com.multipublish.mobile.platform.AppTarget
import com.multipublish.mobile.platform.BasePlatformPlugin
import com.multipublish.mobile.platform.LoginBase
import com.multipublish.mobile.platform.PlatformDef

object BilibiliPlugin : BasePlatformPlugin() {
    override val def = PlatformDef(
        id = "bilibili",
        name = "哔哩哔哩",
        colorHex = "#00AEEC",
        homeUrl = "https://member.bilibili.com/",
        publishUrl = "https://member.bilibili.com/platform/upload/video/frame",
        verifyUrl = "https://member.bilibili.com/platform/upload-manager/article",
        verifyUrlPattern = Regex("member\\.bilibili\\.com/platform/upload-manager/"),
        supportsSchedule = true,
    )

    override val appTarget =
        AppTarget("哔哩哔哩", listOf("tv.danmaku.bili", "tv.danmaku.bilibilihd"))

    override val uploadEntryTexts =
        listOf("上传视频", "点击上传", "选择视频", "上传稿件")

    override fun isLoggedIn(base: LoginBase, text: String, host: String): Boolean =
        host == "member.bilibili.com"
}
