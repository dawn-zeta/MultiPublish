package com.multipublish.mobile.platform.plugins

import com.multipublish.mobile.platform.AppTarget
import com.multipublish.mobile.platform.BasePlatformPlugin
import com.multipublish.mobile.platform.LoginBase
import com.multipublish.mobile.platform.PlatformDef

object KuaishouPlugin : BasePlatformPlugin() {
    override val def = PlatformDef(
        id = "kuaishou",
        name = "快手",
        colorHex = "#FF5A1F",
        homeUrl = "https://cp.kuaishou.com/",
        publishUrl = "https://cp.kuaishou.com/article/publish/video",
        verifyUrl = "https://cp.kuaishou.com/article/manage/video",
        verifyUrlPattern = Regex("cp\\.kuaishou\\.com/article/manage/"),
        supportsSchedule = true,
    )

    override val appTarget =
        AppTarget("快手", listOf("com.smile.gifmaker", "com.kuaishou.nebula"))

    override val uploadEntryTexts =
        listOf("上传视频", "点击上传", "选择视频", "发布视频")

    override fun isLoggedIn(base: LoginBase, text: String, host: String): Boolean =
        host == "cp.kuaishou.com"
}
