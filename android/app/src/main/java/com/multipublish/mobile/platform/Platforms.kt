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
        val overrides: Map<String, PlatformPluginConfig> = emptyMap(),
        val defs: List<PlatformDef> = emptyList(),
        val defById: Map<String, PlatformDef> = emptyMap(),
        val effectivePlugins: Map<String, PlatformPlugin> = emptyMap(),
        val recipeById: Map<String, PlatformPluginConfig> = emptyMap(),
        val loginConfigById: Map<String, PlatformPluginConfig> = emptyMap(),
    )

    @Volatile
    private var custom: CustomState = CustomState()

    val builtinIdsOrdered: List<String> get() = plugins.map { it.def.id }

    val all: List<PlatformDef>
        get() = plugins.map { (custom.effectivePlugins[it.def.id] ?: it).def } + custom.defs

    val builtinIds: Set<String> get() = byId.keys

    /** 内置平台原始插件（未被覆盖配置包裹），用于生成默认配置 */
    fun rawPlugin(id: String): PlatformPlugin? = byId[id]

    fun plugin(id: String): PlatformPlugin? = custom.effectivePlugins[id] ?: byId[id]

    /** JSON 配方引擎接管发布用的配置（自定义插件，或内置平台覆盖且写了 steps） */
    fun config(id: String): PlatformPluginConfig? = custom.recipeById[id]

    /** 通用登录判定用的配置（自定义插件，或内置平台覆盖且写了 login 字段） */
    fun loginConfig(id: String): PlatformPluginConfig? = custom.loginConfigById[id]

    fun overrideConfig(id: String): PlatformPluginConfig? = custom.overrides[id]

    fun isConfigPlugin(id: String): Boolean = custom.configById.containsKey(id)

    fun customPlugins(): List<PlatformPluginConfig> = custom.configs

    private fun effectivePlugin(base: PlatformPlugin): PlatformPlugin =
        custom.effectivePlugins[base.def.id] ?: base

    fun setConfigPlugins(configs: List<PlatformPluginConfig>) {
        val valid = configs.distinctBy { it.id }
        val overrides = valid.filter { it.id in byId.keys }.associateBy { it.id }
        val customConfigs = valid.filter { it.id !in byId.keys }
        val customDefs = customConfigs.map { it.toPlatformDef() }
        val effective = HashMap<String, PlatformPlugin>()
        for ((id, base) in byId) {
            val override = overrides[id] ?: continue
            effective[id] = wrapBuiltin(base, override)
        }
        val recipe = HashMap<String, PlatformPluginConfig>()
        val login = HashMap<String, PlatformPluginConfig>()
        for (config in valid) {
            if (config.id !in byId.keys) {
                recipe[config.id] = config
                login[config.id] = config
            } else {
                if (config.publish.steps.isNotEmpty()) recipe[config.id] = config
                if (PluginConfig.hasCustomLogin(config.login)) login[config.id] = config
            }
        }
        custom = CustomState(
            configs = customConfigs,
            configById = customConfigs.associateBy { it.id },
            overrides = overrides,
            defs = customDefs,
            defById = customDefs.associateBy { it.id },
            effectivePlugins = effective,
            recipeById = recipe,
            loginConfigById = login,
        )
    }

    /**
     * 内置平台覆盖规则：元数据始终覆盖；publish.steps 非空时改用 JSON 配方接管发布；
     * steps 为空时沿用内置发布引擎，验真地址/标题截断长度仅在与内置默认值不同时覆盖
     * （导出 JSON 即当前生效配置）。
     */
    private fun wrapBuiltin(base: PlatformPlugin, override: PlatformPluginConfig): PlatformPlugin {
        val baseDef = base.def
        val verify = override.publish.verify
        val defaultVerifyUrl = base.verifyUrlFor(baseDef.homeUrl)
        val overrideVerifyUrl = verify.url.orEmpty()
        val verifyUrlChanged = overrideVerifyUrl != defaultVerifyUrl
        val trimChanged = verify.titleTrimLength != baseDef.verifyTitleTrim
        val effectiveDef = baseDef.copy(
            name = override.name,
            colorHex = override.color,
            homeUrl = override.homeUrl,
            publishUrl = override.publishUrl,
            verifyUrl = if (verifyUrlChanged) overrideVerifyUrl else baseDef.verifyUrl,
            verifyTitleTrim = if (trimChanged) verify.titleTrimLength else baseDef.verifyTitleTrim,
            supportsOriginal = override.declareOriginal,
        )
        return object : PlatformPlugin by base {
            override val def: PlatformDef get() = effectiveDef
            override fun verifyUrlFor(currentUrl: String): String =
                if (verifyUrlChanged) overrideVerifyUrl else base.verifyUrlFor(currentUrl)
        }
    }

    fun get(id: String): PlatformDef? = plugin(id)?.def ?: custom.defById[id]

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
    val recipe = Platforms.config(platformId)
    if (recipe != null) {
        return "${recipe.name}插件配置暂不支持定时发布，请取消定时或取消勾选该账号"
    }
    val plugin = Platforms.plugin(platformId)
    if (plugin == null) {
        return "未知平台，无法定时发布"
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
