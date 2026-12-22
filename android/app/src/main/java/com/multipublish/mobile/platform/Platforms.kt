package com.multipublish.mobile.platform

import com.multipublish.mobile.data.Draft
import com.multipublish.mobile.platform.plugins.BilibiliPlugin
import com.multipublish.mobile.platform.plugins.DouyinPlugin
import com.multipublish.mobile.platform.plugins.KuaishouPlugin
import com.multipublish.mobile.platform.plugins.QqmediaPlugin
import com.multipublish.mobile.platform.plugins.ToutiaoPlugin
import com.multipublish.mobile.platform.plugins.WeixinPlugin
import com.multipublish.mobile.platform.plugins.XiaohongshuPlugin
import java.net.URI
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class PlatformDef(
    val id: String,
    val name: String,
    val colorHex: String,
    val homeUrl: String,
    val publishUrl: String,
    val verifyUrl: String = "",
    val verifyUrlPattern: Regex? = null,
    val titleLimit: Int? = null,
    val verifyTitleTrim: Int? = null,
    val supportsSchedule: Boolean = false,
    val supportsOriginal: Boolean = false,
    /** 自动发布仅抖音、头条会自动上传自定义封面，其余平台由视频自动生成封面 */
    val supportsCover: Boolean = false,
    /** 是否为 JSON 配置扩展插件（非内置适配器） */
    val custom: Boolean = false,
)

/** 官方 App 兜底目标：App 名称、包名候选与提示备注 */
data class AppTarget(
    val appName: String,
    val packages: List<String>,
    val note: String = "",
)

data class LoginBase(
    val url: String,
    val host: String,
    val path: String,
    val name: String,
    val visibleLogin: Boolean,
    val loginText: Boolean,
    val text: String,
)

data class LoginResult(
    val loggedIn: Boolean,
    val pending: Boolean,
    val name: String,
)

/** 内置平台插件与 JSON 配置插件的统一注册表 */
object Platforms {
    val plugins: List<PlatformPlugin> = listOf(
        DouyinPlugin,
        KuaishouPlugin,
        XiaohongshuPlugin,
        ToutiaoPlugin,
        WeixinPlugin,
        BilibiliPlugin,
        QqmediaPlugin,
    )

    private val builtinDefs: List<PlatformDef> = plugins.map { it.def }

    private val byId: Map<String, PlatformPlugin> = plugins.associateBy { it.def.id }

    private data class CustomState(
        val configs: List<PlatformPluginConfig> = emptyList(),
        val configById: Map<String, PlatformPluginConfig> = emptyMap(),
        val defs: List<PlatformDef> = emptyList(),
        val defById: Map<String, PlatformDef> = emptyMap(),
    )

    @Volatile
    private var custom: CustomState = CustomState()

    val all: List<PlatformDef> get() = builtinDefs + custom.defs

    val builtinIds: Set<String> get() = byId.keys

    fun plugin(id: String): PlatformPlugin? = byId[id]

    fun config(id: String): PlatformPluginConfig? = custom.configById[id]

    fun isConfigPlugin(id: String): Boolean = custom.configById.containsKey(id)

    fun customPlugins(): List<PlatformPluginConfig> = custom.configs

    fun setConfigPlugins(configs: List<PlatformPluginConfig>) {
        val valid = configs.filter { it.id !in byId.keys }.distinctBy { it.id }
        val defs = valid.map { it.toPlatformDef() }
        custom = CustomState(
            configs = valid,
            configById = valid.associateBy { it.id },
            defs = defs,
            defById = defs.associateBy { it.id },
        )
    }

    fun get(id: String): PlatformDef? = byId[id]?.def ?: custom.defById[id]

    fun name(id: String): String = get(id)?.name ?: id

    fun appTarget(id: String): AppTarget? = byId[id]?.appTarget

    fun hostOf(url: String): String = runCatching { URI(url).host ?: "" }.getOrDefault("").lowercase()

    fun pathOf(url: String): String = runCatching { URI(url).path ?: "" }.getOrDefault("")
}

fun formatScheduleTime(epochMs: Long): String =
    SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.CHINA).format(Date(epochMs))

/**
 * 定时发布前置校验：返回 null 表示通过，否则返回可直接展示的中文原因。
 */
fun validateSchedule(
    platformId: String,
    scheduledAt: Long,
    now: Long = System.currentTimeMillis(),
): String? {
    if (scheduledAt <= 0L) return null
    val plugin = Platforms.plugin(platformId)
    if (plugin == null) {
        val config = Platforms.config(platformId)
        return if (config != null) {
            "${config.name}暂不支持定时发布，请取消定时或取消勾选该账号"
        } else {
            "未知平台，无法定时发布"
        }
    }
    return plugin.validateSchedule(scheduledAt, now)
}

fun Draft.titleForPlatform(platformId: String): String {
    val limit = Platforms.get(platformId)?.titleLimit ?: return title.trim()
    val codePoints = title.trim().codePoints().toArray()
    if (codePoints.size <= limit) return title.trim()
    return String(codePoints, 0, limit)
}

fun Draft.topicsForPlatform(): List<String> =
    topics.map { it.trim().removePrefix("#").trim() }.filter { it.isNotEmpty() }.distinct()
