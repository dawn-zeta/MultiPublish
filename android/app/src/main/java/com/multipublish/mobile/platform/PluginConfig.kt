package com.multipublish.mobile.platform

import com.multipublish.mobile.data.Draft
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

/** JSON 插件配置的解析与校验，规则对齐桌面端 src/main/plugin-config.ts */
object PluginConfig {
    val ID_PATTERN = Regex("^[a-z][a-z0-9_-]{1,39}$")
    private val COLOR_PATTERN = Regex("^#[0-9a-fA-F]{6}$")
    private val HTTP_PREFIX = Regex("^https?://", RegexOption.IGNORE_CASE)
    private val TEMPLATE_PATTERN = Regex("\\{\\{\\s*(title|description|topics)\\s*\\}\\}")

    fun parse(raw: Any?, reservedIds: Set<String>): PluginParseResult {
        val json = raw as? JSONObject
            ?: return PluginParseResult.Error("插件配置必须是 JSON 对象")

        val rawId = json.opt("id")
        if (rawId !is String || !ID_PATTERN.matches(rawId)) {
            return PluginParseResult.Error("id 必须是小写字母开头的 2~40 位小写字母、数字、- 或 _")
        }
        val isBuiltin = rawId in reservedIds

        val rawName = json.opt("name")
        if (rawName !is String || rawName.trim().isEmpty() || rawName.length > 30) {
            return PluginParseResult.Error("name 必须是 1~30 个字符的显示名称")
        }

        val rawColor = json.opt("color")
        if (rawColor !is String || !COLOR_PATTERN.matches(rawColor)) {
            return PluginParseResult.Error("color 必须是 #RRGGBB 格式的颜色")
        }

        var homeUrl = ""
        var publishUrl = ""
        for (field in listOf("homeUrl", "publishUrl")) {
            val value = if (json.has(field)) json.opt(field) else null
            if (value !is String || value.isEmpty()) {
                return PluginParseResult.Error("$field 必须是 URL 字符串")
            }
            httpUrlError(value, field)?.let { return PluginParseResult.Error(it) }
            if (field == "homeUrl") homeUrl = value else publishUrl = value
        }

        optionalStringError(json, "version", "version")?.let { return PluginParseResult.Error(it) }
        optionalStringError(json, "author", "author")?.let { return PluginParseResult.Error(it) }
        if (json.has("declareOriginal") && json.opt("declareOriginal") !is Boolean) {
            return PluginParseResult.Error("declareOriginal 必须是布尔值")
        }

        var contentTypes = listOf("video")
        if (json.has("contentTypes")) {
            val array = json.opt("contentTypes") as? JSONArray
                ?: return PluginParseResult.Error("contentTypes 只能包含 video 和/或 image_text")
            val list = ArrayList<String>()
            for (index in 0 until array.length()) {
                val item = array.opt(index)
                if (item != "video" && item != "image_text") {
                    return PluginParseResult.Error("contentTypes 只能包含 video 和/或 image_text")
                }
                list.add(item as String)
            }
            contentTypes = list
        }

        val login = if (json.has("login")) {
            when (val parsed = parseLogin(json.opt("login"))) {
                is Parsed.Error -> return PluginParseResult.Error(parsed.message)
                is Parsed.Ok -> parsed.value
            }
        } else {
            PluginLoginConfig()
        }

        val publishJson: JSONObject = when {
            json.has("publish") -> json.opt("publish") as? JSONObject
                ?: return PluginParseResult.Error("缺少 publish 配置对象")
            isBuiltin -> JSONObject()
            else -> return PluginParseResult.Error("缺少 publish 配置对象")
        }
        val stepsArray: JSONArray? = when {
            publishJson.has("steps") -> publishJson.opt("steps") as? JSONArray
                ?: return PluginParseResult.Error(
                    if (isBuiltin) "publish.steps 必须是数组" else "publish.steps 必须是非空数组",
                )
            isBuiltin -> JSONArray()
            else -> null
        }
        if (stepsArray == null || (stepsArray.length() == 0 && !isBuiltin)) {
            return PluginParseResult.Error("publish.steps 必须是非空数组")
        }
        val steps = ArrayList<PluginStep>()
        for (index in 0 until stepsArray.length()) {
            val stepJson = stepsArray.opt(index) as? JSONObject
                ?: return PluginParseResult.Error("steps[$index] 必须是对象")
            checkStepFields(stepJson, index)?.let { return PluginParseResult.Error(it) }
            steps.add(buildStep(stepJson))
        }

        val verify = if (publishJson.has("verify")) {
            when (val parsed = parseVerify(publishJson.opt("verify"))) {
                is Parsed.Error -> return PluginParseResult.Error(parsed.message)
                is Parsed.Ok -> parsed.value
            }
        } else {
            PluginVerifyConfig()
        }

        val timeouts = if (publishJson.has("timeouts")) {
            when (val parsed = parseTimeouts(publishJson.opt("timeouts"))) {
                is Parsed.Error -> return PluginParseResult.Error(parsed.message)
                is Parsed.Ok -> parsed.value
            }
        } else {
            PluginTimeouts()
        }

        return PluginParseResult.Ok(
            PlatformPluginConfig(
                id = rawId,
                name = rawName.trim(),
                color = rawColor,
                homeUrl = homeUrl,
                publishUrl = publishUrl,
                version = optString(json, "version"),
                author = optString(json, "author"),
                contentTypes = contentTypes,
                declareOriginal = json.opt("declareOriginal") == true,
                login = login,
                publish = PluginPublishRecipe(steps = steps, verify = verify, timeouts = timeouts),
            ),
        )
    }

    /** 登录配置是否写了任一字段（内置平台覆盖仅在写了 login 字段时才接管登录判定） */
    fun hasCustomLogin(login: PluginLoginConfig): Boolean =
        login.hosts.isNotEmpty() ||
            !login.loggedOutPathPattern.isNullOrEmpty() ||
            login.loginSelectors.isNotEmpty() ||
            login.loggedInSelectors.isNotEmpty() ||
            login.loginTextPatterns.isNotEmpty() ||
            login.nameSelectors.isNotEmpty()

    /** 把模板中的 {{title}}、{{description}}、{{topics}} 替换为草稿内容 */
    fun renderTemplate(template: String, draft: Draft): String {
        val topics = draft.topics
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .map { if (it.startsWith("#")) it else "#$it" }
            .joinToString(" ")
        return TEMPLATE_PATTERN.replace(template) { match ->
            when (match.groupValues[1]) {
                "title" -> draft.title
                "description" -> draft.description
                else -> topics
            }
        }
    }

    // ---------------- 解析辅助 ----------------

    private sealed interface Parsed<out T> {
        data class Ok<T>(val value: T) : Parsed<T>
        data class Error(val message: String) : Parsed<Nothing>
    }

    private fun optString(json: JSONObject, key: String): String? =
        if (json.has(key)) json.opt(key) as? String else null

    private fun optionalStringError(json: JSONObject, key: String, path: String): String? =
        if (!json.has(key) || json.opt(key) is String) null else "$path 必须是字符串"

    private fun isPositiveNumber(value: Any?): Boolean =
        value is Number && value.toDouble().isFinite() && value.toDouble() > 0.0

    private fun isNonNegativeNumber(value: Any?): Boolean =
        value is Number && value.toDouble().isFinite() && value.toDouble() >= 0.0

    private fun positiveMs(value: Any?): Long =
        Math.round((value as Number).toDouble()).coerceAtLeast(1L)

    private fun nonNegativeMs(value: Any?): Long =
        Math.round((value as Number).toDouble()).coerceAtLeast(0L)

    private fun httpUrlError(value: String, field: String): String? {
        if (!HTTP_PREFIX.containsMatchIn(value)) {
            return "$field 必须是以 http:// 或 https:// 开头的地址"
        }
        return try {
            val uri = URI(value)
            val scheme = uri.scheme?.lowercase()
            if ((scheme != "http" && scheme != "https") || uri.host.isNullOrBlank()) {
                "$field 不是合法的 URL"
            } else null
        } catch (_: Exception) {
            "$field 不是合法的 URL"
        }
    }

    private fun jsString(value: Any?): String = when {
        value == null -> "null"
        value == JSONObject.NULL -> "null"
        value is String -> value
        else -> value.toString()
    }

    private fun checkStepFields(step: JSONObject, index: Int): String? {
        val at = "steps[$index]"
        val action = if (!step.has("action")) "undefined" else jsString(step.opt("action"))

        fun unknown(allowed: List<String>): String? {
            val extra = ArrayList<String>()
            val keys = step.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                if (key != "action" && key !in allowed) extra.add(key)
            }
            return if (extra.isNotEmpty()) "$at 含有未知字段：${extra.joinToString("、")}" else null
        }

        return when (action) {
            "waitFor" -> {
                unknown(listOf("selector", "text", "exact", "timeout", "optional"))?.let { return it }
                if (!step.has("selector") && !step.has("text")) return "$at(waitFor) 需要 selector 或 text"
                if (step.has("exact") && step.opt("exact") !is Boolean) return "$at.exact 必须是布尔值"
                if (step.has("optional") && step.opt("optional") !is Boolean) return "$at.optional 必须是布尔值"
                if (step.has("timeout") && !isPositiveNumber(step.opt("timeout"))) return "$at.timeout 必须是正数"
                null
            }
            "wait" -> {
                if (!isNonNegativeNumber(step.opt("ms"))) return "$at(wait) 需要非负数字 ms"
                unknown(listOf("ms"))
            }
            "waitUrl" -> {
                val pattern = step.opt("pattern")
                if (pattern !is String || pattern.isEmpty()) return "$at(waitUrl) 需要正则字符串 pattern"
                unknown(listOf("pattern", "timeout"))?.let { return it }
                if (step.has("timeout") && !isPositiveNumber(step.opt("timeout"))) return "$at.timeout 必须是正数"
                null
            }
            "goto" -> {
                val url = step.opt("url")
                if (url !is String || url.isEmpty()) return "$at(goto) 需要 url"
                httpUrlError(url, "$at.url")?.let { return it }
                unknown(listOf("url"))
            }
            "upload" -> {
                val file = step.opt("file")
                if (file != "video" && file != "images" && file != "cover") {
                    return "$at(upload) 的 file 只能是 video / images / cover"
                }
                unknown(listOf("file", "selector", "nearText", "accept", "timeout", "optional"))?.let { return it }
                if (step.has("accept")) {
                    val accept = step.opt("accept")
                    if (accept != "video" && accept != "image") return "$at.accept 只能是 video 或 image"
                }
                if (step.has("selector") && step.opt("selector") !is String) return "$at.selector 必须是字符串"
                if (step.has("nearText") && step.opt("nearText") !is String) return "$at.nearText 必须是字符串"
                if (step.has("optional") && step.opt("optional") !is Boolean) return "$at.optional 必须是布尔值"
                if (step.has("timeout") && !isPositiveNumber(step.opt("timeout"))) return "$at.timeout 必须是正数"
                null
            }
            "fill" -> {
                if (step.opt("text") !is String) return "$at(fill) 需要字符串 text"
                unknown(
                    listOf(
                        "selector", "placeholder", "label", "target", "text", "verify", "timeout", "optional",
                    ),
                )?.let { return it }
                if (step.has("target")) {
                    val target = jsString(step.opt("target"))
                    if (target != "input" && target != "textarea" && target != "contenteditable") {
                        return "$at.target 只能是 input / textarea / contenteditable"
                    }
                }
                if (!step.has("selector") && !step.has("placeholder") && !step.has("label")) {
                    return "$at(fill) 需要 selector、placeholder 或 label 之一"
                }
                if (step.has("selector") && step.opt("selector") !is String) return "$at.selector 必须是字符串"
                if (step.has("placeholder") && step.opt("placeholder") !is String) return "$at.placeholder 必须是字符串"
                if (step.has("label") && step.opt("label") !is String) return "$at.label 必须是字符串"
                if (step.has("verify") && step.opt("verify") !is Boolean) return "$at.verify 必须是布尔值"
                if (step.has("optional") && step.opt("optional") !is Boolean) return "$at.optional 必须是布尔值"
                if (step.has("timeout") && !isPositiveNumber(step.opt("timeout"))) return "$at.timeout 必须是正数"
                null
            }
            "click" -> {
                if (!step.has("selector") && !step.has("text")) return "$at(click) 需要 selector 或 text"
                unknown(listOf("selector", "text", "exact", "within", "timeout", "optional", "waitAfter"))?.let { return it }
                if (step.has("selector") && step.opt("selector") !is String) return "$at.selector 必须是字符串"
                if (step.has("text") && step.opt("text") !is String) return "$at.text 必须是字符串"
                if (step.has("within") && step.opt("within") !is String) return "$at.within 必须是字符串"
                if (step.has("exact") && step.opt("exact") !is Boolean) return "$at.exact 必须是布尔值"
                if (step.has("optional") && step.opt("optional") !is Boolean) return "$at.optional 必须是布尔值"
                if (step.has("timeout") && !isPositiveNumber(step.opt("timeout"))) return "$at.timeout 必须是正数"
                if (step.has("waitAfter") && !isPositiveNumber(step.opt("waitAfter"))) return "$at.waitAfter 必须是正数"
                null
            }
            "check" -> {
                if (!step.has("selector") && !step.has("text")) return "$at(check) 需要 selector 或 text"
                unknown(listOf("selector", "text", "timeout", "optional"))?.let { return it }
                if (step.has("selector") && step.opt("selector") !is String) return "$at.selector 必须是字符串"
                if (step.has("text") && step.opt("text") !is String) return "$at.text 必须是字符串"
                if (step.has("optional") && step.opt("optional") !is Boolean) return "$at.optional 必须是布尔值"
                if (step.has("timeout") && !isPositiveNumber(step.opt("timeout"))) return "$at.timeout 必须是正数"
                null
            }
            "assertText" -> {
                val text = step.opt("text")
                if (text !is String || text.isEmpty()) return "$at(assertText) 需要 text"
                unknown(listOf("text", "timeout"))?.let { return it }
                if (step.has("timeout") && !isPositiveNumber(step.opt("timeout"))) return "$at.timeout 必须是正数"
                null
            }
            "evaluate" -> {
                val script = step.opt("script")
                if (script !is String || script.isEmpty()) return "$at(evaluate) 需要 script"
                unknown(listOf("script", "optional"))?.let { return it }
                if (step.has("optional") && step.opt("optional") !is Boolean) return "$at.optional 必须是布尔值"
                null
            }
            else -> "$at 使用了不支持的 action：$action"
        }
    }

    private fun buildStep(step: JSONObject): PluginStep {
        val action = step.opt("action") as String
        val timeout = if (step.has("timeout")) positiveMs(step.opt("timeout")) else null
        val optional = step.opt("optional") == true
        return when (action) {
            "waitFor" -> PluginStep.WaitFor(
                selector = optString(step, "selector"),
                text = optString(step, "text"),
                exact = step.opt("exact") == true,
                timeoutMs = timeout,
                optional = optional,
            )
            "wait" -> PluginStep.Wait(nonNegativeMs(step.opt("ms")))
            "waitUrl" -> PluginStep.WaitUrl(
                pattern = step.opt("pattern") as String,
                timeoutMs = timeout,
            )
            "goto" -> PluginStep.Goto(step.opt("url") as String)
            "upload" -> PluginStep.Upload(
                file = step.opt("file") as String,
                selector = optString(step, "selector"),
                nearText = optString(step, "nearText"),
                accept = optString(step, "accept"),
                timeoutMs = timeout,
                optional = optional,
            )
            "fill" -> PluginStep.Fill(
                selector = optString(step, "selector"),
                placeholder = optString(step, "placeholder"),
                label = optString(step, "label"),
                target = optString(step, "target"),
                text = step.opt("text") as String,
                verify = step.opt("verify") != false,
                timeoutMs = timeout,
                optional = optional,
            )
            "click" -> PluginStep.Click(
                selector = optString(step, "selector"),
                text = optString(step, "text"),
                exact = step.opt("exact") == true,
                within = optString(step, "within"),
                waitAfterMs = if (step.has("waitAfter")) positiveMs(step.opt("waitAfter")) else null,
                timeoutMs = timeout,
                optional = optional,
            )
            "check" -> PluginStep.Check(
                selector = optString(step, "selector"),
                text = optString(step, "text"),
                timeoutMs = timeout,
                optional = optional,
            )
            "assertText" -> PluginStep.AssertText(
                text = step.opt("text") as String,
                timeoutMs = timeout,
            )
            "evaluate" -> PluginStep.Evaluate(
                script = step.opt("script") as String,
                optional = optional,
            )
            else -> PluginStep.Wait(0L)
        }
    }

    private fun parseLogin(value: Any?): Parsed<PluginLoginConfig> {
        val json = value as? JSONObject ?: return Parsed.Error("login 必须是对象")
        fun stringArrayField(field: String): Parsed<List<String>> {
            val array = json.opt(field) as? JSONArray
                ?: return Parsed.Error("login.$field 必须是字符串数组")
            val out = ArrayList<String>()
            for (index in 0 until array.length()) {
                val item = array.opt(index)
                if (item !is String) return Parsed.Error("login.$field 必须是字符串数组")
                out.add(item)
            }
            return Parsed.Ok(out)
        }
        fun readArray(field: String): Parsed<List<String>> =
            if (json.has(field)) stringArrayField(field) else Parsed.Ok(emptyList())

        val hosts = when (val r = readArray("hosts")) { is Parsed.Error -> return r; is Parsed.Ok -> r.value }
        val loginSelectors = when (val r = readArray("loginSelectors")) { is Parsed.Error -> return r; is Parsed.Ok -> r.value }
        val loggedInSelectors = when (val r = readArray("loggedInSelectors")) { is Parsed.Error -> return r; is Parsed.Ok -> r.value }
        val loginTextPatterns = when (val r = readArray("loginTextPatterns")) { is Parsed.Error -> return r; is Parsed.Ok -> r.value }
        val nameSelectors = when (val r = readArray("nameSelectors")) { is Parsed.Error -> return r; is Parsed.Ok -> r.value }

        var pathPattern: String? = null
        if (json.has("loggedOutPathPattern")) {
            val pattern = json.opt("loggedOutPathPattern")
            if (pattern !is String) return Parsed.Error("login.loggedOutPathPattern 必须是字符串")
            try {
                Regex(pattern)
            } catch (_: Exception) {
                return Parsed.Error("login.loggedOutPathPattern 不是合法的正则表达式")
            }
            pathPattern = pattern
        }
        return Parsed.Ok(
            PluginLoginConfig(
                hosts = hosts,
                loggedOutPathPattern = pathPattern,
                loginSelectors = loginSelectors,
                loggedInSelectors = loggedInSelectors,
                loginTextPatterns = loginTextPatterns,
                nameSelectors = nameSelectors,
            ),
        )
    }

    private fun parseVerify(value: Any?): Parsed<PluginVerifyConfig> {
        val json = value as? JSONObject ?: return Parsed.Error("publish.verify 必须是对象")
        var url: String? = null
        if (json.has("url")) {
            val raw = json.opt("url")
            if (raw !is String || raw.isEmpty()) return Parsed.Error("publish.verify.url 必须是字符串")
            httpUrlError(raw, "publish.verify.url")?.let { return Parsed.Error(it) }
            url = raw
        }
        for (field in listOf("inputSelector", "inputPlaceholder", "buttonSelector", "buttonText")) {
            if (json.has(field) && json.opt(field) !is String) {
                return Parsed.Error("publish.verify.$field 必须是字符串")
            }
        }
        if (json.has("timeout") && !isPositiveNumber(json.opt("timeout"))) {
            return Parsed.Error("publish.verify.timeout 必须是正数")
        }
        if (json.has("interval") && !isPositiveNumber(json.opt("interval"))) {
            return Parsed.Error("publish.verify.interval 必须是正数")
        }
        var titleTrimLength: Int? = null
        if (json.has("titleTrimLength")) {
            val raw = json.opt("titleTrimLength")
            val valid = raw is Number && raw.toDouble().isFinite() &&
                raw.toDouble() > 0.0 && raw.toDouble() == Math.floor(raw.toDouble()) &&
                raw.toDouble() <= Int.MAX_VALUE.toDouble()
            if (!valid) return Parsed.Error("publish.verify.titleTrimLength 必须是正整数")
            titleTrimLength = raw.toInt()
        }
        return Parsed.Ok(
            PluginVerifyConfig(
                url = url,
                inputSelector = optString(json, "inputSelector"),
                inputPlaceholder = optString(json, "inputPlaceholder"),
                buttonSelector = optString(json, "buttonSelector"),
                buttonText = optString(json, "buttonText"),
                timeoutMs = if (json.has("timeout")) positiveMs(json.opt("timeout")) else null,
                intervalMs = if (json.has("interval")) positiveMs(json.opt("interval")) else null,
                titleTrimLength = titleTrimLength,
            ),
        )
    }

    private fun parseTimeouts(value: Any?): Parsed<PluginTimeouts> {
        val json = value as? JSONObject ?: return Parsed.Error("publish.timeouts 必须是对象")
        for (field in listOf("pageLoad", "default", "upload", "verify")) {
            if (json.has(field) && !isPositiveNumber(json.opt(field))) {
                return Parsed.Error("publish.timeouts.$field 必须是正数")
            }
        }
        return Parsed.Ok(
            PluginTimeouts(
                pageLoadMs = if (json.has("pageLoad")) positiveMs(json.opt("pageLoad")) else null,
                defaultMs = if (json.has("default")) positiveMs(json.opt("default")) else null,
                uploadMs = if (json.has("upload")) positiveMs(json.opt("upload")) else null,
                verifyMs = if (json.has("verify")) positiveMs(json.opt("verify")) else null,
            ),
        )
    }
}

sealed interface PluginParseResult {
    data class Ok(val config: PlatformPluginConfig) : PluginParseResult
    data class Error(val error: String) : PluginParseResult
}

data class PluginLoginConfig(
    val hosts: List<String> = emptyList(),
    val loggedOutPathPattern: String? = null,
    val loginSelectors: List<String> = emptyList(),
    val loggedInSelectors: List<String> = emptyList(),
    val loginTextPatterns: List<String> = emptyList(),
    val nameSelectors: List<String> = emptyList(),
)

sealed interface PluginStep {
    val action: String
    val timeoutMs: Long?
    val optional: Boolean

    data class WaitFor(
        val selector: String?,
        val text: String?,
        val exact: Boolean,
        override val timeoutMs: Long?,
        override val optional: Boolean,
    ) : PluginStep {
        override val action: String get() = "waitFor"
    }

    data class Wait(val ms: Long) : PluginStep {
        override val action: String get() = "wait"
        override val timeoutMs: Long? get() = null
        override val optional: Boolean get() = false
    }

    data class WaitUrl(val pattern: String, override val timeoutMs: Long?) : PluginStep {
        override val action: String get() = "waitUrl"
        override val optional: Boolean get() = false
    }

    data class Goto(val url: String) : PluginStep {
        override val action: String get() = "goto"
        override val timeoutMs: Long? get() = null
        override val optional: Boolean get() = false
    }

    data class Upload(
        val file: String,
        val selector: String?,
        val nearText: String?,
        val accept: String?,
        override val timeoutMs: Long?,
        override val optional: Boolean,
    ) : PluginStep {
        override val action: String get() = "upload"
    }

    data class Fill(
        val selector: String?,
        val placeholder: String?,
        val label: String?,
        val target: String?,
        val text: String,
        val verify: Boolean,
        override val timeoutMs: Long?,
        override val optional: Boolean,
    ) : PluginStep {
        override val action: String get() = "fill"
    }

    data class Click(
        val selector: String?,
        val text: String?,
        val exact: Boolean,
        val within: String?,
        val waitAfterMs: Long?,
        override val timeoutMs: Long?,
        override val optional: Boolean,
    ) : PluginStep {
        override val action: String get() = "click"
    }

    data class Check(
        val selector: String?,
        val text: String?,
        override val timeoutMs: Long?,
        override val optional: Boolean,
    ) : PluginStep {
        override val action: String get() = "check"
    }

    data class AssertText(val text: String, override val timeoutMs: Long?) : PluginStep {
        override val action: String get() = "assertText"
        override val optional: Boolean get() = false
    }

    data class Evaluate(val script: String, override val optional: Boolean) : PluginStep {
        override val action: String get() = "evaluate"
        override val timeoutMs: Long? get() = null
    }
}

data class PluginVerifyConfig(
    val url: String? = null,
    val inputSelector: String? = null,
    val inputPlaceholder: String? = null,
    val buttonSelector: String? = null,
    val buttonText: String? = null,
    val timeoutMs: Long? = null,
    val intervalMs: Long? = null,
    val titleTrimLength: Int? = null,
)

data class PluginTimeouts(
    val pageLoadMs: Long? = null,
    val defaultMs: Long? = null,
    val uploadMs: Long? = null,
    val verifyMs: Long? = null,
)

data class PluginPublishRecipe(
    val steps: List<PluginStep>,
    val verify: PluginVerifyConfig = PluginVerifyConfig(),
    val timeouts: PluginTimeouts = PluginTimeouts(),
)

data class PlatformPluginConfig(
    val id: String,
    val name: String,
    val color: String,
    val homeUrl: String,
    val publishUrl: String,
    val version: String? = null,
    val author: String? = null,
    val contentTypes: List<String> = listOf("video"),
    val declareOriginal: Boolean = false,
    val login: PluginLoginConfig = PluginLoginConfig(),
    val publish: PluginPublishRecipe,
) {
    fun toPlatformDef(): PlatformDef = PlatformDef(
        id = id,
        name = name,
        colorHex = color,
        homeUrl = homeUrl,
        publishUrl = publishUrl,
        verifyUrl = publish.verify.url.orEmpty(),
        verifyUrlPattern = null,
        titleLimit = null,
        verifyTitleTrim = publish.verify.titleTrimLength,
        supportsSchedule = false,
        supportsOriginal = declareOriginal,
        supportsCover = false,
        custom = true,
    )
}
