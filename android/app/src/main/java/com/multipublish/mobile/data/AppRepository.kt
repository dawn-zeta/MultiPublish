package com.multipublish.mobile.data

import android.content.Context
import com.multipublish.mobile.platform.Platforms
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

object AppRepository {
    private val _accounts = MutableStateFlow<List<Account>>(emptyList())
    val accounts: StateFlow<List<Account>> = _accounts.asStateFlow()

    private val _drafts = MutableStateFlow<List<Draft>>(emptyList())
    val drafts: StateFlow<List<Draft>> = _drafts.asStateFlow()

    private val _tasks = MutableStateFlow<List<PublishTask>>(emptyList())
    val tasks: StateFlow<List<PublishTask>> = _tasks.asStateFlow()

    private val lock = Any()
    private var appContext: Context? = null
    private var initialized = false

    fun init(context: Context) {
        if (initialized) return
        synchronized(lock) {
            if (initialized) return
            appContext = context.applicationContext
            val dir = File(context.filesDir, "data").apply { mkdirs() }
            _accounts.value = readArray(File(dir, "accounts.json")).mapNotNull { item ->
                runCatching { Account.fromJson(item) }.getOrNull()
            }.filter { it.id.isNotBlank() }
            _drafts.value = readArray(File(dir, "drafts.json")).mapNotNull { item ->
                runCatching { Draft.fromJson(item) }.getOrNull()
            }.filter { it.id.isNotBlank() }
            _tasks.value = readArray(File(dir, "tasks.json")).mapNotNull { item ->
                runCatching { PublishTask.fromJson(item) }.getOrNull()
            }.filter { it.id.isNotBlank() }.map { task ->
                if (task.status == TaskStatus.RUNNING) {
                    task.copy(
                        status = TaskStatus.FAILED,
                        stage = "已中断",
                        message = "应用上次退出时任务被中断，请重试",
                        updatedAt = System.currentTimeMillis(),
                    )
                } else task
            }
            initialized = true
        }
    }

    private fun dataFile(name: String): File {
        val context = appContext ?: error("AppRepository 尚未初始化")
        return File(File(context.filesDir, "data").apply { mkdirs() }, name)
    }

    private fun readArray(file: File): List<JSONObject> {
        if (!file.exists()) return emptyList()
        return runCatching {
            val array = JSONArray(file.readText())
            (0 until array.length()).mapNotNull { array.optJSONObject(it) }
        }.getOrDefault(emptyList())
    }

    private fun persist(name: String, array: JSONArray) {
        val file = dataFile(name)
        val temp = File(file.parentFile, file.name + ".tmp")
        runCatching {
            temp.writeText(array.toString())
            if (!temp.renameTo(file)) {
                file.writeText(array.toString())
                temp.delete()
            }
        }
    }

    private fun persistAccounts() {
        persist("accounts.json", JSONArray().apply { _accounts.value.forEach { put(it.toJson()) } })
    }

    private fun persistDrafts() {
        persist("drafts.json", JSONArray().apply { _drafts.value.forEach { put(it.toJson()) } })
    }

    private fun persistTasks() {
        persist("tasks.json", JSONArray().apply { _tasks.value.forEach { put(it.toJson()) } })
    }

    fun newId(): String = UUID.randomUUID().toString().replace("-", "").take(10)

    fun accountById(id: String): Account? = _accounts.value.firstOrNull { it.id == id }

    fun accountsForPlatform(platformId: String): List<Account> =
        _accounts.value.filter { it.platformId == platformId }

    // ---------------- 账号 ----------------

    fun addAccount(platformId: String): Account {
        val platform = Platforms.get(platformId) ?: error("未知平台")
        val count = _accounts.value.count { it.platformId == platformId }
        val account = Account(
            id = newId(),
            platformId = platformId,
            name = platform.name + "账号" + (count + 1),
            createdAt = System.currentTimeMillis(),
        )
        synchronized(lock) {
            _accounts.value = _accounts.value + account
            persistAccounts()
        }
        return account
    }

    fun renameAccount(accountId: String, name: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        synchronized(lock) {
            _accounts.value = _accounts.value.map {
                if (it.id == accountId) it.copy(name = trimmed, customName = true) else it
            }
            persistAccounts()
        }
    }

    fun deleteAccount(accountId: String) {
        synchronized(lock) {
            _accounts.value = _accounts.value.filter { it.id != accountId }
            _drafts.value = _drafts.value.map { draft ->
                if (accountId in draft.accountIds) draft.copy(accountIds = draft.accountIds - accountId) else draft
            }
            persistAccounts()
            persistDrafts()
        }
    }

    fun setAccountStatus(accountId: String, status: AccountStatus, detectedName: String? = null) {
        synchronized(lock) {
            _accounts.value = _accounts.value.map { account ->
                if (account.id != accountId) return@map account
                val nextName = if (!account.customName && !detectedName.isNullOrBlank() && detectedName != account.name) {
                    detectedName.trim()
                } else account.name
                account.copy(
                    status = status,
                    name = nextName,
                    lastCheckedAt = System.currentTimeMillis(),
                )
            }
            persistAccounts()
        }
    }

    // ---------------- 草稿 ----------------

    fun saveDraft(draft: Draft): Draft {
        val now = System.currentTimeMillis()
        val existing = _drafts.value.firstOrNull { it.id == draft.id }
        val saved = draft.copy(
            createdAt = existing?.createdAt ?: draft.createdAt.takeIf { it > 0L } ?: now,
            updatedAt = now,
        )
        synchronized(lock) {
            _drafts.value = if (existing == null) {
                _drafts.value + saved
            } else {
                _drafts.value.map { if (it.id == saved.id) saved else it }
            }
            persistDrafts()
        }
        return saved
    }

    fun deleteDraft(draftId: String) {
        val draft = _drafts.value.firstOrNull { it.id == draftId }
        synchronized(lock) {
            _drafts.value = _drafts.value.filter { it.id != draftId }
            persistDrafts()
        }
        val coverPath = draft?.coverPath
        val context = appContext
        if (!coverPath.isNullOrBlank() && context != null) {
            val coversDir = File(context.filesDir, "covers").absolutePath
            if (coverPath.startsWith(coversDir)) runCatching { File(coverPath).delete() }
        }
    }

    // ---------------- 发布任务 ----------------

    fun createTasks(draft: Draft, targets: List<Account>): List<PublishTask> {
        val now = System.currentTimeMillis()
        val created = targets.mapIndexed { index, account ->
            PublishTask(
                id = newId(),
                draftId = draft.id,
                accountId = account.id,
                platformId = account.platformId,
                title = draft.title.trim(),
                draft = draft.copy(),
                createdAt = now + index,
                updatedAt = now + index,
            )
        }
        if (created.isNotEmpty()) {
            synchronized(lock) {
                _tasks.value = _tasks.value + created
                persistTasks()
            }
        }
        return created
    }

    fun taskById(id: String): PublishTask? = _tasks.value.firstOrNull { it.id == id }

    fun queuedTasks(): List<PublishTask> =
        _tasks.value.filter { it.status == TaskStatus.QUEUED }.sortedBy { it.createdAt }

    fun updateTask(taskId: String, transform: (PublishTask) -> PublishTask) {
        synchronized(lock) {
            var changed = false
            _tasks.value = _tasks.value.map { task ->
                if (task.id == taskId) {
                    changed = true
                    transform(task).copy(updatedAt = System.currentTimeMillis())
                } else task
            }
            if (changed) persistTasks()
        }
    }

    fun appendLog(taskId: String, line: String) {
        val stamp = SimpleDateFormat("HH:mm:ss", Locale.CHINA).format(Date())
        updateTask(taskId) { task ->
            task.copy(logs = (task.logs + "[$stamp] $line").takeLast(160))
        }
    }

    fun setTaskProgress(taskId: String, stage: String, message: String? = null) {
        updateTask(taskId) { task ->
            task.copy(stage = stage, message = message ?: task.message)
        }
    }

    fun resetTask(taskId: String) {
        updateTask(taskId) { task ->
            task.copy(status = TaskStatus.QUEUED, stage = "等待开始", message = "", logs = emptyList())
        }
    }

    fun deleteTask(taskId: String) {
        synchronized(lock) {
            _tasks.value = _tasks.value.filter { it.id != taskId }
            persistTasks()
        }
    }

    fun cancelQueuedTasks() {
        synchronized(lock) {
            _tasks.value = _tasks.value.map { task ->
                if (task.status == TaskStatus.QUEUED) {
                    task.copy(status = TaskStatus.CANCELED, stage = "已取消", message = "发布队列已被用户中止")
                } else task
            }
            persistTasks()
        }
    }
}
