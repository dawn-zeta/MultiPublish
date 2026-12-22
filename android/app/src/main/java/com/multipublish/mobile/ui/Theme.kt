package com.multipublish.mobile.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

val BrandBlue = Color(0xFF2563EB)
val BrandBlueDark = Color(0xFF1D4ED8)
val BrandBlueSoft = Color(0xFFEFF6FF)
val PageBg = Color(0xFFF4F6FB)
val CardBorder = Color(0xFFE2E8F0)
val TextPrimary = Color(0xFF0F172A)
val TextSecondary = Color(0xFF64748B)
val TextTertiary = Color(0xFF94A3B8)
val SuccessGreen = Color(0xFF16A34A)
val SuccessSoft = Color(0xFFDCFCE7)
val WarnAmber = Color(0xFFD97706)
val WarnSoft = Color(0xFFFEF3C7)
val ErrorRed = Color(0xFFDC2626)
val ErrorSoft = Color(0xFFFEE2E2)
val NeutralSoft = Color(0xFFF1F5F9)

private val MpColors = lightColorScheme(
    primary = BrandBlue,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFDBEAFE),
    onPrimaryContainer = Color(0xFF1E3A8A),
    secondary = Color(0xFF0EA5E9),
    onSecondary = Color.White,
    background = PageBg,
    onBackground = TextPrimary,
    surface = Color.White,
    onSurface = TextPrimary,
    surfaceVariant = Color(0xFFEEF2F7),
    onSurfaceVariant = TextSecondary,
    outline = Color(0xFFCBD5E1),
    outlineVariant = CardBorder,
    error = ErrorRed,
    onError = Color.White,
)

private val MpTypography = Typography(
    titleLarge = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.Bold, color = TextPrimary),
    titleMedium = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = TextPrimary),
    titleSmall = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = TextPrimary),
    bodyLarge = TextStyle(fontSize = 15.sp, color = TextPrimary, lineHeight = 22.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, color = TextPrimary, lineHeight = 20.sp),
    bodySmall = TextStyle(fontSize = 12.sp, color = TextSecondary, lineHeight = 17.sp),
    labelLarge = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium),
    labelMedium = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium),
    labelSmall = TextStyle(fontSize = 11.sp, fontWeight = FontWeight.Medium),
)

@Composable
fun MpTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = MpColors, typography = MpTypography, content = content)
}
