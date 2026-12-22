package com.multipublish.mobile.platform.plugins

import com.multipublish.mobile.platform.AppTarget
import com.multipublish.mobile.platform.BasePlatformPlugin
import com.multipublish.mobile.platform.LoginBase
import com.multipublish.mobile.platform.PlatformDef

object ToutiaoPlugin : BasePlatformPlugin() {
    override val def = PlatformDef(
        id = "toutiao",
        name = "头条号",
        colorHex = "#F04438",
        homeUrl = "https://mp.toutiao.com/",
        publishUrl = "https://mp.toutiao.com/profile_v4/xigua/upload-video",
        verifyUrl = "https://mp.toutiao.com/profile_v4/manage/content/all",
        verifyUrlPattern = Regex("mp\\.toutiao\\.com/profile_v4/manage/content/"),
        titleLimit = 30,
        verifyTitleTrim = 30,
        supportsSchedule = true,
        supportsCover = true,
    )

    override val appTarget =
        AppTarget("今日头条", listOf("com.ss.android.article.news", "com.ss.android.article.video"))

    override val uploadEntryTexts =
        listOf("上传视频", "点击上传", "选择视频", "选择文件")

    /** 头条上传完成后会重置/覆盖表单，需要延迟再回填一次文案 */
    override val refillAfterUpload = true

    override fun isLoggedIn(base: LoginBase, text: String, host: String): Boolean =
        host == "mp.toutiao.com"
}
