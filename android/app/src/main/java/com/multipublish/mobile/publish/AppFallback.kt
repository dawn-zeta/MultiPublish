package com.multipublish.mobile.publish

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import com.multipublish.mobile.data.Draft
import com.multipublish.mobile.platform.AppTarget
import com.multipublish.mobile.platform.Platforms
import com.multipublish.mobile.platform.topicsForPlatform
import com.multipublish.mobile.util.MediaUtils

/**
 * 官方 App 兜底：通过系统分享把视频和文案交给目标平台 App 的发布页；
 * 若分享入口不可用，则至少打开对应 App 首页，文案已放入剪贴板。
 */
object AppFallback {
    data class LaunchResult(val ok: Boolean, val message: String, val packageName: String = "")

    fun target(platformId: String): AppTarget? = Platforms.appTarget(platformId)

    private fun isInstalled(pm: PackageManager, pkg: String): Boolean =
        runCatching { pm.getApplicationInfo(pkg, 0) }.isSuccess

    private fun appLabel(pm: PackageManager, pkg: String, fallback: String): String =
        runCatching { pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString() }
            .getOrNull()
            ?.takeIf { it.isNotBlank() }
            ?: fallback

    fun buildCaption(draft: Draft): String {
        val parts = ArrayList<String>()
        draft.title.trim().takeIf { it.isNotEmpty() }?.let { parts.add(it) }
        draft.description.trim().takeIf { it.isNotEmpty() }?.let { parts.add(it) }
        val topics = draft.topicsForPlatform()
        if (topics.isNotEmpty()) parts.add(topics.joinToString(" ") { "#$it" })
        return parts.joinToString("\n")
    }

    fun launch(context: Context, platformId: String, draft: Draft): LaunchResult {
        val caption = buildCaption(draft)
        copyToClipboard(context, caption)
        val videoUri = MediaUtils.resolveWebUri(context, draft.videoUri)
            ?: return LaunchResult(false, "视频文件不可用，无法调用手机 App 发布")
        val pm = context.packageManager
        val target = Platforms.appTarget(platformId)
        val installed = target?.packages?.filter { isInstalled(pm, it) } ?: emptyList()

        for (pkg in installed) {
            val label = appLabel(pm, pkg, target?.appName ?: pkg)
            runCatching {
                context.grantUriPermission(pkg, videoUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val share = buildShareIntent(context, videoUri, caption).setPackage(pkg)
            if (tryStart(context, share)) {
                val hint = if (target?.note?.isNotBlank() == true) "；${target.note}" else ""
                return LaunchResult(true, "已调用 $label，文案已复制到剪贴板$hint", pkg)
            }
            val home = pm.getLaunchIntentForPackage(pkg)?.apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (home != null && tryStart(context, home)) {
                return LaunchResult(true, "已打开 $label（未找到直达分享入口），文案已复制，请在 App 内选择视频发布", pkg)
            }
        }

        val chooser = Intent.createChooser(buildShareIntent(context, videoUri, caption), "选择手机 App 发布").apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (tryStart(context, chooser)) {
            val name = Platforms.name(platformId)
            val prefix = if (target != null && installed.isEmpty()) "未检测到 $name 官方 App，" else ""
            return LaunchResult(true, "${prefix}已打开系统分享面板，文案已复制到剪贴板")
        }
        return LaunchResult(false, "无法调用手机 App，请确认已安装对应平台 App 或系统分享面板可用")
    }

    private fun buildShareIntent(context: Context, videoUri: Uri, caption: String): Intent {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "video/*"
            putExtra(Intent.EXTRA_STREAM, videoUri)
            putExtra(Intent.EXTRA_TEXT, caption)
            putExtra(Intent.EXTRA_SUBJECT, caption.lineSequence().firstOrNull().orEmpty())
            clipData = ClipData.newUri(context.contentResolver, "video", videoUri).apply {
                if (caption.isNotBlank()) addItem(ClipData.Item(caption))
            }
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        return send
    }

    private fun tryStart(context: Context, intent: Intent): Boolean = try {
        context.startActivity(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    } catch (_: Throwable) {
        false
    }

    private fun copyToClipboard(context: Context, caption: String) {
        if (caption.isBlank()) return
        runCatching {
            val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            manager.setPrimaryClip(ClipData.newPlainText("MultiPublish 发布文案", caption))
        }
    }
}
