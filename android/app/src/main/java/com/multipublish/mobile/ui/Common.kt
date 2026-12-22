package com.multipublish.mobile.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.graphics.BitmapFactory
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.multipublish.mobile.data.AccountStatus
import com.multipublish.mobile.data.AppRepository
import com.multipublish.mobile.data.PublishTask
import com.multipublish.mobile.data.TaskStatus
import com.multipublish.mobile.platform.Platforms
import com.multipublish.mobile.publish.AppFallback
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

fun Context.findActivity(): Activity? {
    var current: Context? = this
    while (current is ContextWrapper) {
        if (current is Activity) return current
        current = current.baseContext
    }
    return current as? Activity
}

fun Context.toast(message: String) {
    Toast.makeText(this.applicationContext, message, Toast.LENGTH_LONG).show()
}

/** 调用平台官方 App / 系统分享完成兜底发布，并更新任务状态与日志 */
fun launchAppForTask(context: Context, task: PublishTask) {
    val res = AppFallback.launch(context, task.platformId, task.draft)
    if (res.ok) {
        if (task.status == TaskStatus.QUEUED || task.status == TaskStatus.FAILED ||
            task.status == TaskStatus.CANCELED || task.status == TaskStatus.MANUAL_REQUIRED
        ) {
            AppRepository.updateTask(task.id) {
                it.copy(
                    status = TaskStatus.MANUAL_REQUIRED,
                    stage = "App 发布中",
                    message = "已调用手机 App，完成后请点「标记已发布」",
                )
            }
        }
        AppRepository.appendLog(task.id, "已调用手机 App 发布：${res.message}")
    } else {
        AppRepository.appendLog(task.id, "调用手机 App 发布失败：${res.message}")
    }
    context.toast(res.message)
}

fun formatDateTime(millis: Long): String {
    if (millis <= 0L) return "-"
    return SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(Date(millis))
}

fun formatFullDateTime(millis: Long): String {
    if (millis <= 0L) return "-"
    return SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.CHINA).format(Date(millis))
}

fun formatDuration(millis: Long): String {
    if (millis <= 0L) return "未知时长"
    val totalSeconds = millis / 1000
    val minutes = totalSeconds / 60
    val seconds = totalSeconds % 60
    return String.format(Locale.CHINA, "%02d:%02d", minutes, seconds)
}

fun parseTopics(raw: String): List<String> {
    return raw.split(Regex("[\\s,，、#＃;；]+"))
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .distinct()
}

fun formatTopics(topics: List<String>): String = topics.joinToString(" ") { "#$it" }

fun platformColor(platformId: String): Color {
    val hex = Platforms.get(platformId)?.colorHex ?: "#64748B"
    return runCatching { Color(android.graphics.Color.parseColor(hex)) }.getOrDefault(Color(0xFF64748B))
}

fun TaskStatus.badgeColor(): Color = when (this) {
    TaskStatus.QUEUED -> BrandBlue
    TaskStatus.RUNNING -> WarnAmber
    TaskStatus.SUCCESS -> SuccessGreen
    TaskStatus.MANUAL_REQUIRED -> WarnAmber
    TaskStatus.FAILED -> ErrorRed
    TaskStatus.CANCELED -> TextSecondary
}

fun TaskStatus.badgeBackground(): Color = when (this) {
    TaskStatus.QUEUED -> BrandBlueSoft
    TaskStatus.RUNNING -> WarnSoft
    TaskStatus.SUCCESS -> SuccessSoft
    TaskStatus.MANUAL_REQUIRED -> WarnSoft
    TaskStatus.FAILED -> ErrorSoft
    TaskStatus.CANCELED -> NeutralSoft
}

fun AccountStatus.badgeColor(): Color = when (this) {
    AccountStatus.LOGGED_IN -> SuccessGreen
    AccountStatus.LOGGED_OUT -> ErrorRed
    AccountStatus.UNKNOWN -> TextSecondary
}

fun AccountStatus.badgeBackground(): Color = when (this) {
    AccountStatus.LOGGED_IN -> SuccessSoft
    AccountStatus.LOGGED_OUT -> ErrorSoft
    AccountStatus.UNKNOWN -> NeutralSoft
}

@Composable
fun StatusBadge(
    text: String,
    color: Color,
    background: Color,
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier, shape = RoundedCornerShape(999.dp), color = background) {
        Text(
            text = text,
            color = color,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}

@Composable
fun PlatformDot(platformId: String, size: Dp = 10.dp) {
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(platformColor(platformId)),
    )
}

@Composable
fun MpCard(
    modifier: Modifier = Modifier,
    padding: Dp = 14.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        color = Color.White,
        border = BorderStroke(1.dp, CardBorder),
    ) {
        Column(modifier = Modifier.padding(padding), content = content)
    }
}

@Composable
fun MpTopBar(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) {
            TextButton(onClick = onBack, contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                Text("返回", fontSize = 15.sp, fontWeight = FontWeight.Medium)
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!subtitle.isNullOrBlank()) {
                Text(subtitle, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp), content = actions)
    }
}

@Composable
fun CoverThumb(
    coverPath: String,
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 12.dp,
    placeholderText: String = "封面",
) {
    val context = LocalContext.current
    val bitmap by produceState<android.graphics.Bitmap?>(initialValue = null, key1 = coverPath) {
        value = if (coverPath.isBlank()) null else withContext(Dispatchers.IO) {
            val file = File(coverPath)
            if (file.exists()) runCatching { BitmapFactory.decodeFile(file.absolutePath) }.getOrNull() else null
        }
    }
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(cornerRadius))
            .background(Color(0xFFE2E8F0)),
        contentAlignment = Alignment.Center,
    ) {
        val bmp = bitmap
        if (bmp != null) {
            Image(
                bitmap = bmp.asImageBitmap(),
                contentDescription = "封面",
                contentScale = ContentScale.Crop,
                modifier = Modifier.matchParentSize(),
            )
        } else {
            Text(placeholderText, fontSize = 12.sp, color = TextSecondary)
        }
    }
}

@Composable
fun HorizontalLine(modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(CardBorder),
    )
}
