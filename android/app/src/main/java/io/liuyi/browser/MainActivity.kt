package io.liuyi.browser

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.text.InputType
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView
import org.mozilla.geckoview.WebExtension
import org.mozilla.geckoview.WebResponse
import java.io.File
import java.net.URLEncoder

class MainActivity : AppCompatActivity() {

    private enum class OverlayMode { NONE, SHEET, FULL }
    private enum class PrimaryAction { LIVE_TOGGLE, VS_START, VS_CANCEL, OPEN_PANEL }

    companion object {
        private const val TAG = "LiuyiApp"
        private const val EXT_URI = "resource://android/assets/extension/"
        private const val NATIVE_APP = "liuyi"
        private const val HOME_MOBILE = "https://m.youtube.com"
        private const val HOME_DESKTOP = "https://www.youtube.com"
        private const val PREFS_NAME = "liuyi_app_prefs"
        private const val PREF_DESKTOP_MODE = "desktop_mode"
        private const val PREF_BG_PLAY = "bg_play_enabled"
        private const val PREF_NOTIF_ASKED = "notif_permission_asked"

        @Volatile
        private var sharedRuntime: GeckoRuntime? = null

        /**
         * 反代常用 zstd 压缩流式响应；Gecko 内侧对增量到达的 zstd 分块可能卡住不返回，
         * 表现是扩展后台 fetch 永不 resolve、网关却显示已发送完毕。这里让 Gecko 不再广告 zstd。
         * 具体是否生效看面板里的“N 压缩”，仍是 zstd 说明偏好名没被采纳。
         */
        private fun writeGeckoConfig(context: Context): String {
            val file = File(context.filesDir, "gecko-config.txt")
            val text = "network.http.accept-encoding.secure=\"gzip, deflate, br\"\n" +
                "network.http.accept-encoding=\"gzip, deflate\"\n"
            if (!file.exists() || file.readText() != text) file.writeText(text)
            return file.absolutePath
        }

        fun obtainRuntime(context: Context): GeckoRuntime {
            return sharedRuntime ?: synchronized(this) {
                sharedRuntime ?: GeckoRuntime.create(
                    context.applicationContext,
                    GeckoRuntimeSettings.Builder()
                        .javaScriptEnabled(true)
                        .consoleOutput(true)
                        .remoteDebuggingEnabled(true)
                        .configFilePath(writeGeckoConfig(context))
                        .build()
                ).also { sharedRuntime = it }
            }
        }
    }

    private lateinit var runtime: GeckoRuntime
    private lateinit var youtubeSession: GeckoSession
    private var overlaySession: GeckoSession? = null

    private lateinit var rootContainer: FrameLayout
    private lateinit var mainContentLayout: LinearLayout
    private lateinit var topChrome: LinearLayout
    private lateinit var topDivider: View
    private lateinit var btnBack: TextView
    private lateinit var addressPill: LinearLayout
    private lateinit var viewStatusDot: View
    private lateinit var tvStatus: TextView
    private lateinit var btnPrimaryAction: TextView
    private lateinit var btnPopup: TextView
    private lateinit var btnMore: TextView
    private lateinit var mainGeckoView: GeckoView

    private lateinit var overlayScrim: FrameLayout
    private lateinit var overlayCard: LinearLayout
    private lateinit var overlayDragHandle: View
    private lateinit var tvOverlayTitle: TextView
    private lateinit var btnOverlaySettings: TextView
    private lateinit var btnCloseOverlay: TextView
    private lateinit var overlayGeckoView: GeckoView

    private var nativePort: WebExtension.Port? = null
    private var optionsUrl: String = ""
    private var popupUrl: String = ""
    private var currentYoutubeUrl: String = HOME_MOBILE
    private var currentVideoTitle: String = ""
    private var latestCaption: String = ""

    private var desktopMode: Boolean = false
    private var bgPlayEnabled: Boolean = true
    private var isFullScreen: Boolean = false
    private var canGoBackMain: Boolean = false
    private var onWatchPage: Boolean = false
    private var liveRunning: Boolean = false
    private var videoSubsWorking: Boolean = false
    private var sessionDetachedForBg: Boolean = false
    private var isInBackground: Boolean = false

    private var overlayMode: OverlayMode = OverlayMode.NONE
    private var primaryAction: PrimaryAction = PrimaryAction.LIVE_TOGGLE
    private var lastSystemTopInset: Int = 0
    private var lastBottomInset: Int = 0

    private var pendingFilePrompt: Pair<GeckoSession.PromptDelegate.FilePrompt, GeckoResult<GeckoSession.PromptDelegate.PromptResponse>>? = null
    private var pendingSaveBytes: ByteArray? = null

    private val filePickerLauncher = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        val pending = pendingFilePrompt ?: return@registerForActivityResult
        pendingFilePrompt = null
        val (prompt, result) = pending
        if (uri == null) {
            result.complete(prompt.dismiss())
            return@registerForActivityResult
        }
        try {
            val fileUri = copyContentUriToCache(uri)
            result.complete(prompt.confirm(this, fileUri))
        } catch (err: Throwable) {
            Log.e(TAG, "File picker copy failed", err)
            Toast.makeText(this, "读取文件失败: ${err.message}", Toast.LENGTH_LONG).show()
            result.complete(prompt.dismiss())
        }
    }

    private val saveDocumentLauncher = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri: Uri? ->
        val bytes = pendingSaveBytes
        pendingSaveBytes = null
        if (uri == null || bytes == null) return@registerForActivityResult
        try {
            contentResolver.openOutputStream(uri)?.use { out ->
                out.write(bytes)
                out.flush()
            } ?: error("无法写入目标路径")
            Toast.makeText(this, "文件已保存", Toast.LENGTH_SHORT).show()
        } catch (err: Throwable) {
            Log.e(TAG, "Save document failed", err)
            Toast.makeText(this, "导出保存失败: ${err.message}", Toast.LENGTH_LONG).show()
        }
    }

    private val notifPermissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
        syncKeepAliveService(goingBackground = isInBackground)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(R.layout.activity_main)

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        desktopMode = prefs.getBoolean(PREF_DESKTOP_MODE, false)
        bgPlayEnabled = prefs.getBoolean(PREF_BG_PLAY, true)
        currentYoutubeUrl = if (desktopMode) HOME_DESKTOP else HOME_MOBILE

        rootContainer = findViewById(R.id.rootContainer)
        mainContentLayout = findViewById(R.id.mainContentLayout)
        topChrome = findViewById(R.id.topChrome)
        topDivider = findViewById(R.id.topDivider)
        btnBack = findViewById(R.id.btnBack)
        addressPill = findViewById(R.id.addressPill)
        viewStatusDot = findViewById(R.id.viewStatusDot)
        tvStatus = findViewById(R.id.tvStatus)
        btnPrimaryAction = findViewById(R.id.btnPrimaryAction)
        btnPopup = findViewById(R.id.btnPopup)
        btnMore = findViewById(R.id.btnMore)
        mainGeckoView = findViewById(R.id.mainGeckoView)

        overlayScrim = findViewById(R.id.overlayScrim)
        overlayCard = findViewById(R.id.overlayCard)
        overlayDragHandle = findViewById(R.id.overlayDragHandle)
        tvOverlayTitle = findViewById(R.id.tvOverlayTitle)
        btnOverlaySettings = findViewById(R.id.btnOverlaySettings)
        btnCloseOverlay = findViewById(R.id.btnCloseOverlay)
        overlayGeckoView = findViewById(R.id.overlayGeckoView)

        updateBackButtonState()
        setStatusDotColor("#6E7684")
        setupSystemBarsAndInsets()

        KeepAliveService.onStopRequested = {
            runOnUiThread {
                nativePort?.postMessage(JSONObject().put("action", "stopAll"))
                liveRunning = false
                videoSubsWorking = false
                updateKeepScreenOn()
            }
        }

        runtime = obtainRuntime(this)
        youtubeSession = createConfiguredSession(isMainYouTube = true)
        youtubeSession.open(runtime)
        mainGeckoView.setSession(youtubeSession)
        youtubeSession.setActive(true)
        runtime.webExtensionController.setTabActive(youtubeSession, true)

        bindToolbarActions()
        bindBackNavigation()
        installBuiltInExtension()

        val initialTarget = extractUrlFromIntent(intent) ?: currentYoutubeUrl
        currentYoutubeUrl = initialTarget
        youtubeSession.loadUri(initialTarget)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val sharedUrl = extractUrlFromIntent(intent) ?: return
        if (overlayMode != OverlayMode.NONE) closeOverlay()
        currentYoutubeUrl = sharedUrl
        youtubeSession.loadUri(sharedUrl)
        Toast.makeText(this, "已在流译中打开链接", Toast.LENGTH_SHORT).show()
    }

    override fun onStart() {
        super.onStart()
        isInBackground = false
        if (sessionDetachedForBg) {
            sessionDetachedForBg = false
            mainGeckoView.setSession(youtubeSession)
            youtubeSession.setActive(true)
            runtime.webExtensionController.setTabActive(youtubeSession, true)
        }
        syncKeepAliveService(goingBackground = false)
        nativePort?.postMessage(JSONObject().put("action", "queryStatus"))
    }

    override fun onPause() {
        if (!isChangingConfigurations && !isFinishing && shouldRunKeepAlive(goingBackground = true)) {
            syncKeepAliveService(goingBackground = true)
        }
        super.onPause()
    }

    override fun onStop() {
        if (!isChangingConfigurations && !isFinishing) {
            isInBackground = true
            if (shouldRunKeepAlive(goingBackground = true)) {
                // 切后台前解绑 SurfaceView，避免宿主视图销毁连带暂停 GeckoSession 媒体与音频流
                mainGeckoView.releaseSession()
                youtubeSession.setActive(true)
                sessionDetachedForBg = true
                syncKeepAliveService(goingBackground = true)
            }
        }
        super.onStop()
    }

    override fun onDestroy() {
        if (KeepAliveService.onStopRequested != null && isFinishing) {
            KeepAliveService.onStopRequested = null
            KeepAliveService.stop(this)
        }
        overlayGeckoView.releaseSession()
        overlaySession?.close()
        if (!sessionDetachedForBg) {
            mainGeckoView.releaseSession()
        }
        youtubeSession.close()
        super.onDestroy()
    }

    private fun setupSystemBarsAndInsets() {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { _, windowInsets ->
            val bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val bottomInset = maxOf(bars.bottom, ime.bottom)
            lastSystemTopInset = bars.top
            lastBottomInset = bottomInset

            if (isFullScreen) {
                mainContentLayout.setPadding(0, 0, 0, 0)
            } else {
                mainContentLayout.setPadding(bars.left, bars.top, bars.right, bottomInset)
            }
            overlayScrim.setPadding(bars.left, bars.top, bars.right, bottomInset)
            updateOverlayCardGeometry()
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(rootContainer)
    }

    private fun updateOverlayCardGeometry() {
        if (overlayMode == OverlayMode.NONE) return
        val lp = overlayCard.layoutParams as FrameLayout.LayoutParams
        if (overlayMode == OverlayMode.SHEET) {
            val totalH = rootContainer.height.takeIf { it > 0 } ?: resources.displayMetrics.heightPixels
            val availH = (totalH - lastSystemTopInset - lastBottomInset).coerceAtLeast(dp(320))
            val isLandscape = resources.configuration.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE
            val ratio = if (isLandscape) 0.86f else 0.66f
            lp.height = (availH * ratio).toInt().coerceAtMost(availH)
            lp.gravity = Gravity.BOTTOM
            overlayCard.setBackgroundResource(R.drawable.bg_sheet_top)
            overlayDragHandle.visibility = View.VISIBLE
            btnOverlaySettings.visibility = if (optionsUrl.isNotEmpty()) View.VISIBLE else View.GONE
            btnCloseOverlay.text = "收起 ✕"
        } else {
            lp.height = ViewGroup.LayoutParams.MATCH_PARENT
            lp.gravity = Gravity.FILL
            overlayCard.setBackgroundColor(Color.parseColor("#121418"))
            overlayDragHandle.visibility = View.GONE
            btnOverlaySettings.visibility = View.GONE
            btnCloseOverlay.text = "返回视频 ✕"
        }
        overlayCard.layoutParams = lp
    }

    private fun bindToolbarActions() {
        btnBack.setOnClickListener {
            if (canGoBackMain) youtubeSession.goBack()
        }

        addressPill.setOnClickListener {
            showAddressDialog()
        }

        btnPrimaryAction.setOnClickListener {
            val port = nativePort
            if (port == null) {
                Toast.makeText(this, "流译扩展正在初始化，请稍候", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            when (primaryAction) {
                PrimaryAction.LIVE_TOGGLE -> {
                    maybeRequestNotificationPermissionOnce()
                    port.postMessage(JSONObject().put("action", "toggleLive"))
                }
                PrimaryAction.VS_START -> {
                    maybeRequestNotificationPermissionOnce()
                    port.postMessage(JSONObject().put("action", "startVideoSubs").put("force", false))
                }
                PrimaryAction.VS_CANCEL -> {
                    port.postMessage(JSONObject().put("action", "cancelVideoSubs"))
                }
                PrimaryAction.OPEN_PANEL -> {
                    openPopupSheet()
                }
            }
        }

        btnPopup.setOnClickListener {
            if (overlayMode == OverlayMode.SHEET) closeOverlay() else openPopupSheet()
        }

        btnMore.setOnClickListener { anchor ->
            showMoreMenu(anchor)
        }

        overlayScrim.setOnClickListener {
            if (overlayMode == OverlayMode.SHEET) closeOverlay()
        }
        overlayCard.setOnClickListener { /* 消费卡片内部点击，避免冒泡关闭抽屉 */ }

        btnOverlaySettings.setOnClickListener {
            if (optionsUrl.isNotEmpty()) openOverlay(optionsUrl, "流译设置", OverlayMode.FULL)
        }

        btnCloseOverlay.setOnClickListener {
            closeOverlay()
        }
    }

    private fun openPopupSheet() {
        if (popupUrl.isEmpty()) {
            Toast.makeText(this, "流译扩展尚未就绪", Toast.LENGTH_SHORT).show()
            return
        }
        openOverlay(popupUrl, "流译快捷面板", OverlayMode.SHEET)
    }

    private fun showMoreMenu(anchor: View) {
        val popup = PopupMenu(this, anchor)
        popup.menu.apply {
            add(0, 1, 1, "流译完整设置")
            add(0, 2, 2, "翻译选中词 / 剪贴板")
            add(0, 3, 3, "刷新当前页面")
            add(0, 4, 4, if (bgPlayEnabled) "✓ 后台防暂停保活（已开启）" else "后台防暂停保活（已关闭）")
            add(0, 5, 5, if (desktopMode) "切换为手机版网页" else "切换为桌面版网页")
            add(0, 6, 6, "返回 YouTube 首页")
            add(0, 7, 7, "真机与字幕轨诊断…")
        }
        popup.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> {
                    if (optionsUrl.isNotEmpty()) openOverlay(optionsUrl, "流译设置", OverlayMode.FULL)
                    else Toast.makeText(this, "流译扩展尚未就绪", Toast.LENGTH_SHORT).show()
                }
                2 -> triggerTranslateSelectionOrClipboard()
                3 -> youtubeSession.reload()
                4 -> toggleBackgroundPlay()
                5 -> toggleUserAgentMode()
                6 -> {
                    val home = if (desktopMode) HOME_DESKTOP else HOME_MOBILE
                    currentYoutubeUrl = home
                    youtubeSession.loadUri(home)
                }
                7 -> showDiagnoseMenu()
            }
            true
        }
        popup.show()
    }

    private fun triggerTranslateSelectionOrClipboard() {
        val port = nativePort
        if (port == null) {
            Toast.makeText(this, "流译扩展尚未就绪", Toast.LENGTH_SHORT).show()
            return
        }
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clipText = cm.primaryClip
            ?.takeIf { it.itemCount > 0 }
            ?.getItemAt(0)
            ?.coerceToText(this)
            ?.toString()
            ?.trim()
            .orEmpty()
        // 若剪贴板不是纯网址，则作为无选区时的备选文本传给内容脚本（页面有选区时优先选区？不：我们让页面有选区优先选区，这里仅在需要时提供）
        val fallback = if (clipText.startsWith("http://") || clipText.startsWith("https://")) "" else clipText
        port.postMessage(
            JSONObject()
                .put("action", "translateText")
                .put("text", fallback)
        )
    }

    private fun toggleBackgroundPlay() {
        bgPlayEnabled = !bgPlayEnabled
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(PREF_BG_PLAY, bgPlayEnabled)
            .apply()
        nativePort?.postMessage(
            JSONObject()
                .put("action", "setBgPlay")
                .put("enabled", bgPlayEnabled)
        )
        syncKeepAliveService(goingBackground = false)
        Toast.makeText(
            this,
            if (bgPlayEnabled) "已开启后台与锁屏防暂停保活" else "已关闭后台防暂停保活",
            Toast.LENGTH_SHORT
        ).show()
    }

    private fun toggleUserAgentMode() {
        desktopMode = !desktopMode
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(PREF_DESKTOP_MODE, desktopMode)
            .apply()
        youtubeSession.settings.userAgentMode = if (desktopMode) {
            GeckoSessionSettings.USER_AGENT_MODE_DESKTOP
        } else {
            GeckoSessionSettings.USER_AGENT_MODE_MOBILE
        }
        val target = convertYoutubeHost(currentYoutubeUrl, desktopMode)
        currentYoutubeUrl = target
        youtubeSession.loadUri(target)
        Toast.makeText(
            this,
            if (desktopMode) "已切换为桌面版网页" else "已切换为手机版网页",
            Toast.LENGTH_SHORT
        ).show()
    }

    private fun showAddressDialog() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(currentYoutubeUrl)
            hint = "粘贴 YouTube 链接、视频 ID 或搜索词"
            setSingleLine(true)
            selectAll()
        }
        val container = FrameLayout(this).apply {
            setPadding(dp(20), dp(10), dp(20), 0)
            addView(input)
        }
        AlertDialog.Builder(this)
            .setTitle("跳转网址或搜索")
            .setView(container)
            .setPositiveButton("前往") { _, _ ->
                val raw = input.text?.toString()?.trim().orEmpty()
                if (raw.isNotEmpty()) {
                    val target = resolveUserInputToUrl(raw)
                    currentYoutubeUrl = target
                    youtubeSession.loadUri(target)
                }
            }
            .setNeutralButton("复制当前链接") { _, _ ->
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("youtube-url", currentYoutubeUrl))
                Toast.makeText(this, "已复制当前链接", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun resolveUserInputToUrl(raw: String): String {
        val host = if (desktopMode) "https://www.youtube.com" else "https://m.youtube.com"
        if (Regex("^[A-Za-z0-9_-]{11}$").matches(raw)) {
            return "$host/watch?v=$raw"
        }
        extractFirstHttpUrl(raw)?.let { return normalizeYoutubeUrl(it) }
        if (raw.startsWith("youtube.com/") || raw.startsWith("m.youtube.com/") || raw.startsWith("www.youtube.com/") || raw.startsWith("youtu.be/")) {
            return normalizeYoutubeUrl("https://$raw")
        }
        val q = URLEncoder.encode(raw, "UTF-8")
        return "$host/results?search_query=$q"
    }

    private fun extractUrlFromIntent(intent: Intent?): String? {
        if (intent == null) return null
        when (intent.action) {
            Intent.ACTION_VIEW -> {
                val data = intent.dataString?.trim()
                if (!data.isNullOrEmpty() && (data.startsWith("https://") || data.startsWith("http://"))) {
                    return normalizeYoutubeUrl(data)
                }
            }
            Intent.ACTION_SEND -> {
                val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
                extractFirstHttpUrl(text)?.let { return normalizeYoutubeUrl(it) }
            }
        }
        return null
    }

    private fun extractFirstHttpUrl(text: String): String? {
        return Regex("https?://[^\\s\"'<>]+").find(text)?.value
    }

    private fun normalizeYoutubeUrl(url: String): String {
        val parsed = runCatching { Uri.parse(url) }.getOrNull() ?: return url
        if (parsed.host.equals("youtu.be", ignoreCase = true)) {
            val id = parsed.pathSegments.firstOrNull()
            if (!id.isNullOrBlank()) {
                val base = if (desktopMode) HOME_DESKTOP else HOME_MOBILE
                return "$base/watch?v=$id"
            }
        }
        return url
    }

    private fun convertYoutubeHost(url: String, toDesktop: Boolean): String {
        if (!url.contains("youtube.com")) return if (toDesktop) HOME_DESKTOP else HOME_MOBILE
        return if (toDesktop) {
            url.replaceFirst("https://m.youtube.com", "https://www.youtube.com")
        } else {
            url.replaceFirst("https://www.youtube.com", "https://m.youtube.com")
        }
    }

    private fun bindBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    isFullScreen -> youtubeSession.exitFullScreen()
                    overlayMode != OverlayMode.NONE -> closeOverlay()
                    canGoBackMain -> youtubeSession.goBack()
                    else -> {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            }
        })
    }

    private fun installBuiltInExtension() {
        val portDelegate = object : WebExtension.PortDelegate {
            override fun onPortMessage(message: Any, port: WebExtension.Port) {
                val json = when (message) {
                    is JSONObject -> message
                    is String -> runCatching { JSONObject(message) }.getOrNull()
                    else -> null
                } ?: return
                runOnUiThread { handleExtensionMessage(json) }
            }

            override fun onDisconnect(port: WebExtension.Port) {
                if (nativePort === port) nativePort = null
                runOnUiThread {
                    setStatusDotColor("#C77700")
                    tvStatus.text = "扩展通信重连中…"
                }
            }
        }

        val messageDelegate = object : WebExtension.MessageDelegate {
            override fun onConnect(port: WebExtension.Port) {
                nativePort = port
                port.setDelegate(portDelegate)
                port.postMessage(JSONObject().put("action", "setBgPlay").put("enabled", bgPlayEnabled))
            }
        }

        runtime.webExtensionController
            .installBuiltIn(EXT_URI)
            .accept(
                { ext ->
                    if (ext == null) return@accept
                    ext.setMessageDelegate(messageDelegate, NATIVE_APP)
                    ext.setTabDelegate(object : WebExtension.TabDelegate {
                        override fun onNewTab(
                            source: WebExtension,
                            createDetails: WebExtension.CreateTabDetails
                        ): GeckoResult<GeckoSession>? {
                            val uri = createDetails.url ?: return GeckoResult.fromValue(null)
                            val session = createConfiguredSession(isMainYouTube = false)
                            runOnUiThread {
                                attachOverlaySession(
                                    session,
                                    if (uri.contains("options.html")) "流译设置" else "流译页面",
                                    OverlayMode.FULL
                                )
                            }
                            return GeckoResult.fromValue(session)
                        }

                        override fun onOpenOptionsPage(source: WebExtension) {
                            val target = optionsUrl.ifEmpty { source.metaData.optionsPageUrl ?: return }
                            runOnUiThread { openOverlay(target, "流译设置", OverlayMode.FULL) }
                        }
                    })
                    runtime.webExtensionController.setTabActive(youtubeSession, true)
                },
                { err ->
                    Log.e(TAG, "Failed to install built-in extension", err)
                    runOnUiThread {
                        setStatusDotColor("#D93025")
                        tvStatus.text = "扩展加载失败: ${err?.message ?: err}"
                    }
                }
            )
    }

    private fun handleExtensionMessage(json: JSONObject) {
        when (json.optString("type")) {
            "ready" -> {
                optionsUrl = json.optString("optionsUrl", optionsUrl)
                popupUrl = json.optString("popupUrl", popupUrl)
                val statusObj = json.optJSONObject("status")
                if (statusObj != null) {
                    renderLiveStatus(statusObj)
                } else {
                    setStatusDotColor("#6E7684")
                    tvStatus.text = "流译已就绪 · 打开直播或视频即可开始"
                }
            }
            "status" -> {
                val tabUrl = json.optString("tabUrl", "")
                if (tabUrl.startsWith("https://")) currentYoutubeUrl = tabUrl
                json.optJSONObject("status")?.let { renderLiveStatus(it) }
            }
            "saveFile" -> {
                val filename = json.optString("filename", "liuyi-export.json")
                val content = json.optString("content", "")
                pendingSaveBytes = content.toByteArray(Charsets.UTF_8)
                saveDocumentLauncher.launch(filename)
            }
            "actionResult" -> {
                if (!json.optBoolean("ok", true)) {
                    val err = json.optString("error", "操作未完成")
                    Toast.makeText(this, err, Toast.LENGTH_SHORT).show()
                }
            }
            "diagnoseResult" -> {
                showDiagnoseDialog(json)
            }
            "sampleApplied" -> {
                val ok = json.optBoolean("ok", false)
                val msg = if (ok) "测试字幕已注入画面底部，可点全屏验证" else json.optString("error", "请先进入视频观看页")
                Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun renderLiveStatus(status: JSONObject) {
        onWatchPage = status.optBoolean("onWatchPage", false)
        val phase = status.optString("phase", "idle")
        val conn = status.optString("conn", "")
        val err = status.optString("error", "")
        val level = status.optInt("level", 0)
        val provider = status.optString("liveProvider", "")
        val isLive = status.optBoolean("isLive", false)
        val title = status.optString("title", "").trim()
        if (title.isNotEmpty()) currentVideoTitle = title
        latestCaption = status.optString("latestCaption", "").trim()

        val videoObj = status.optJSONObject("video")
        val vsPhase = videoObj?.optString("phase", "idle") ?: "idle"
        val vsDone = videoObj?.optInt("done", 0) ?: 0
        val vsTotal = videoObj?.optInt("total", 0) ?: 0
        val vsPct = videoObj?.optInt("overallProgress", if (vsTotal > 0) (vsDone * 100 / vsTotal) else 0) ?: 0
        val vsCachedComplete = videoObj?.optBoolean("cachedComplete", false) ?: false

        val activeLive = phase == "starting" || phase == "running"
        val activeVs = vsPhase in setOf("reading", "downloading", "transcribing", "translating")

        if (activeLive != liveRunning || activeVs != videoSubsWorking) {
            liveRunning = activeLive
            videoSubsWorking = activeVs
            updateKeepScreenOn()
        }
        syncKeepAliveService(goingBackground = isInBackground)

        // 主按钮智能切换：直播间优先实时音频翻译；点播视频优先整片字幕翻译
        when {
            activeLive -> {
                primaryAction = PrimaryAction.LIVE_TOGGLE
                btnPrimaryAction.text = if (phase == "starting") "取消" else "停止"
                btnPrimaryAction.setBackgroundResource(R.drawable.bg_btn_green)
            }
            onWatchPage && !isLive -> {
                when {
                    activeVs -> {
                        primaryAction = PrimaryAction.VS_CANCEL
                        btnPrimaryAction.text = if (vsPct > 0) "取消 $vsPct%" else "取消字幕"
                        btnPrimaryAction.setBackgroundResource(R.drawable.bg_btn_amber)
                    }
                    vsPhase == "ready" -> {
                        primaryAction = PrimaryAction.OPEN_PANEL
                        btnPrimaryAction.text = "字幕✓"
                        btnPrimaryAction.setBackgroundResource(R.drawable.bg_btn_blue)
                    }
                    else -> {
                        primaryAction = PrimaryAction.VS_START
                        btnPrimaryAction.text = if (vsCachedComplete) "载入字幕" else "译字幕"
                        btnPrimaryAction.setBackgroundResource(R.drawable.bg_btn_blue)
                    }
                }
            }
            onWatchPage && isLive -> {
                primaryAction = PrimaryAction.LIVE_TOGGLE
                btnPrimaryAction.text = "直播译"
                btnPrimaryAction.setBackgroundResource(R.drawable.bg_btn_red)
            }
            else -> {
                primaryAction = PrimaryAction.OPEN_PANEL
                btnPrimaryAction.text = "直播译"
                btnPrimaryAction.setBackgroundResource(R.drawable.bg_btn_red)
            }
        }

        // 顶栏胶囊圆点颜色与单行摘要
        when {
            err.isNotEmpty() -> {
                setStatusDotColor("#EA4335")
                tvStatus.text = err
            }
            activeLive -> {
                setStatusDotColor(if (conn == "ready") "#34A853" else "#FBBC04")
                val connLabel = when (conn) {
                    "ready" -> "翻译中"
                    "connecting" -> "连接中"
                    "reconnecting" -> "重连中"
                    "rotating" -> "轮换连接"
                    else -> "启动中"
                }
                val provName = if (provider == "qwen") "千问" else "Gemini"
                tvStatus.text = "$connLabel · $provName · 电平 $level%"
            }
            activeVs -> {
                setStatusDotColor("#FBBC04")
                tvStatus.text = if (vsPct > 0) "视频翻译 $vsPct% · 边看边译" else "正在读取原文字幕…"
            }
            vsPhase == "error" -> {
                setStatusDotColor("#EA4335")
                tvStatus.text = videoObj?.optString("error", "字幕翻译出错").orEmpty()
            }
            vsPhase == "ready" -> {
                setStatusDotColor("#4285F4")
                tvStatus.text = title.ifEmpty { "双语字幕已就绪" }
            }
            onWatchPage -> {
                setStatusDotColor(if (isLive) "#EA4335" else "#6E7684")
                tvStatus.text = title.ifEmpty { currentYoutubeUrl.removePrefix("https://") }
            }
            else -> {
                setStatusDotColor("#6E7684")
                tvStatus.text = currentYoutubeUrl.removePrefix("https://")
            }
        }
    }

    private fun shouldRunKeepAlive(goingBackground: Boolean): Boolean {
        if (liveRunning || videoSubsWorking) return true
        return goingBackground && bgPlayEnabled && onWatchPage
    }

    private fun syncKeepAliveService(goingBackground: Boolean) {
        if (!shouldRunKeepAlive(goingBackground)) {
            KeepAliveService.stop(this)
            return
        }
        val title = when {
            liveRunning -> "流译 · 直播实时翻译中"
            videoSubsWorking -> "流译 · 视频字幕翻译中"
            else -> "流译 · 后台播放保活中"
        }
        val subtitle = when {
            latestCaption.isNotEmpty() -> latestCaption
            currentVideoTitle.isNotEmpty() -> currentVideoTitle
            else -> "点击返回流译查看画面与字幕"
        }
        KeepAliveService.startOrUpdate(
            context = this,
            title = title,
            subtitle = subtitle,
            canStopTask = liveRunning || videoSubsWorking
        )
    }

    private fun maybeRequestNotificationPermissionOnce() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        ) return
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (prefs.getBoolean(PREF_NOTIF_ASKED, false)) return
        prefs.edit().putBoolean(PREF_NOTIF_ASKED, true).apply()
        notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun setStatusDotColor(hex: String) {
        val bg = viewStatusDot.background
        if (bg is GradientDrawable) {
            bg.mutate()
            bg.setColor(Color.parseColor(hex))
        }
    }

    private fun updateBackButtonState() {
        btnBack.isEnabled = canGoBackMain
        btnBack.alpha = if (canGoBackMain) 1.0f else 0.38f
    }

    private fun showDiagnoseMenu() {
        val port = nativePort
        if (port == null) {
            Toast.makeText(this, "流译扩展尚未就绪", Toast.LENGTH_SHORT).show()
            return
        }
        val items = arrayOf(
            "注入测试字幕（免填 Key 测竖屏与全屏底部对齐）",
            "快速诊断（播放器容器 / 全屏状态 / 音频轨）",
            "完整诊断（含 YouTube timedtext 字幕轨读取实测）"
        )
        AlertDialog.Builder(this)
            .setTitle("真机与字幕轨诊断")
            .setItems(items) { _, which ->
                if (which == 0) {
                    port.postMessage(JSONObject().put("action", "diagnose").put("sampleCaption", true))
                } else {
                    Toast.makeText(this, "正在采集诊断信息…", Toast.LENGTH_SHORT).show()
                    port.postMessage(
                        JSONObject()
                            .put("action", "diagnose")
                            .put("probeCaptions", which == 2)
                    )
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun showDiagnoseDialog(result: JSONObject) {
        val pretty = runCatching { result.toString(2) }.getOrElse { result.toString() }
        AlertDialog.Builder(this)
            .setTitle("诊断报告")
            .setMessage(pretty)
            .setPositiveButton("复制报告") { _, _ ->
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("liuyi-diagnose", pretty))
                Toast.makeText(this, "已复制到剪贴板", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("关闭", null)
            .show()
    }

    private fun openOverlay(url: String, title: String, mode: OverlayMode) {
        val session = createConfiguredSession(isMainYouTube = false)
        session.open(runtime)
        attachOverlaySession(session, title, mode)
        session.loadUri(url)
    }

    private fun attachOverlaySession(session: GeckoSession, title: String, mode: OverlayMode) {
        overlaySession?.close()
        overlaySession = session
        overlayMode = mode
        overlayGeckoView.releaseSession()
        overlayGeckoView.setSession(session)
        tvOverlayTitle.text = title
        overlayScrim.visibility = View.VISIBLE
        updateOverlayCardGeometry()
        ViewCompat.requestApplyInsets(rootContainer)
        // 保持底层 YouTube 标签页为扩展视角的 active tab，确保 popup.html 始终绑定当前视频
        runtime.webExtensionController.setTabActive(youtubeSession, true)
    }

    private fun closeOverlay() {
        overlayMode = OverlayMode.NONE
        overlayGeckoView.releaseSession()
        overlaySession?.close()
        overlaySession = null
        overlayScrim.visibility = View.GONE
        runtime.webExtensionController.setTabActive(youtubeSession, true)
        nativePort?.postMessage(JSONObject().put("action", "queryStatus"))
    }

    private fun createConfiguredSession(isMainYouTube: Boolean): GeckoSession {
        val settings = GeckoSessionSettings.Builder()
            .useTrackingProtection(false)
            .userAgentMode(
                if (isMainYouTube && desktopMode) GeckoSessionSettings.USER_AGENT_MODE_DESKTOP
                else GeckoSessionSettings.USER_AGENT_MODE_MOBILE
            )
            .build()

        val session = GeckoSession(settings)

        session.contentDelegate = object : GeckoSession.ContentDelegate {
            override fun onFullScreen(s: GeckoSession, fullScreen: Boolean) {
                if (!isMainYouTube) return
                runOnUiThread { applyFullScreenState(fullScreen) }
            }

            override fun onTitleChange(s: GeckoSession, title: String?) {
                if (!isMainYouTube || title.isNullOrBlank()) return
                val cleaned = title.replace(Regex("\\s*-\\s*YouTube$", RegexOption.IGNORE_CASE), "").trim()
                if (cleaned.isNotEmpty() && !cleaned.equals("YouTube", ignoreCase = true)) {
                    currentVideoTitle = cleaned
                }
            }

            override fun onCloseRequest(s: GeckoSession) {
                if (!isMainYouTube && s === overlaySession) {
                    runOnUiThread { closeOverlay() }
                }
            }

            override fun onExternalResponse(s: GeckoSession, response: WebResponse) {
                val stream = response.body ?: return
                Thread {
                    runCatching {
                        val bytes = stream.use { it.readBytes() }
                        val disposition = response.headers["Content-Disposition"]
                            ?: response.headers["content-disposition"].orEmpty()
                        val nameFromHeader = Regex("filename=\"?([^\";]+)\"?")
                            .find(disposition)?.groupValues?.getOrNull(1)
                        val fallbackName = Uri.parse(response.uri).lastPathSegment
                            ?.takeIf { it.isNotBlank() } ?: "liuyi-download.json"
                        val filename = nameFromHeader ?: fallbackName
                        runOnUiThread {
                            pendingSaveBytes = bytes
                            saveDocumentLauncher.launch(filename)
                        }
                    }.onFailure { err ->
                        Log.w(TAG, "External download failed", err)
                    }
                }.start()
            }
        }

        session.navigationDelegate = object : GeckoSession.NavigationDelegate {
            override fun onLocationChange(
                s: GeckoSession,
                url: String?,
                perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>,
                hasUserGesture: Boolean
            ) {
                if (!isMainYouTube || url.isNullOrBlank()) return
                if (url.startsWith("https://") || url.startsWith("http://")) {
                    currentYoutubeUrl = url
                    if (!liveRunning && !videoSubsWorking && !onWatchPage) {
                        runOnUiThread { tvStatus.text = url.removePrefix("https://") }
                    }
                }
            }

            override fun onCanGoBack(s: GeckoSession, canGoBack: Boolean) {
                if (!isMainYouTube) return
                canGoBackMain = canGoBack
                runOnUiThread { updateBackButtonState() }
            }

            override fun onLoadRequest(
                s: GeckoSession,
                request: GeckoSession.NavigationDelegate.LoadRequest
            ): GeckoResult<AllowOrDeny>? {
                val uri = request.uri
                if (uri.startsWith("intent:") || uri.startsWith("vnd.youtube:")) {
                    return GeckoResult.fromValue(AllowOrDeny.DENY)
                }
                return GeckoResult.fromValue(AllowOrDeny.ALLOW)
            }

            override fun onNewSession(s: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                val popup = createConfiguredSession(isMainYouTube = false)
                runOnUiThread {
                    attachOverlaySession(popup, "网页窗口", OverlayMode.FULL)
                }
                return GeckoResult.fromValue(popup)
            }
        }

        session.permissionDelegate = object : GeckoSession.PermissionDelegate {
            override fun onContentPermissionRequest(
                s: GeckoSession,
                perm: GeckoSession.PermissionDelegate.ContentPermission
            ): GeckoResult<Int>? {
                val allowed = when (perm.permission) {
                    GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE,
                    GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_AUDIBLE,
                    GeckoSession.PermissionDelegate.PERMISSION_MEDIA_KEY_SYSTEM_ACCESS ->
                        GeckoSession.PermissionDelegate.ContentPermission.VALUE_ALLOW
                    else -> GeckoSession.PermissionDelegate.ContentPermission.VALUE_DENY
                }
                return GeckoResult.fromValue(allowed)
            }
        }

        session.promptDelegate = createPromptDelegate()
        return session
    }

    private fun applyFullScreenState(fullScreen: Boolean) {
        isFullScreen = fullScreen
        if (fullScreen && overlayMode != OverlayMode.NONE) {
            closeOverlay()
        }
        updateKeepScreenOn()
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (fullScreen) {
            topChrome.visibility = View.GONE
            topDivider.visibility = View.GONE
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            controller.show(WindowInsetsCompat.Type.systemBars())
            topChrome.visibility = View.VISIBLE
            topDivider.visibility = View.VISIBLE
        }
        ViewCompat.requestApplyInsets(rootContainer)
    }

    private fun updateKeepScreenOn() {
        if (isFullScreen || liveRunning || videoSubsWorking) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun createPromptDelegate(): GeckoSession.PromptDelegate {
        return object : GeckoSession.PromptDelegate {
            override fun onAlertPrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.AlertPrompt
            ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse> {
                val res = GeckoResult<GeckoSession.PromptDelegate.PromptResponse>()
                runOnUiThread {
                    AlertDialog.Builder(this@MainActivity)
                        .setTitle(prompt.title ?: "提示")
                        .setMessage(prompt.message ?: "")
                        .setPositiveButton("确定") { _, _ -> res.complete(prompt.dismiss()) }
                        .setOnCancelListener { res.complete(prompt.dismiss()) }
                        .show()
                }
                return res
            }

            override fun onButtonPrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.ButtonPrompt
            ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse> {
                val res = GeckoResult<GeckoSession.PromptDelegate.PromptResponse>()
                runOnUiThread {
                    AlertDialog.Builder(this@MainActivity)
                        .setTitle(prompt.title ?: "确认")
                        .setMessage(prompt.message ?: "")
                        .setPositiveButton("确定") { _, _ ->
                            res.complete(prompt.confirm(GeckoSession.PromptDelegate.ButtonPrompt.Type.POSITIVE))
                        }
                        .setNegativeButton("取消") { _, _ ->
                            res.complete(prompt.confirm(GeckoSession.PromptDelegate.ButtonPrompt.Type.NEGATIVE))
                        }
                        .setOnCancelListener { res.complete(prompt.dismiss()) }
                        .show()
                }
                return res
            }

            override fun onChoicePrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.ChoicePrompt
            ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse> {
                val res = GeckoResult<GeckoSession.PromptDelegate.PromptResponse>()
                val selectable = mutableListOf<GeckoSession.PromptDelegate.ChoicePrompt.Choice>()
                val labels = mutableListOf<String>()

                fun collect(items: Array<GeckoSession.PromptDelegate.ChoicePrompt.Choice>, prefix: String = "") {
                    for (item in items) {
                        val sub = item.items
                        if (sub != null && sub.isNotEmpty()) {
                            collect(sub, "${item.label} · ")
                        } else if (!item.separator) {
                            selectable.add(item)
                            labels.add(prefix + item.label)
                        }
                    }
                }
                collect(prompt.choices)

                val checked = selectable.indexOfFirst { it.selected }
                runOnUiThread {
                    AlertDialog.Builder(this@MainActivity)
                        .setTitle(prompt.title ?: "请选择")
                        .setSingleChoiceItems(labels.toTypedArray(), checked) { dialog, which ->
                            val chosen = selectable.getOrNull(which)
                            if (chosen != null && !chosen.disabled) {
                                res.complete(prompt.confirm(chosen))
                            } else {
                                res.complete(prompt.dismiss())
                            }
                            dialog.dismiss()
                        }
                        .setNegativeButton("取消") { _, _ -> res.complete(prompt.dismiss()) }
                        .setOnCancelListener { res.complete(prompt.dismiss()) }
                        .show()
                }
                return res
            }

            override fun onFilePrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.FilePrompt
            ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse> {
                val res = GeckoResult<GeckoSession.PromptDelegate.PromptResponse>()
                pendingFilePrompt?.let { (oldPrompt, oldRes) -> oldRes.complete(oldPrompt.dismiss()) }
                pendingFilePrompt = prompt to res
                val mimeTypes = prompt.mimeTypes?.takeIf { it.isNotEmpty() } ?: arrayOf("*/*")
                runOnUiThread {
                    filePickerLauncher.launch(mimeTypes)
                }
                return res
            }
        }
    }

    private fun copyContentUriToCache(uri: Uri): Uri {
        var displayName = "import_${System.currentTimeMillis()}.json"
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val raw = c.getString(0)
                if (!raw.isNullOrBlank()) displayName = raw.replace(Regex("[^A-Za-z0-9._-]"), "_")
            }
        }
        val outFile = File(cacheDir, displayName)
        contentResolver.openInputStream(uri)?.use { input ->
            outFile.outputStream().use { output -> input.copyTo(output) }
        } ?: error("无法打开所选文件")
        return Uri.fromFile(outFile)
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }
}
