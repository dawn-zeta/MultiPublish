package com.multipublish.mobile.platform

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File

/** 从应用私有目录 files/plugins 下的 JSON 文件加载配置插件，并对齐桌面端 plugin-registry 的行为 */
object PluginRegistry {
    data class LoadedPlugin(val file: String, val config: PlatformPluginConfig)

    data class LoadError(val file: String, val error: String)

    data class BuiltinEntry(
        val id: String,
        val name: String,
        val colorHex: String,
        val overrideFile: String? = null,
        val version: String? = null,
        val author: String? = null,
    )

    data class UiState(
        val dir: String = "",
        val platforms: List<PlatformDef> = emptyList(),
        val plugins: List<LoadedPlugin> = emptyList(),
        val builtins: List<BuiltinEntry> = emptyList(),
        val errors: List<LoadError> = emptyList(),
        val loaded: Boolean = false,
    )

    data class ImportResult(val ok: Boolean, val message: String)

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    private val lock = Any()
    private var appContext: Context? = null
    private var initialized = false

    fun init(context: Context) {
        if (initialized) return
        synchronized(lock) {
            if (initialized) return
            appContext = context.applicationContext
            reloadLocked()
            initialized = true
        }
    }

    fun pluginDir(context: Context = requireContext()): File =
        File(context.filesDir, "plugins").apply { mkdirs() }

    fun reload(): UiState = synchronized(lock) { reloadLocked() }

    private fun reloadLocked(): UiState {
        val context = appContext ?: return _state.value
        val dir = pluginDir(context)
        val errors = ArrayList<LoadError>()
        val loaded = ArrayList<LoadedPlugin>()
        val files = dir.listFiles()
            ?.filter { it.isFile && it.name.lowercase().endsWith(".json") }
            ?.sortedBy { it.name }
            .orEmpty()
        for (file in files) {
            val text = try {
                file.readText(Charsets.UTF_8)
            } catch (e: Exception) {
                errors.add(LoadError(file.name, "读取文件失败：${e.message ?: e.javaClass.simpleName}"))
                continue
            }
            val value = try {
                JSONTokener(stripBom(text)).nextValue()
            } catch (e: Exception) {
                errors.add(LoadError(file.name, "JSON 解析失败：${e.message ?: e.javaClass.simpleName}"))
                continue
            }
            when (val parsed = PluginConfig.parse(value, Platforms.builtinIds)) {
                is PluginParseResult.Error -> errors.add(LoadError(file.name, parsed.error))
                is PluginParseResult.Ok -> {
                    if (loaded.any { it.config.id == parsed.config.id }) {
                        errors.add(LoadError(file.name, "插件 id「${parsed.config.id}」与已加载的其他插件重复，已跳过"))
                    } else {
                        loaded.add(LoadedPlugin(file.name, parsed.config))
                    }
                }
            }
        }
        Platforms.setConfigPlugins(loaded.map { it.config })
        val customPlugins = loaded.filter { it.config.id !in Platforms.builtinIds }
        val builtins = Platforms.builtinIdsOrdered.map { id ->
            val def = Platforms.get(id)
            val overrideEntry = loaded.firstOrNull { it.config.id == id }
            BuiltinEntry(
                id = id,
                name = def?.name ?: id,
                colorHex = def?.colorHex ?: "#64748B",
                overrideFile = overrideEntry?.file,
                version = overrideEntry?.config?.version,
                author = overrideEntry?.config?.author,
            )
        }
        val snapshot = UiState(
            dir = dir.absolutePath,
            platforms = Platforms.all,
            plugins = customPlugins,
            builtins = builtins,
            errors = errors,
            loaded = true,
        )
        _state.value = snapshot
        return snapshot
    }

    fun importFromUri(uri: Uri): ImportResult {
        val context = requireContext()
        val text = try {
            context.contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
        } catch (_: Exception) {
            null
        } ?: return ImportResult(false, "读取文件失败，请确认文件可访问")
        val name = runCatching { queryDisplayName(context, uri) }.getOrNull()
            ?: uri.lastPathSegment?.substringAfterLast('/')
            ?: "plugin.json"
        return importText(text, name)
    }

    fun importText(text: String, fileNameHint: String? = "plugin.json"): ImportResult = synchronized(lock) {
        val context = appContext ?: return ImportResult(false, "插件系统尚未初始化")
        val cleaned = stripBom(text).trim()
        if (cleaned.isEmpty()) return ImportResult(false, "导入失败：JSON 内容为空")
        val value = try {
            JSONTokener(cleaned).nextValue()
        } catch (e: Exception) {
            return ImportResult(false, "导入失败：JSON 解析失败：${e.message ?: e.javaClass.simpleName}")
        }
        val config = when (val parsed = PluginConfig.parse(value, Platforms.builtinIds)) {
            is PluginParseResult.Error -> return ImportResult(false, "导入失败：${parsed.error}")
            is PluginParseResult.Ok -> parsed.config
        }
        val dir = pluginDir(context)
        val existing = _state.value.plugins.firstOrNull { it.config.id == config.id }?.file
            ?: _state.value.builtins.firstOrNull { it.id == config.id }?.overrideFile
        val target: File = if (existing != null) {
            File(dir, existing)
        } else {
            var candidate = File(dir, sanitizeFileName(fileNameHint))
            var index = 2
            while (candidate.exists()) {
                candidate = File(dir, uniqueName(candidate.name, index))
                index++
            }
            candidate
        }
        try {
            val temp = File(dir, target.name + ".tmp")
            temp.writeText(cleaned, Charsets.UTF_8)
            if (!temp.renameTo(target)) {
                target.writeText(cleaned, Charsets.UTF_8)
                temp.delete()
            }
        } catch (e: Exception) {
            return ImportResult(false, "写入插件文件失败：${e.message ?: e.javaClass.simpleName}")
        }
        val snapshot = reloadLocked()
        if (config.id in Platforms.builtinIds) {
            val builtin = snapshot.builtins.firstOrNull { it.id == config.id && it.overrideFile == target.name }
            if (builtin != null) return ImportResult(true, "已保存内置平台「${builtin.name}」的覆盖配置")
        } else {
            val entry = snapshot.plugins.firstOrNull { it.file == target.name }
            if (entry != null) return ImportResult(true, "已导入插件「${entry.config.name}」")
        }
        val error = snapshot.errors.firstOrNull { it.file == target.name }?.error ?: "未知错误"
        ImportResult(false, "导入失败：$error")
    }

    fun readPluginText(fileName: String): String? = synchronized(lock) {
        val context = appContext ?: return null
        val file = File(pluginDir(context), fileName)
        val inside = try {
            file.canonicalFile.parentFile == pluginDir(context).canonicalFile
        } catch (_: Exception) {
            false
        }
        if (!inside || !file.isFile) return null
        try {
            file.readText(Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    fun updatePlugin(fileName: String, text: String): ImportResult = synchronized(lock) {
        val context = appContext ?: return ImportResult(false, "插件系统尚未初始化")
        val dir = pluginDir(context)
        val file = File(dir, fileName)
        val inside = try {
            file.canonicalFile.parentFile == dir.canonicalFile
        } catch (_: Exception) {
            false
        }
        if (!inside || !file.isFile) return ImportResult(false, "修改失败：插件文件不存在：$fileName")
        val cleaned = stripBom(text).trim()
        if (cleaned.isEmpty()) return ImportResult(false, "修改失败：JSON 内容为空")
        val value = try {
            JSONTokener(cleaned).nextValue()
        } catch (e: Exception) {
            return ImportResult(false, "修改失败：JSON 解析失败：${e.message ?: e.javaClass.simpleName}")
        }
        val config = when (val parsed = PluginConfig.parse(value, Platforms.builtinIds)) {
            is PluginParseResult.Error -> return ImportResult(false, "修改失败：${parsed.error}")
            is PluginParseResult.Ok -> parsed.config
        }
        val conflictFile = _state.value.plugins.firstOrNull { it.config.id == config.id && it.file != fileName }?.file
            ?: _state.value.builtins.firstOrNull {
                it.id == config.id && it.overrideFile != null && it.overrideFile != fileName
            }?.overrideFile
        if (conflictFile != null) {
            return ImportResult(false, "修改失败：插件 id「${config.id}」已被插件 $conflictFile 使用")
        }
        try {
            val temp = File(dir, file.name + ".tmp")
            temp.writeText(cleaned, Charsets.UTF_8)
            if (!temp.renameTo(file)) {
                file.writeText(cleaned, Charsets.UTF_8)
                temp.delete()
            }
        } catch (e: Exception) {
            return ImportResult(false, "写入插件文件失败：${e.message ?: e.javaClass.simpleName}")
        }
        val snapshot = reloadLocked()
        val entry = snapshot.plugins.firstOrNull { it.file == file.name }
        if (entry != null) {
            return ImportResult(true, "已保存插件「${entry.config.name}」")
        }
        if (config.id in Platforms.builtinIds) {
            val builtin = snapshot.builtins.firstOrNull { it.id == config.id && it.overrideFile == file.name }
            if (builtin != null) {
                return ImportResult(true, "已保存内置平台「${builtin.name}」的覆盖配置")
            }
        }
        val error = snapshot.errors.firstOrNull { it.file == file.name }?.error ?: "未知错误"
        ImportResult(false, "修改失败：$error")
    }

    /** 读取内置平台当前配置文本：已有覆盖文件读原文，否则返回默认配置 JSON */
    fun readBuiltinText(id: String): String? = synchronized(lock) {
        val context = appContext ?: return null
        if (id !in Platforms.builtinIds) return null
        val overrideFile = _state.value.builtins.firstOrNull { it.id == id }?.overrideFile
        if (overrideFile != null) {
            readPluginText(overrideFile)?.let { return it }
        }
        defaultBuiltinJson(id)
    }

    /** 保存内置平台覆盖配置；id 必须与内置平台保持一致 */
    fun saveBuiltinText(id: String, text: String): ImportResult = synchronized(lock) {
        val context = appContext ?: return ImportResult(false, "插件系统尚未初始化")
        if (id !in Platforms.builtinIds) return ImportResult(false, "保存失败：未知的内置平台：$id")
        val cleaned = stripBom(text).trim()
        if (cleaned.isEmpty()) return ImportResult(false, "保存失败：JSON 内容为空")
        val value = try {
            JSONTokener(cleaned).nextValue()
        } catch (e: Exception) {
            return ImportResult(false, "保存失败：JSON 解析失败：${e.message ?: e.javaClass.simpleName}")
        }
        if (value is JSONObject && value.opt("id") != id) {
            return ImportResult(false, "保存失败：内置平台的 id 必须保持为「$id」")
        }
        val config = when (val parsed = PluginConfig.parse(value, Platforms.builtinIds)) {
            is PluginParseResult.Error -> return ImportResult(false, "保存失败：${parsed.error}")
            is PluginParseResult.Ok -> parsed.config
        }
        if (config.id != id) {
            return ImportResult(false, "保存失败：内置平台的 id 必须保持为「$id」")
        }
        val dir = pluginDir(context)
        val existingFile = _state.value.builtins.firstOrNull { it.id == id }?.overrideFile
        val target: File = if (existingFile != null) {
            File(dir, existingFile)
        } else {
            var candidate = File(dir, "$id.json")
            var index = 2
            while (candidate.exists()) {
                candidate = File(dir, uniqueName("$id.json", index))
                index++
            }
            candidate
        }
        try {
            val temp = File(dir, target.name + ".tmp")
            temp.writeText(cleaned, Charsets.UTF_8)
            if (!temp.renameTo(target)) {
                target.writeText(cleaned, Charsets.UTF_8)
                temp.delete()
            }
        } catch (e: Exception) {
            return ImportResult(false, "写入插件文件失败：${e.message ?: e.javaClass.simpleName}")
        }
        val snapshot = reloadLocked()
        val entry = snapshot.builtins.firstOrNull { it.id == id && it.overrideFile == target.name }
        if (entry != null) {
            return ImportResult(true, "已保存内置平台「${entry.name}」的覆盖配置：${target.name}")
        }
        val error = snapshot.errors.firstOrNull { it.file == target.name }?.error ?: "未知错误"
        ImportResult(false, "保存失败：$error")
    }

    /** 删除内置平台的覆盖配置文件，恢复内置默认配置 */
    fun resetBuiltin(id: String): ImportResult = synchronized(lock) {
        val context = appContext ?: return ImportResult(false, "插件系统尚未初始化")
        if (id !in Platforms.builtinIds) return ImportResult(false, "恢复失败：未知的内置平台：$id")
        val defaultName = Platforms.rawPlugin(id)?.def?.name ?: id
        val file = _state.value.builtins.firstOrNull { it.id == id }?.overrideFile
            ?: return ImportResult(true, "内置平台「$defaultName」当前未使用覆盖配置")
        val dir = pluginDir(context)
        val target = File(dir, file)
        val inside = try {
            target.canonicalFile.parentFile == dir.canonicalFile
        } catch (_: Exception) {
            false
        }
        if (!inside || !target.isFile) return ImportResult(false, "恢复失败：插件文件不存在：$file")
        if (!target.delete()) return ImportResult(false, "删除覆盖插件文件失败：$file")
        reloadLocked()
        ImportResult(true, "已恢复内置平台「$defaultName」默认配置")
    }

    private fun defaultBuiltinJson(id: String): String? {
        val raw = Platforms.rawPlugin(id) ?: return null
        val def = raw.def
        val root = JSONObject()
        root.put("id", def.id)
        root.put("name", def.name)
        root.put("color", def.colorHex)
        root.put("homeUrl", def.homeUrl)
        root.put("publishUrl", def.publishUrl)
        root.put("contentTypes", JSONArray(listOf("video")))
        if (def.supportsOriginal) root.put("declareOriginal", true)
        val publish = JSONObject()
        publish.put("steps", JSONArray())
        val verify = JSONObject()
        val verifyUrl = raw.verifyUrlFor(def.homeUrl)
        if (verifyUrl.isNotBlank()) verify.put("url", verifyUrl)
        def.verifyTitleTrim?.let { verify.put("titleTrimLength", it) }
        if (verify.length() > 0) publish.put("verify", verify)
        root.put("publish", publish)
        return root.toString(2).replace("\\/", "/") + "\n"
    }

    fun removePlugin(fileName: String): ImportResult = synchronized(lock) {
        val context = appContext ?: return ImportResult(false, "插件系统尚未初始化")
        val dir = pluginDir(context)
        val file = File(dir, fileName)
        val inside = try {
            file.canonicalFile.parentFile == dir.canonicalFile
        } catch (_: Exception) {
            false
        }
        if (!inside || !file.isFile) return ImportResult(false, "插件文件不存在：$fileName")
        if (!file.delete()) return ImportResult(false, "删除插件文件失败：$fileName")
        reloadLocked()
        ImportResult(true, "已移除插件文件：$fileName")
    }

    private fun requireContext(): Context =
        appContext ?: error("插件系统尚未初始化")

    private fun stripBom(text: String): String = text.removePrefix("\uFEFF")

    private fun sanitizeFileName(hint: String?): String {
        val raw = hint?.substringAfterLast('/')?.substringAfterLast('\\')?.trim().orEmpty().ifEmpty { "plugin" }
        val base = if (raw.lowercase().endsWith(".json")) raw.dropLast(5) else raw
        var safe = base.replace(Regex("[^\\p{L}\\p{N}._-]+"), "_").trim('_', '.', ' ')
        if (safe.isEmpty()) safe = "plugin"
        if (safe.length > 60) safe = safe.take(60)
        return "$safe.json"
    }

    private fun uniqueName(name: String, index: Int): String =
        name.removeSuffix(".json") + "-" + index + ".json"

    private fun queryDisplayName(context: Context, uri: Uri): String? =
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (index >= 0) cursor.getString(index) else null
            } else {
                null
            }
        }?.takeIf { it.isNotBlank() }

    val SAMPLE_JSON: String = """
{
  "id": "example-video",
  "name": "示例视频站",
  "color": "#3366ff",
  "homeUrl": "https://creator.example.com/",
  "publishUrl": "https://creator.example.com/upload",
  "version": "1.0.0",
  "author": "你的名字",
  "declareOriginal": true,
  "contentTypes": ["video"],
  "login": {
    "hosts": ["creator.example.com"],
    "loginTextPatterns": ["扫码登录", "手机号登录"],
    "nameSelectors": [".user-name"]
  },
  "publish": {
    "steps": [
      { "action": "waitFor", "selector": "input[type=file]", "timeout": 20000 },
      { "action": "upload", "file": "video", "selector": "input[type=file]", "accept": "video", "timeout": 120000 },
      { "action": "fill", "placeholder": "作品标题", "text": "{{title}}", "timeout": 20000 },
      { "action": "fill", "selector": ".desc-editor", "text": "{{description}}\n{{topics}}", "target": "contenteditable" },
      { "action": "click", "text": "声明原创", "optional": true },
      { "action": "click", "text": "立即发布", "exact": true, "waitAfter": 1500 },
      { "action": "waitUrl", "pattern": "/manage", "timeout": 30000 },
      { "action": "assertText", "text": "发布成功", "timeout": 15000 }
    ],
    "verify": {
      "url": "https://creator.example.com/manage",
      "titleTrimLength": 20,
      "timeout": 60000,
      "interval": 3000
    },
    "timeouts": { "default": 15000, "upload": 60000, "verify": 60000 }
  }
}
""".trimIndent()
}
