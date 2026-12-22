package com.multipublish.mobile.util

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream

object MediaUtils {
    data class VideoMeta(
        val durationMs: Long,
        val width: Int,
        val height: Int,
        val coverSaved: Boolean,
    )

    fun coverFile(context: Context, draftId: String): File =
        File(File(context.filesDir, "covers").apply { mkdirs() }, "cover_$draftId.jpg")

    /** 从视频抽首帧并保存为 JPEG 封面，同时读取时长与显示宽高 */
    fun extractVideoMeta(context: Context, videoUri: Uri, coverFile: File): VideoMeta {
        val retriever = MediaMetadataRetriever()
        var durationMs = 0L
        var width = 0
        var height = 0
        var coverSaved = false
        try {
            retriever.setDataSource(context, videoUri)
            durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull() ?: 0L
            val rawWidth = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
                ?.toIntOrNull() ?: 0
            val rawHeight = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
                ?.toIntOrNull() ?: 0
            val rotation = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)
                ?.toIntOrNull() ?: 0
            if (rotation == 90 || rotation == 270) {
                width = rawHeight
                height = rawWidth
            } else {
                width = rawWidth
                height = rawHeight
            }
            val frame = runCatching {
                retriever.getFrameAtTime(1_000_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
            }.getOrNull() ?: runCatching {
                retriever.getFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
            }.getOrNull()
            if (frame != null) {
                coverSaved = saveBitmapAsJpeg(adjustFrame(frame, rotation), coverFile)
            }
        } catch (_: Throwable) {
            // 视频损坏或编码不支持时仍允许保存草稿，发布阶段会再次校验
        } finally {
            runCatching { retriever.release() }
        }
        return VideoMeta(durationMs, width, height, coverSaved)
    }

    private fun adjustFrame(source: Bitmap, rotation: Int): Bitmap {
        var bitmap = source
        if (rotation != 0) {
            val matrix = Matrix()
            matrix.postRotate(rotation.toFloat())
            bitmap = Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
            if (bitmap !== source) source.recycle()
        }
        val maxSide = maxOf(bitmap.width, bitmap.height)
        if (maxSide > 1080) {
            val scale = 1080f / maxSide
            val scaled = Bitmap.createScaledBitmap(
                bitmap,
                (bitmap.width * scale).toInt().coerceAtLeast(1),
                (bitmap.height * scale).toInt().coerceAtLeast(1),
                true,
            )
            if (scaled !== bitmap) bitmap.recycle()
            bitmap = scaled
        }
        return bitmap
    }

    private fun saveBitmapAsJpeg(bitmap: Bitmap, dest: File): Boolean {
        return runCatching {
            dest.parentFile?.mkdirs()
            FileOutputStream(dest).use { out ->
                bitmap.compress(Bitmap.CompressFormat.JPEG, 88, out)
            }
            dest.length() > 0
        }.getOrDefault(false)
    }

    /** 将用户选择的图片转存为草稿封面 JPEG */
    fun saveImageAsCover(context: Context, imageUri: Uri, coverFile: File): Boolean {
        return runCatching {
            val resolver = context.contentResolver
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            resolver.openInputStream(imageUri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return false
            var sample = 1
            val maxSide = maxOf(bounds.outWidth, bounds.outHeight)
            while (maxSide / sample > 1080) sample *= 2
            val opts = BitmapFactory.Options().apply { inSampleSize = sample }
            val bitmap = resolver.openInputStream(imageUri)?.use {
                BitmapFactory.decodeStream(it, null, opts)
            } ?: return false
            val result = saveBitmapAsJpeg(bitmap, coverFile)
            bitmap.recycle()
            result
        }.getOrDefault(false)
    }

    fun displayName(context: Context, uri: Uri): String {
        return runCatching {
            context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val index = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                        if (index >= 0) cursor.getString(index) else null
                    } else null
                }
        }.getOrNull()?.takeIf { it.isNotBlank() }
            ?: uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
            ?: "视频"
    }

    /**
     * 把草稿里保存的路径/URI 转成可交给 WebView 文件选择器的 content URI。
     * 图片封面位于应用私有目录，需要通过 FileProvider 暴露。
     */
    fun resolveWebUri(context: Context, stored: String): Uri? {
        if (stored.isBlank()) return null
        if (stored.startsWith("content://")) return Uri.parse(stored)
        val path = when {
            stored.startsWith("file://") -> Uri.parse(stored).path ?: stored
            else -> stored
        }
        val file = File(path)
        if (!file.exists()) return null
        return runCatching {
            FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
        }.getOrNull()
    }
}
