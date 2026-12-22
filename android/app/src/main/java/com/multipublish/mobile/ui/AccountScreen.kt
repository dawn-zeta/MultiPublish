package com.multipublish.mobile.ui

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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.multipublish.mobile.data.Account
import com.multipublish.mobile.data.AccountStatus
import com.multipublish.mobile.platform.Platforms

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
    var renameTarget by remember { mutableStateOf<Account?>(null) }
    var renameText by remember { mutableStateOf("") }
    var deleteTarget by remember { mutableStateOf<Account?>(null) }

    val platformOrder = Platforms.all.map { it.id }.withIndex().associate { it.value to it.index }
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
                Platforms.all.chunked(2).forEach { pair ->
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
                                Text(def.name, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                            }
                        }
                        if (pair.size == 1) {
                            Spacer(modifier = Modifier.weight(1f))
                        }
                    }
                }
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
