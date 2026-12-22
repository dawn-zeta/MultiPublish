package com.multipublish.mobile.web

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import org.json.JSONTokener
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

class WebEvalException(message: String) : RuntimeException(message)

/**
 * 封装单个账号 Profile 的 WebView：
 * - 固定桌面 UA + 多 Profile 会话隔离
 * - 页面加载完成后自动注入 JS 助手（通用核心 + 当前平台插件脚本，window.__mp）
 * - 拦截文件选择器，把草稿视频/封面 URI 直接交给页面
 * - 提供同步风格的脚本调用与 JSON 结果解析
 */
@SuppressLint("SetJavaScriptEnabled")
class ManagedWebView(
    val activity: Activity,
    profileName: String?,
    private val helperJs: String,
) {
    val webView: WebView = WebView(activity)
    private val handler = Handler(Looper.getMainLooper())
    private var destroyed = AtomicBoolean(false)

    private var loadDeferred: CompletableDeferred<Boolean>? = null
    private var pageReady = false
    private var lastMainFrameError: String? = null
    private var currentMainUrl: String = ""
    private var pendingFileUri: Uri? = null
    private var chooserSignal: CompletableDeferred<Boolean>? = null

    init {
        if (!profileName.isNullOrBlank() && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            runCatching { WebViewCompat.setProfile(webView, profileName) }
        }
        val debuggable = (activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        runCatching { WebView.setWebContentsDebuggingEnabled(debuggable) }
        webView.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        webView.setBackgroundColor(0xFFFFFFFF.toInt())
        configureSettings()
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            runCatching {
                WebViewCompat.addDocumentStartJavaScript(webView, VIEWPORT_SCRIPT, setOf("*"))
            }
        }
        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (url != null) currentMainUrl = url
                pageReady = false
                lastMainFrameError = null
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (url != null) currentMainUrl = url
                pageReady = true
                runCatching { webView.evaluateJavascript(VIEWPORT_SCRIPT, null) }
                ensureHelper { ok ->
                    if (ok) {
                        val waiter = loadDeferred
                        if (waiter != null && !waiter.isCompleted) waiter.complete(true)
                    }
                }
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    lastMainFrameError = "加载失败（${error?.errorCode ?: -1} ${error?.description ?: ""}）"
                    val waiter = loadDeferred
                    if (waiter != null && !waiter.isCompleted) waiter.complete(false)
                }
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                val uri = pendingFileUri
                val signal = chooserSignal
                if (uri != null) {
                    pendingFileUri = null
                    runCatching {
                        activity.grantUriPermission(activity.packageName, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    filePathCallback?.onReceiveValue(arrayOf(uri))
                    if (signal != null && !signal.isCompleted) signal.complete(true)
                    return true
                }
                if (signal != null && !signal.isCompleted) signal.complete(false)
                filePathCallback?.onReceiveValue(null)
                return true
            }
        }
    }

    private fun configureSettings() {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.userAgentString = WebTools.desktopUserAgent()
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.setSupportZoom(true)
        settings.javaScriptCanOpenWindowsAutomatically = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = true
        settings.allowContentAccess = true
        @Suppress("DEPRECATION")
        runCatching { settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE) }
        settings.cacheMode = WebSettings.LOAD_DEFAULT
    }

    fun currentUrl(): String = runCatching { webView.url }.getOrNull().orEmpty().ifBlank { currentMainUrl }

    fun loadUrl(url: String) {
        if (destroyed.get()) return
        webView.loadUrl(url)
    }

    suspend fun loadUrlAndWait(url: String, timeoutMs: Long = 60_000L): Boolean = withContext(Dispatchers.Main) {
        if (destroyed.get()) return@withContext false
        val waiter = CompletableDeferred<Boolean>()
        loadDeferred = waiter
        lastMainFrameError = null
        pageReady = false
        webView.loadUrl(url)
        val result = withTimeoutOrNull(timeoutMs) { waiter.await() }
        if (loadDeferred === waiter) loadDeferred = null
        result ?: false
    }

    fun lastError(): String? = lastMainFrameError

    private fun ensureHelper(attempt: Int = 0, onDone: (Boolean) -> Unit) {
        if (destroyed.get()) {
            onDone(false)
            return
        }
        val script = "(function(){ if (window.__mp) return 'ok'; " + helperJs + "; return window.__mp ? 'ok' : 'fail'; })()"
        runCatching {
            webView.evaluateJavascript(script) { raw ->
                val ok = raw != null && raw.contains("ok")
                if (ok) {
                    onDone(true)
                } else if (attempt < 6 && !destroyed.get()) {
                    handler.postDelayed({ ensureHelper(attempt + 1, onDone) }, 350)
                } else {
                    onDone(false)
                }
            }
        }.onFailure { onDone(false) }
    }

    private suspend fun injectHelper(): Boolean = withContext(Dispatchers.Main) {
        for (attempt in 0 until 6) {
            if (destroyed.get()) return@withContext false
            val raw = runCatching {
                evalRaw("(function(){ if (window.__mp) return 'ok'; " + helperJs + "; return window.__mp ? 'ok' : 'fail'; })()")
            }.getOrNull()
            if (raw != null && raw.contains("ok")) return@withContext true
            delay(350)
        }
        false
    }

    private suspend fun evalRaw(script: String): String? = withContext(Dispatchers.Main) {
        if (destroyed.get()) return@withContext null
        suspendCancellableCoroutine { cont ->
            try {
                webView.evaluateJavascript(script) { value ->
                    if (cont.isActive) cont.resume(value)
                }
            } catch (t: Throwable) {
                if (cont.isActive) cont.resume(null)
            }
        }
    }

    private fun decodeJsonString(raw: String?): String? {
        if (raw == null || raw == "null" || raw == "undefined") return null
        return runCatching {
            val value = JSONTokener(raw).nextValue()
            if (value is String) value else raw
        }.getOrNull()
    }

    /**
     * 调用注入脚本里的函数体，函数体内可直接使用 __mp。
     * 例如 call("function(){ return __mp.editorReady(); }")
     */
    suspend fun call(body: String, retries: Int = 1): JSONObject {
        var lastError = ""
        for (attempt in 0..retries) {
            val script = "(function(){ try { var __f = (${body}); var __v = __f(); return JSON.stringify({ ok: true, v: __v === undefined ? null : __v }); } catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack || e) }); } })()"
            val raw = evalRaw(script)
            val decoded = decodeJsonString(raw)
            if (decoded != null) {
                val outer = runCatching { JSONObject(decoded) }.getOrNull()
                if (outer != null) {
                    if (outer.optBoolean("ok")) {
                        return outer.optJSONObject("v") ?: JSONObject()
                    }
                    lastError = outer.optString("error")
                    val helperMissing = lastError.contains("__mp") || lastError.contains("Cannot read properties of undefined")
                    if (attempt < retries && helperMissing) {
                        injectHelper()
                        continue
                    }
                }
            }
            if (attempt < retries) {
                injectHelper()
                delay(200)
            }
        }
        throw WebEvalException(lastError.ifBlank { "页面脚本执行失败" })
    }

    suspend fun callBool(body: String): Boolean {
        val script = "(function(){ try { var __f = (${body}); return JSON.stringify({ ok: true, v: __f() ? true : false }); } catch (e) { return JSON.stringify({ ok: false, error: String(e) }); } })()"
        val decoded = decodeJsonString(evalRaw(script)) ?: return false
        val outer = runCatching { JSONObject(decoded) }.getOrNull() ?: return false
        return outer.optBoolean("ok") && outer.optBoolean("v")
    }

    /** 直接执行一段脚本并返回 WebView 回调的原始 JSON 字符串，供插件 evaluate 步骤使用 */
    suspend fun evalRawScript(script: String): String? = evalRaw(script)

    data class ChooserOutcome(
        val delivered: Boolean,
        val click: JSONObject,
    )

    /**
     * 设置待交付给页面的文件 URI，执行触发脚本并等待 onShowFileChooser 被触发。
     */
    suspend fun uploadWithChooser(
        uri: Uri,
        trigger: suspend () -> JSONObject,
        chooserTimeoutMs: Long = 12_000L,
    ): ChooserOutcome {
        pendingFileUri = uri
        val signal = CompletableDeferred<Boolean>()
        chooserSignal = signal
        try {
            val click = trigger()
            if (!click.optBoolean("clicked")) return ChooserOutcome(false, click)
            val delivered = withTimeoutOrNull(chooserTimeoutMs) { signal.await() } ?: false
            return ChooserOutcome(delivered, click)
        } finally {
            if (chooserSignal === signal) chooserSignal = null
            if (pendingFileUri == uri) pendingFileUri = null
        }
    }

    suspend fun scrollToBottom() {
        runCatching { call("function(){ return __mp.scrollBottom(); }") }
    }

    fun detachFromParent() {
        runCatching { (webView.parent as? ViewGroup)?.removeView(webView) }
    }

    fun destroy() {
        if (!destroyed.compareAndSet(false, true)) return
        loadDeferred?.let { if (!it.isCompleted) it.complete(false) }
        chooserSignal?.let { if (!it.isCompleted) it.complete(false) }
        pendingFileUri = null
        runCatching { handler.removeCallbacksAndMessages(null) }
        detachFromParent()
        runCatching { webView.stopLoading() }
        runCatching { webView.webChromeClient = null }
        runCatching { webView.webViewClient = WebViewClient() }
        runCatching { webView.destroy() }
    }

    companion object {
        /** 强制桌面布局宽度：平台创作者后台和登录页按桌面 1280px 渲染，WebView 总览缩放适配屏幕 */
        private const val VIEWPORT_SCRIPT = """
(function(){
  var W = 'width=1280';
  function patch() {
    var m = document.querySelector('meta[name="viewport"]');
    if (!m) return false;
    if (m.getAttribute('content') !== W) m.setAttribute('content', W);
    return true;
  }
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (patch() || tries >= 120) clearInterval(timer);
  }, 25);
  try {
    var mo = new MutationObserver(function () {
      if (patch()) { mo.disconnect(); clearInterval(timer); }
    });
    if (document.documentElement) mo.observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('DOMContentLoaded', function () {
      mo.disconnect();
      if (!patch()) {
        var n = document.createElement('meta');
        n.setAttribute('name', 'viewport');
        n.setAttribute('content', W);
        (document.head || document.documentElement).appendChild(n);
      }
      clearInterval(timer);
    });
  } catch (e) {}
})();
"""
    }
}
