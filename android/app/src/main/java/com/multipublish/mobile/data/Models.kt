package com.multipublish.mobile.data

import org.json.JSONArray
import org.json.JSONObject

enum class AccountStatus(val label: String) {
    UNKNOWN("未检测"),
    LOGGED_IN("已登录"),
    LOGGED_OUT("未登录"),
}

data class Account(
    val id: String,
    val platformId: String,
    val name: String,
    val status: AccountStatus = AccountStatus.UNKNOWN,
    val lastCheckedAt: Long = 0L,
    val createdAt: Long = System.currentTimeMillis(),
    val customName: Boolean = false,
) {
    /** WebView 多 Profile 名称：每个账号独立的 Cookie / localStorage 空间 */
    val profileName: String
        get() = "acct_" + id.replace("-", "")

    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("platformId", platformId)
        .put("name", name)
        .put("status", status.name)
        .put("lastCheckedAt", lastCheckedAt)
        .put("createdAt", createdAt)
        .put("customName", customName)

    companion object {
        fun fromJson(json: JSONObject) = Account(
            id = json.optString("id"),
            platformId = json.optString("platformId"),
            name = json.optString("name"),
            status = runCatching { AccountStatus.valueOf(json.optString("status")) }
                .getOrDefault(AccountStatus.UNKNOWN),
            lastCheckedAt = json.optLong("lastCheckedAt"),
            createdAt = json.optLong("createdAt"),
            customName = json.optBoolean("customName"),
        )
    }
}

data class Draft(
    val id: String,
    val title: String = "",
    val description: String = "",
    val topics: List<String> = emptyList(),
    /** 视频 URI（SAF content:// 或文件路径） */
    val videoUri: String = "",
    val videoName: String = "",
    val durationMs: Long = 0L,
    val width: Int = 0,
    val height: Int = 0,
    /** 本地封面文件绝对路径（自动抽帧或用户选择的图片转存） */
    val coverPath: String = "",
    val coverIsCustom: Boolean = false,
    /** 0 表示立即发布，否则为定时发布时间（毫秒时间戳） */
    val scheduledAt: Long = 0L,
    val declareOriginal: Boolean = false,
    val accountIds: List<String> = emptyList(),
    val createdAt: Long = System.currentTimeMillis(),
    val updatedAt: Long = System.currentTimeMillis(),
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("description", description)
        .put("topics", JSONArray(topics))
        .put("videoUri", videoUri)
        .put("videoName", videoName)
        .put("durationMs", durationMs)
        .put("width", width)
        .put("height", height)
        .put("coverPath", coverPath)
        .put("coverIsCustom", coverIsCustom)
        .put("scheduledAt", scheduledAt)
        .put("declareOriginal", declareOriginal)
        .put("accountIds", JSONArray(accountIds))
        .put("createdAt", createdAt)
        .put("updatedAt", updatedAt)

    companion object {
        private fun stringList(array: JSONArray?): List<String> {
            if (array == null) return emptyList()
            val out = ArrayList<String>(array.length())
            for (index in 0 until array.length()) {
                val value = array.optString(index)
                if (value.isNotBlank()) out.add(value)
            }
            return out
        }

        fun fromJson(json: JSONObject) = Draft(
            id = json.optString("id"),
            title = json.optString("title"),
            description = json.optString("description"),
            topics = stringList(json.optJSONArray("topics")),
            videoUri = json.optString("videoUri"),
            videoName = json.optString("videoName"),
            durationMs = json.optLong("durationMs"),
            width = json.optInt("width"),
            height = json.optInt("height"),
            coverPath = json.optString("coverPath"),
            coverIsCustom = json.optBoolean("coverIsCustom"),
            scheduledAt = json.optLong("scheduledAt"),
            declareOriginal = json.optBoolean("declareOriginal"),
            accountIds = stringList(json.optJSONArray("accountIds")),
            createdAt = json.optLong("createdAt"),
            updatedAt = json.optLong("updatedAt"),
        )
    }
}

enum class TaskStatus(val label: String) {
    QUEUED("排队中"),
    RUNNING("发布中"),
    SUCCESS("已发布"),
    MANUAL_REQUIRED("需人工处理"),
    FAILED("失败"),
    CANCELED("已取消"),
}

data class PublishTask(
    val id: String,
    val draftId: String,
    val accountId: String,
    val platformId: String,
    val title: String,
    /** 创建任务时的草稿快照，草稿后续修改或删除不影响已入队任务 */
    val draft: Draft,
    val status: TaskStatus = TaskStatus.QUEUED,
    val stage: String = "等待开始",
    val message: String = "",
    val logs: List<String> = emptyList(),
    val createdAt: Long = System.currentTimeMillis(),
    val updatedAt: Long = System.currentTimeMillis(),
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("draftId", draftId)
        .put("accountId", accountId)
        .put("platformId", platformId)
        .put("title", title)
        .put("draft", draft.toJson())
        .put("status", status.name)
        .put("stage", stage)
        .put("message", message)
        .put("logs", JSONArray(logs))
        .put("createdAt", createdAt)
        .put("updatedAt", updatedAt)

    companion object {
        fun fromJson(json: JSONObject): PublishTask {
            val logsArray = json.optJSONArray("logs")
            val logs = ArrayList<String>()
            if (logsArray != null) {
                for (index in 0 until logsArray.length()) {
                    logs.add(logsArray.optString(index))
                }
            }
            return PublishTask(
                id = json.optString("id"),
                draftId = json.optString("draftId"),
                accountId = json.optString("accountId"),
                platformId = json.optString("platformId"),
                title = json.optString("title"),
                draft = Draft.fromJson(json.optJSONObject("draft") ?: JSONObject()),
                status = runCatching { TaskStatus.valueOf(json.optString("status")) }
                    .getOrDefault(TaskStatus.FAILED),
                stage = json.optString("stage"),
                message = json.optString("message"),
                logs = logs,
                createdAt = json.optLong("createdAt"),
                updatedAt = json.optLong("updatedAt"),
            )
        }
    }
}

enum class PublishOutcome { SUCCESS, MANUAL_REQUIRED, FAILED, CANCELED }
