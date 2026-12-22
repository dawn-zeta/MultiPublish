package com.multipublish.mobile.platform.plugins

import com.multipublish.mobile.platform.AppTarget
import com.multipublish.mobile.platform.BasePlatformPlugin
import com.multipublish.mobile.platform.LoginBase
import com.multipublish.mobile.platform.PlatformDef
import com.multipublish.mobile.platform.Platforms

object XiaohongshuPlugin : BasePlatformPlugin() {
    override val def = PlatformDef(
        id = "xiaohongshu",
        name = "小红书",
        colorHex = "#FF2442",
        homeUrl = "https://creator.xiaohongshu.com/",
        publishUrl = "https://creator.xiaohongshu.com/publish/publish?from=homepage&target=video",
        verifyUrl = "https://creator.xiaohongshu.com/new/note-manager",
        verifyUrlPattern = Regex("note-manager"),
        titleLimit = 20,
        verifyTitleTrim = 20,
        supportsSchedule = true,
        supportsOriginal = true,
    )

    override val appTarget = AppTarget("小红书", listOf("com.xingin.xhs"))

    override val uploadEntryTexts =
        listOf("上传视频", "点击上传", "选择视频", "上传作品")

    override fun isLoggedIn(base: LoginBase, text: String, host: String): Boolean =
        host == "creator.xiaohongshu.com" || host == "creator.rednote.com"

    override fun verifyUrlFor(currentUrl: String): String {
        val host = Platforms.hostOf(currentUrl)
        if (host == "creator.rednote.com" || host.endsWith(".rednote.com")) {
            return "https://creator.rednote.com/new/note-manager"
        }
        return def.verifyUrl
    }
}
