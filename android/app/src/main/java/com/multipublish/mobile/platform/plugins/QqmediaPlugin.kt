package com.multipublish.mobile.platform.plugins

import com.multipublish.mobile.platform.AppTarget
import com.multipublish.mobile.platform.BasePlatformPlugin
import com.multipublish.mobile.platform.LoginBase
import com.multipublish.mobile.platform.PlatformDef

object QqmediaPlugin : BasePlatformPlugin() {
    override val def = PlatformDef(
        id = "qqmedia",
        name = "企鹅号",
        colorHex = "#FFB000",
        homeUrl = "https://om.qq.com/",
        publishUrl = "https://om.qq.com/",
    )

    override val appTarget =
        AppTarget("企鹅号", listOf("com.tencent.om", "com.tencent.omlite"))

    private val workspaceText = Regex("内容管理|发布|数据")

    override fun isLoggedIn(base: LoginBase, text: String, host: String): Boolean =
        host == "om.qq.com" && workspaceText.containsMatchIn(text)
}
