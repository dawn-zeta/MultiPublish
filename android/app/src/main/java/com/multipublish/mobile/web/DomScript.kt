package com.multipublish.mobile.web

import android.content.Context
import java.util.concurrent.ConcurrentHashMap

/**
 * 注入页面的 JS 助手：通用核心 + 当前平台插件脚本。
 * 平台脚本位于 assets/mp/platforms/<platformId>.js，只注入当前发布/检测的平台。
 */
object DomScript {
    private val cache = ConcurrentHashMap<String, String>()
    private val platformIdPattern = Regex("^[a-z0-9_-]+$")

    fun helper(context: Context, platformId: String? = null): String {
        val id = platformId?.takeIf { it.isNotBlank() && platformIdPattern.matches(it) } ?: ""
        return cache.getOrPut(id) { load(context.applicationContext, id) }
    }

    private fun load(context: Context, platformId: String): String {
        val assets = context.assets
        val core = assets.open("mp/helper_core.js")
            .bufferedReader(Charsets.UTF_8).use { it.readText() }.trimEnd()
        if (platformId.isEmpty()) return core
        val platform = runCatching {
            assets.open("mp/platforms/$platformId.js")
                .bufferedReader(Charsets.UTF_8).use { it.readText() }.trimEnd()
        }.getOrNull() ?: return core
        // 分号分隔两个 IIFE，避免换行后括号相连被解析成函数调用
        return "$core;\n;\n$platform"
    }
}
