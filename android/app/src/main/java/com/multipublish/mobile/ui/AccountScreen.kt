package com.multipublish.mobile.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.multipublish.mobile.data.Account
import com.multipublish.mobile.data.AccountStatus
import com.multipublish.mobile.platform.Platforms
import com.multipublish.mobile.platform.PluginRegistry
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun AccountScreen(
    accounts: List<Account>,
    checkingIds: Set<String>,
    onAdd: (String) -> Unit,
    onLogin: (Account) -> Unit,
    onCheck: (Account) -> Unit,
    onCheckAll: () -> Unit,
    onRename: (Account, String) -> Unit,
    onDelete: (Account) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val pluginState by PluginRegistry.state.collectAsStateWithLifecycle()
    val platformDefs = pluginState.platforms.ifEmpty { Platforms.all }
    var renameTarget by remember { mutableStateOf<Account?>(null) }
    var renameText by remember { mutableStateOf("") }
    var deleteTarget by remember { mutableStateOf<Account?>(null) }
    var pasteOpen by remember { mutableStateOf(false) }
    var pasteText by remember { mutableStateOf("") }
    var importMessage by remember { mutableStateOf("") }
    var importMessageOk by remember { mutableStateOf(true) }
    var pluginBusy by remember { mutableStateOf(false) }
    var removePluginFile by remember { mutableStateOf<String?>(null) }
    var exportEntry by remember { mutableStateOf<PluginRegistry.LoadedPlugin?>(null) }
    var exportBuiltinId by remember { mutableStateOf<String?>(null) }
    var editFile by remember { mutableStateOf<String?>(null) }
    var editBuiltinId by remember { mutableStateOf<String?>(null) }
    var editText by remember { mutableStateOf("") }
    var resetBuiltinId by remember { mutableStateOf<String?>(null) }

    fun applyImportResult(result: PluginRegistry.ImportResult) {
        importMessage = result.message
        importMessageOk = result.ok
        context.toast(result.message)
    }

    fun startEdit(file: String) {
        scope.launch {
            val text = withContext(Dispatchers.IO) { PluginRegistry.readPluginText(file) }
            if (text == null) {
                applyImportResult(PluginRegistry.ImportResult(false, "读取插件文件失败：$file"))
                return@launch
            }
            editBuiltinId = null
            editFile = file
            editText = text
            pasteOpen = false
            importMessage = ""
        }
    }

    fun startEditBuiltin(id: String) {
        scope.launch {
            val text = withContext(Dispatchers.IO) { PluginRegistry.readBuiltinText(id) }
            if (text == null) {
                applyImportResult(PluginRegistry.ImportResult(false, "读取内置平台配置失败：$id"))
                return@launch
            }
            editFile = null
            editBuiltinId = id
            editText = text
            pasteOpen = false
            importMessage = ""
        }
    }

    val pluginFilePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            pluginBusy = true
            scope.launch {
                val result = withContext(Dispatchers.IO) { PluginRegistry.importFromUri(uri) }
                pluginBusy = false
                applyImportResult(result)
                if (result.ok) {
                    pasteText = ""
                    pasteOpen = false
                }
            }
        }
    }

    val pluginExporter = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val entry = exportEntry
        val builtinId = exportBuiltinId
        exportEntry = null
        exportBuiltinId = null
        if (uri == null || (entry == null && builtinId == null)) return@rememberLauncherForActivityResult
        pluginBusy = true
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                val text = if (entry != null) {
                    PluginRegistry.readPluginText(entry.file)
                } else {
                    PluginRegistry.readBuiltinText(builtinId!!)
                } ?: return@withContext PluginRegistry.ImportResult(false, "导出失败：读取插件文件失败")
                try {
                    val output = try {
                        context.contentResolver.openOutputStream(uri, "wt")
                    } catch (_: Exception) {
                        null
                    } ?: context.contentResolver.openOutputStream(uri)
                    val stream = output
                        ?: return@withContext PluginRegistry.ImportResult(false, "导出失败：无法写入所选位置")
                    stream.use { it.write(text.toByteArray(Charsets.UTF_8)) }
                    if (entry != null) {
                        PluginRegistry.ImportResult(true, "已导出插件「${entry.config.name}」：${entry.file}")
                    } else {
                        val name = pluginState.builtins.firstOrNull { it.id == builtinId }?.name ?: builtinId
                        PluginRegistry.ImportResult(true, "已导出内置平台「$name」：$builtinId.json")
                    }
                } catch (e: Exception) {
                    PluginRegistry.ImportResult(false, "导出失败：${e.message ?: e.javaClass.simpleName}")
                }
            }
            pluginBusy = false
            applyImportResult(result)
        }
    }

    val platformOrder = platformDefs.map { it.id }.withIndex().associate { it.value to it.index }
    val sorted = accounts.sortedWith(
        compareBy({ platformOrder[it.platformId] ?: 99 }, { it.createdAt }),
    )

    androidx.compose.foundation.lazy.LazyColumn(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "header") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("账号管理", style = MaterialTheme.typography.titleLarge)
                    Text(
                        "每个账号独立会话空间；添加后在登录页自行扫码或验证登录",
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                }
                TextButton(onClick = onCheckAll, enabled = accounts.isNotEmpty()) {
                    Text("检测全部", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        item(key = "add") {
            MpCard {
                Text("添加账号", style = MaterialTheme.typography.titleMedium)
                Text(
                    "点击平台直接创建账号并打开登录页；登录完成后返回即可",
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(top = 3.dp, bottom = 10.dp),
                )
                platformDefs.chunked(2).forEach { pair ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        pair.forEach { def ->
                            OutlinedButton(
                                onClick = { onAdd(def.id) },
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                            ) {
                                PlatformDot(def.id, 9.dp)
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    def.name,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (def.custom) {
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text("插件", fontSize = 10.sp, color = BrandBlue, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                        if (pair.size == 1) {
                            Spacer(modifier = Modifier.weight(1f))
                        }
                    }
                }
            }
        }

        item(key = "plugins") {
            MpCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("插件扩展（JSON 配置）", style = MaterialTheme.typography.titleMedium)
                        Text(
                            "导入与桌面端相同格式的 JSON 插件即可新增平台；内置平台与自定义插件均支持编辑与导出，保存后立即生效",
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                    TextButton(
                        onClick = {
                            pluginBusy = true
                            scope.launch {
                                val snapshot = withContext(Dispatchers.IO) { PluginRegistry.reload() }
                                pluginBusy = false
                                val message = if (snapshot.errors.isEmpty()) {
                                    "已重新加载：共 ${snapshot.platforms.size} 个平台"
                                } else {
                                    "已重新加载，${snapshot.errors.size} 个插件文件有错误"
                                }
                                importMessage = message
                                importMessageOk = snapshot.errors.isEmpty()
                                context.toast(message)
                            }
                        },
                        enabled = !pluginBusy,
                    ) { Text("重新加载", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedButton(
                        onClick = { pluginFilePicker.launch(arrayOf("*/*")) },
                        enabled = !pluginBusy,
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 9.dp),
                    ) { Text("从文件导入", fontSize = 13.sp, maxLines = 1) }
                    OutlinedButton(
                        onClick = {
                            val open = !pasteOpen
                            pasteOpen = open
                            if (open) {
                                editFile = null
                                editBuiltinId = null
                                editText = ""
                            }
                        },
                        enabled = !pluginBusy,
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 9.dp),
                    ) { Text(if (pasteOpen) "收起粘贴框" else "粘贴 JSON 导入", fontSize = 13.sp, maxLines = 1) }
                }
                if (editFile != null || editBuiltinId != null) {
                    val editingBuiltin = editBuiltinId != null
                    Text(
                        if (editingBuiltin) {
                            val name = pluginState.builtins.firstOrNull { it.id == editBuiltinId }?.name ?: editBuiltinId
                            "编辑内置平台配置：$name（$editBuiltinId）"
                        } else {
                            "编辑插件文件：$editFile"
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = BrandBlue,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                    if (editingBuiltin) {
                        Text(
                            "保存后生成覆盖配置并立即生效：publish.steps 留空沿用内置发布引擎（仅应用改动的名称、颜色、地址与验真参数）；填写 steps 则改用 JSON 配方接管发布",
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                    OutlinedTextField(
                        value = editText,
                        onValueChange = { editText = it },
                        label = { Text("插件 JSON") },
                        minLines = 8,
                        maxLines = 14,
                        shape = RoundedCornerShape(12.dp),
                        textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 4.dp),
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        TextButton(onClick = {
                            editFile = null
                            editBuiltinId = null
                            editText = ""
                        }) { Text("取消编辑", fontSize = 13.sp) }
                        Spacer(modifier = Modifier.weight(1f))
                        Button(
                            onClick = {
                                val file = editFile
                                val builtinId = editBuiltinId
                                if (file == null && builtinId == null) return@Button
                                if (editText.isBlank()) return@Button
                                pluginBusy = true
                                val text = editText
                                scope.launch {
                                    val result = withContext(Dispatchers.IO) {
                                        if (builtinId != null) {
                                            PluginRegistry.saveBuiltinText(builtinId, text)
                                        } else {
                                            PluginRegistry.updatePlugin(file!!, text)
                                        }
                                    }
                                    pluginBusy = false
                                    applyImportResult(result)
                                    if (result.ok) {
                                        editFile = null
                                        editBuiltinId = null
                                        editText = ""
                                    }
                                }
                            },
                            enabled = editText.isNotBlank() && !pluginBusy,
                            shape = RoundedCornerShape(12.dp),
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                        ) { Text("保存修改", fontSize = 13.sp) }
                    }
                } else if (pasteOpen) {
                    OutlinedTextField(
                        value = pasteText,
                        onValueChange = { pasteText = it },
                        label = { Text("插件 JSON") },
                        minLines = 6,
                        maxLines = 12,
                        shape = RoundedCornerShape(12.dp),
                        textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 8.dp),
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        TextButton(onClick = { pasteText = PluginRegistry.SAMPLE_JSON }) {
                            Text("填入示例", fontSize = 13.sp)
                        }
                        Spacer(modifier = Modifier.weight(1f))
                        Button(
                            onClick = {
                                if (pasteText.isBlank()) return@Button
                                pluginBusy = true
                                val text = pasteText
                                scope.launch {
                                    val result = withContext(Dispatchers.IO) {
                                        PluginRegistry.importText(text, "pasted-plugin.json")
                                    }
                                    pluginBusy = false
                                    applyImportResult(result)
                                    if (result.ok) {
                                        pasteText = ""
                                        pasteOpen = false
                                    }
                                }
                            },
                            enabled = pasteText.isNotBlank() && !pluginBusy,
                            shape = RoundedCornerShape(12.dp),
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                        ) { Text("保存并加载", fontSize = 13.sp) }
                    }
                }
                if (importMessage.isNotBlank()) {
                    Text(
                        importMessage,
                        color = if (importMessageOk) SuccessGreen else ErrorRed,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
                HorizontalLine(modifier = Modifier.padding(vertical = 10.dp))
                Text(
                    "内置平台（${pluginState.builtins.size}）· 可编辑与导出，保存后立即生效",
                    style = MaterialTheme.typography.labelMedium,
                    color = TextSecondary,
                )
                pluginState.builtins.forEach { builtin ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 4.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            PlatformDot(builtin.id, 9.dp)
                            Column(modifier = Modifier.weight(1f).padding(start = 8.dp)) {
                                val version = builtin.version?.takeIf { it.isNotBlank() }?.let { " v$it" }.orEmpty()
                                Text(
                                    builtin.name + "（" + builtin.id + "）" + version,
                                    style = MaterialTheme.typography.bodyMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                val author = builtin.author?.takeIf { it.isNotBlank() }?.let { " · 作者 $it" }.orEmpty()
                                Text(
                                    if (builtin.overrideFile != null) {
                                        "已覆盖默认配置：${builtin.overrideFile}$author"
                                    } else {
                                        "默认内置配置（未覆盖）"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.End,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            TextButton(
                                onClick = { startEditBuiltin(builtin.id) },
                                enabled = !pluginBusy,
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                            ) { Text("编辑", fontSize = 12.sp, color = BrandBlue) }
                            TextButton(
                                onClick = {
                                    exportEntry = null
                                    exportBuiltinId = builtin.id
                                    pluginExporter.launch("${builtin.id}.json")
                                },
                                enabled = !pluginBusy,
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                            ) { Text("导出", fontSize = 12.sp, color = BrandBlue) }
                            if (builtin.overrideFile != null) {
                                TextButton(
                                    onClick = { resetBuiltinId = builtin.id },
                                    enabled = !pluginBusy,
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                                ) { Text("恢复默认", fontSize = 12.sp, color = ErrorRed) }
                            }
                        }
                    }
                }
                HorizontalLine(modifier = Modifier.padding(vertical = 10.dp))
                Text(
                    "已加载的自定义插件（${pluginState.plugins.size}）",
                    style = MaterialTheme.typography.labelMedium,
                    color = TextSecondary,
                )
                if (pluginState.plugins.isEmpty()) {
                    Text(
                        "尚未加载自定义插件",
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                } else {
                    pluginState.plugins.forEach { entry ->
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 4.dp),
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                PlatformDot(entry.config.id, 9.dp)
                                Column(modifier = Modifier.weight(1f).padding(start = 8.dp)) {
                                    val version = entry.config.version?.takeIf { it.isNotBlank() }?.let { " v$it" }.orEmpty()
                                    Text(
                                        entry.config.name + "（" + entry.config.id + "）" + version,
                                        style = MaterialTheme.typography.bodyMedium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    val author = entry.config.author?.takeIf { it.isNotBlank() }?.let { " · 作者 $it" }.orEmpty()
                                    Text(
                                        "文件：${entry.file}$author",
                                        style = MaterialTheme.typography.bodySmall,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                TextButton(
                                    onClick = { startEdit(entry.file) },
                                    enabled = !pluginBusy,
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                                ) { Text("编辑", fontSize = 12.sp, color = BrandBlue) }
                                TextButton(
                                    onClick = {
                                        exportEntry = entry
                                        exportBuiltinId = null
                                        pluginExporter.launch(entry.file)
                                    },
                                    enabled = !pluginBusy,
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                                ) { Text("导出", fontSize = 12.sp, color = BrandBlue) }
                                TextButton(
                                    onClick = { removePluginFile = entry.file },
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                                ) { Text("移除", fontSize = 12.sp, color = ErrorRed) }
                            }
                        }
                    }
                }
                if (pluginState.errors.isNotEmpty()) {
                    Text(
                        "${pluginState.errors.size} 个插件未加载：",
                        style = MaterialTheme.typography.labelMedium,
                        color = ErrorRed,
                        modifier = Modifier.padding(top = 10.dp),
                    )
                    pluginState.errors.forEach { error ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "${error.file}（${error.error}）",
                                style = MaterialTheme.typography.bodySmall,
                                color = ErrorRed,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(
                                onClick = { startEdit(error.file) },
                                enabled = !pluginBusy,
                                contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp),
                            ) { Text("编辑", fontSize = 12.sp, color = BrandBlue) }
                            TextButton(
                                onClick = { removePluginFile = error.file },
                                contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp),
                            ) { Text("移除", fontSize = 12.sp, color = ErrorRed) }
                        }
                    }
                }
                Text(
                    "插件目录：${pluginState.dir.ifBlank { "加载中…" }}",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextTertiary,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
        }

        if (sorted.isEmpty()) {
            item(key = "empty") {
                MpCard {
                    Text("还没有账号", style = MaterialTheme.typography.titleMedium)
                    Text(
                        "在上方选择平台添加账号后，会自动打开登录页。登录、扫码和验证码都需要你本人在页面中完成，App 不保存密码。",
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
            }
        } else {
            sorted.forEach { account ->
                item(key = "account_${account.id}") {
                    val checking = account.id in checkingIds
                    AccountCard(
                        account = account,
                        checking = checking,
                        onLogin = { onLogin(account) },
                        onCheck = { onCheck(account) },
                        onRename = {
                            renameTarget = account
                            renameText = account.name
                        },
                        onDelete = { deleteTarget = account },
                    )
                }
            }
        }

        item(key = "tips") {
            MpCard {
                Text("说明", style = MaterialTheme.typography.titleSmall)
                TipLine("自动发布使用各平台创作者网页，账号状态来自最近一次检测结果。")
                TipLine("登录、扫码、短信验证码由你本人完成，本 App 不代输凭据、不保存密码。")
                TipLine("「手机 App 发布」兜底使用各平台官方 App 中当前登录的账号，与 WebView 账号相互独立。")
                TipLine("WebView 中无法登录或页面改版时，可随时在任务页改用官方 App 完成发布。")
                TipLine("「插件扩展」支持导入、导出、编辑与恢复默认；内置平台同样可编辑覆盖，JSON 配方插件暂不支持定时发布。")
            }
        }
    }

    renameTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { renameTarget = null },
            title = { Text("修改账号备注") },
            text = {
                Column {
                    OutlinedTextField(
                        value = renameText,
                        onValueChange = { renameText = it.take(24) },
                        singleLine = true,
                        label = { Text("账号名称") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        "改名后将不再自动使用平台昵称覆盖",
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (renameText.isNotBlank()) onRename(target, renameText.trim())
                        renameTarget = null
                    },
                ) { Text("保存") }
            },
            dismissButton = {
                TextButton(onClick = { renameTarget = null }) { Text("取消") }
            },
        )
    }

    deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { deleteTarget = null },
            title = { Text("删除账号？") },
            text = { Text("将删除账号「${target.name}」，并从草稿的勾选列表里移除；不影响平台上已发布的内容和官方 App 内的账号。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        onDelete(target)
                        deleteTarget = null
                    },
                ) { Text("删除", color = ErrorRed) }
            },
            dismissButton = {
                TextButton(onClick = { deleteTarget = null }) { Text("取消") }
            },
        )
    }

    resetBuiltinId?.let { id ->
        val entry = pluginState.builtins.firstOrNull { it.id == id }
        val label = entry?.let { "${it.name}（${it.id}）" } ?: id
        val file = entry?.overrideFile?.let { "「$it」" } ?: "文件"
        AlertDialog(
            onDismissRequest = { resetBuiltinId = null },
            title = { Text("恢复内置平台默认配置？") },
            text = {
                Text("将删除内置平台「$label」的覆盖配置${file}并重新加载，恢复为软件内置的默认配置；已创建的账号和草稿不受影响。")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        resetBuiltinId = null
                        if (editBuiltinId == id) {
                            editBuiltinId = null
                            editText = ""
                        }
                        pluginBusy = true
                        scope.launch {
                            val result = withContext(Dispatchers.IO) { PluginRegistry.resetBuiltin(id) }
                            pluginBusy = false
                            applyImportResult(result)
                        }
                    },
                ) { Text("恢复默认", color = ErrorRed) }
            },
            dismissButton = {
                TextButton(onClick = { resetBuiltinId = null }) { Text("取消") }
            },
        )
    }

    removePluginFile?.let { file ->
        AlertDialog(
            onDismissRequest = { removePluginFile = null },
            title = { Text("移除插件？") },
            text = {
                Text("将删除插件文件「$file」并重新加载插件列表。已创建的账号和草稿会保留，但该平台在重新导入插件前无法登录或自动发布。")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        removePluginFile = null
                        if (editFile == file) {
                            editFile = null
                            editText = ""
                        }
                        pluginBusy = true
                        scope.launch {
                            val result = withContext(Dispatchers.IO) { PluginRegistry.removePlugin(file) }
                            pluginBusy = false
                            applyImportResult(result)
                        }
                    },
                ) { Text("移除", color = ErrorRed) }
            },
            dismissButton = {
                TextButton(onClick = { removePluginFile = null }) { Text("取消") }
            },
        )
    }
}

@Composable
private fun AccountCard(
    account: Account,
    checking: Boolean,
    onLogin: () -> Unit,
    onCheck: () -> Unit,
    onRename: () -> Unit,
    onDelete: () -> Unit,
) {
    MpCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            PlatformDot(account.platformId, 12.dp)
            Column(modifier = Modifier.weight(1f).padding(start = 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = account.name,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    StatusBadge(
                        text = if (checking) "检测中" else account.status.label,
                        color = if (checking) WarnAmber else account.status.badgeColor(),
                        background = if (checking) WarnSoft else account.status.badgeBackground(),
                    )
                }
                Text(
                    text = Platforms.name(account.platformId) +
                        " · 最近检测：" + formatDateTime(account.lastCheckedAt),
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(top = 3.dp),
                )
            }
        }
        if (checking) {
            Text(
                "正在打开平台首页检测登录状态，请稍候…",
                style = MaterialTheme.typography.bodySmall,
                color = WarnAmber,
                modifier = Modifier.padding(top = 6.dp),
            )
        }
        Spacer(modifier = Modifier.height(6.dp))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(onClick = onLogin) { Text("登录/打开", fontSize = 13.sp) }
            TextButton(onClick = onCheck, enabled = !checking) {
                Text(if (checking) "检测中…" else "检测", fontSize = 13.sp)
            }
            TextButton(onClick = onRename) { Text("改名", fontSize = 13.sp) }
            TextButton(onClick = onDelete) { Text("删除", fontSize = 13.sp, color = ErrorRed) }
        }
    }
}

@Composable
private fun TipLine(text: String) {
    Row(modifier = Modifier.padding(top = 5.dp)) {
        Text("·", style = MaterialTheme.typography.bodySmall, color = TextTertiary)
        Text(
            text,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(start = 5.dp),
        )
    }
}
