package io.liuyi.browser

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.text.InputType
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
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
import kotlin.math.max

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
         * GeckoRuntimeSettings.configFilePath 只识别 YAML（顶层键 prefs:）。
         * 移除 zstd，避免部分网关/CDN 的 zstd 流式响应与 Gecko 解码缓冲冲突导致请求挂起。
         */
        private fun writeGeckoConfig(context: Context): String {
            File(context.filesDir, "gecko-config.txt").delete()
            val file = File(context.filesDir, "gecko-config.yaml")
            val text = "prefs:\n" +
                "  network.http.accept-encoding.secure: \"gzip, deflate, br\"\n" +
                "  network.http.accept-encoding: \"gzip, deflate\"\n"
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
    private lateinit var mainGeckoView: GeckoView
    private lateinit var bottomDockWrap: LinearLayout
    private lateinit var dockProgressBar: View
    private lateinit var btnBack: ImageView
    private lateinit var addressPill: LinearLayout
    private lateinit var viewStatusDot: View
    private lateinit var tvStatus: TextView
    private lateinit var btnPrimaryAction: LinearLayout
    private lateinit var ivPrimaryIcon: ImageView
    private lateinit var tvPrimaryText: TextView
    private lateinit var btnPopup: ImageView
    private lateinit var btnMore: ImageView

    private lateinit var overlayScrim: FrameLayout
    private lateinit var overlayCard: LinearLayout
    private lateinit var overlayHeaderArea: LinearLayout
    private lateinit var overlayDragHandle: View
    private lateinit var tvOverlayTitle: TextView
    private lateinit var btnOverlaySettings: TextView
    private lateinit var btnCloseOverlay: ImageView
    private lateinit var overlayGeckoView: GeckoView

    private lateinit var actionSheetScrim: FrameLayout
    private lateinit var actionSheetCard: LinearLayout
    private var actionSheetShown: Boolean = false

    private var nativePort: WebExtension.Port? = null
    private var optionsUrl: String = ""
    private var popupUrl: String = ""
    private var currentYoutubeUrl: String = HOME_MOBILE
    private var currentVideoTitle: String = ""
    private var latestCaption: String = ""

    private var desktopMode: Boolean = false
    private var bgPlayEnabled: Boolean = true
    private var isFullScreen: Boolean = false
    private var isImeVisible: Boolean = false
    private var canGoBackMain: Boolean = false
    private var onWatchPage: Boolean = false
    private var liveRunning: Boolean = false
    private var videoSubsWorking: Boolean = false
    private var statusHasError: Boolean = false
    private var lastDockProgressPct: Int = 0
    private var sessionDetachedForBg: Boolean = false
    private var isInBackground: Boolean = false

    private var overlayMode: OverlayMode = OverlayMode.NONE
    private var overlayClosing: Boolean = false
    private var primaryAction: PrimaryAction = PrimaryAction.LIVE_TOGGLE
    private var lastSystemTopInset: Int = 0
    private var lastBottomInset: Int = 0

    private var pendingFilePrompt: Pair<GeckoSession.PromptDelegate.FilePrompt, GeckoResult<GeckoSession.PromptDelegate.PromptResponse>>? = null
    private var pendingSaveBytes: ByteArray? = null

    private val interpolator = DecelerateInterpolator(1.6f)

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
        mainGeckoView = findViewById(R.id.mainGeckoView)
        bottomDockWrap = findViewById(R.id.bottomDockWrap)
        dockProgressBar = findViewById(R.id.dockProgressBar)
        btnBack = findViewById(R.id.btnBack)
        addressPill = findViewById(R.id.addressPill)
        viewStatusDot = findViewById(R.id.viewStatusDot)
        tvStatus = findViewById(R.id.tvStatus)
        btnPrimaryAction = findViewById(R.id.btnPrimaryAction)
        ivPrimaryIcon = findViewById(R.id.ivPrimaryIcon)
        tvPrimaryText = findViewById(R.id.tvPrimaryText)
        btnPopup = findViewById(R.id.btnPopup)
        btnMore = findViewById(R.id.btnMore)

        overlayScrim = findViewById(R.id.overlayScrim)
        overlayCard = findViewById(R.id.overlayCard)
        overlayHeaderArea = findViewById(R.id.overlayHeaderArea)
        overlayDragHandle = findViewById(R.id.overlayDragHandle)
        tvOverlayTitle = findViewById(R.id.tvOverlayTitle)
        btnOverlaySettings = findViewById(R.id.btnOverlaySettings)
        btnCloseOverlay = findViewById(R.id.btnCloseOverlay)
        overlayGeckoView = findViewById(R.id.overlayGeckoView)

        actionSheetScrim = findViewById(R.id.actionSheetScrim)
        actionSheetCard = findViewById(R.id.actionSheetCard)

        updateBackButtonState()
        setStatusDotColor("#64748B")
        setupSystemBarsAndInsets()
        setupOverlayDragGesture()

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
        hideActionSheet(immediate = true)
        if (overlayMode != OverlayMode.NONE) closeOverlay(immediate = true)
        currentYoutubeUrl = sharedUrl
        youtubeSession.loadUri(sharedUrl)
        Toast.makeText(this, "已在流译中打开视频", Toast.LENGTH_SHORT).show()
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
            isImeVisible = ime.bottom > bars.bottom + dp(40)

            if (isFullScreen) {
                mainContentLayout.setPadding(0, 0, 0, 0)
            } else {
                mainContentLayout.setPadding(bars.left, bars.top, bars.right, bottomInset)
            }
            overlayScrim.setPadding(bars.left, bars.top, bars.right, bottomInset)
            actionSheetScrim.setPadding(bars.left, bars.top, bars.right, bottomInset)
            updateBottomDockVisibility()
            updateOverlayCardGeometry()
            updateDockProgressWidth()
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(rootContainer)
    }

    private fun updateBottomDockVisibility() {
        // 全屏观看或在网页内打字弹出软键盘时自动收起底栏，不挡网页输入框
        val hideDock = isFullScreen || (isImeVisible && overlayMode == OverlayMode.NONE && !actionSheetShown)
        bottomDockWrap.visibility = if (hideDock) View.GONE else View.VISIBLE
    }

    private fun updateOverlayCardGeometry() {
        if (overlayMode == OverlayMode.NONE) return
        val lp = overlayCard.layoutParams as FrameLayout.LayoutParams
        if (overlayMode == OverlayMode.SHEET) {
            val totalH = rootContainer.height.takeIf { it > 0 } ?: resources.displayMetrics.heightPixels
            val availH = (totalH - lastSystemTopInset - lastBottomInset).coerceAtLeast(dp(340))
            val isLandscape = resources.configuration.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE
            val ratio = if (isLandscape) 0.88f else 0.68f
            lp.height = (availH * ratio).toInt().coerceAtMost(availH)
            lp.gravity = Gravity.BOTTOM
            overlayCard.setBackgroundResource(R.drawable.bg_sheet_top)
            overlayDragHandle.visibility = View.VISIBLE
            btnOverlaySettings.visibility = if (optionsUrl.isNotEmpty()) View.VISIBLE else View.GONE
        } else {
            lp.height = ViewGroup.LayoutParams.MATCH_PARENT
            lp.gravity = Gravity.FILL
            overlayCard.setBackgroundColor(Color.parseColor("#12141B"))
            overlayDragHandle.visibility = View.GONE
            btnOverlaySettings.visibility = View.GONE
        }
        overlayCard.layoutParams = lp
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun setupOverlayDragGesture() {
        var downRawY = 0f
        var dragging = false
        val touchSlop = dp(8).toFloat()
        val dismissThreshold = dp(88).toFloat()

        overlayHeaderArea.setOnTouchListener { _, event ->
            if (overlayMode != OverlayMode.SHEET || overlayClosing) return@setOnTouchListener false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawY = event.rawY
                    dragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dy = max(0f, event.rawY - downRawY)
                    if (!dragging && dy > touchSlop) dragging = true
                    if (dragging) {
                        overlayCard.translationY = dy
                        val cardH = overlayCard.height.takeIf { it > 0 } ?: dp(420)
                        overlayScrim.alpha = (1f - (dy / cardH) * 0.65f).coerceIn(0.25f, 1f)
                    }
                    dragging
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (!dragging) return@setOnTouchListener false
                    val dy = overlayCard.translationY
                    dragging = false
                    if (dy >= dismissThreshold) {
                        closeOverlay()
                    } else {
                        overlayCard.animate().translationY(0f).setDuration(180).setInterpolator(interpolator).start()
                        overlayScrim.animate().alpha(1f).setDuration(180).start()
                    }
                    true
                }
                else -> false
            }
        }
    }

    private fun bindToolbarActions() {
        btnBack.setOnClickListener {
            if (canGoBackMain) youtubeSession.goBack()
        }

        addressPill.setOnClickListener {
            showAddressSheet()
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
            if (overlayMode == OverlayMode.SHEET && !overlayClosing) closeOverlay() else openPopupSheet()
        }

        btnMore.setOnClickListener {
            showQuickActionSheet()
        }

        overlayScrim.setOnClickListener {
            if (overlayMode == OverlayMode.SHEET) closeOverlay()
        }
        overlayCard.setOnClickListener { /* 消费卡片内部点击 */ }

        btnOverlaySettings.setOnClickListener {
            if (optionsUrl.isNotEmpty()) openOverlay(optionsUrl, "流译设置", OverlayMode.FULL)
        }

        btnCloseOverlay.setOnClickListener {
            closeOverlay()
        }

        actionSheetScrim.setOnClickListener {
            hideActionSheet()
        }
        actionSheetCard.setOnClickListener { /* 消费卡片点击 */ }
    }

    private fun openPopupSheet() {
        if (popupUrl.isEmpty()) {
            Toast.makeText(this, "流译扩展尚未就绪", Toast.LENGTH_SHORT).show()
            return
        }
        hideActionSheet(immediate = true)
        openOverlay(popupUrl, "流译控制台", OverlayMode.SHEET)
    }

    // ---------- 原生现代暗黑底部面板：快捷操作 & 智能搜索跳转 ----------

    private fun presentActionSheet(buildContent: (LinearLayout) -> Unit) {
        hideKeyboard(actionSheetCard)
        actionSheetCard.removeAllViews()
        val handle = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(36), dp(4)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                bottomMargin = dp(14)
            }
            setBackgroundResource(R.drawable.bg_handle_pill)
        }
        actionSheetCard.addView(handle)
        buildContent(actionSheetCard)

        actionSheetShown = true
        updateBottomDockVisibility()
        actionSheetScrim.animate().cancel()
        actionSheetCard.animate().cancel()
        actionSheetScrim.alpha = 0f
        actionSheetScrim.visibility = View.VISIBLE
        actionSheetCard.translationY = dp(160).toFloat()
        actionSheetScrim.animate().alpha(1f).setDuration(180).start()
        actionSheetCard.animate().translationY(0f).setDuration(220).setInterpolator(interpolator).start()
    }

    private fun hideActionSheet(immediate: Boolean = false) {
        if (!actionSheetShown && actionSheetScrim.visibility != View.VISIBLE) return
        actionSheetShown = false
        hideKeyboard(actionSheetCard)
        updateBottomDockVisibility()
        actionSheetScrim.animate().cancel()
        actionSheetCard.animate().cancel()
        if (immediate) {
            actionSheetScrim.visibility = View.GONE
            actionSheetCard.removeAllViews()
            return
        }
        val slideDist = (actionSheetCard.height.takeIf { it > 0 } ?: dp(240)).toFloat()
        actionSheetScrim.animate().alpha(0f).setDuration(160).start()
        actionSheetCard.animate()
            .translationY(slideDist)
            .setDuration(180)
            .setInterpolator(interpolator)
            .withEndAction {
                if (!actionSheetShown) {
                    actionSheetScrim.visibility = View.GONE
                    actionSheetCard.removeAllViews()
                }
            }
            .start()
    }

    private fun showQuickActionSheet() {
        presentActionSheet { root ->
            val header = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(14)
                }
            }
            val title = TextView(this).apply {
                text = "快捷工具"
                setTextColor(Color.parseColor("#F2F5FA"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
                setTypeface(typeface, Typeface.BOLD)
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            val closeBtn = ImageView(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(30), dp(30))
                setBackgroundResource(R.drawable.bg_icon_btn)
                scaleType = ImageView.ScaleType.CENTER_INSIDE
                setImageResource(R.drawable.ic_close_round)
                setOnClickListener { hideActionSheet() }
            }
            header.addView(title)
            header.addView(closeBtn)
            root.addView(header)

            fun makeGridRow(leftTitle: String, leftSub: String, onLeft: () -> Unit, rightTitle: String, rightSub: String, onRight: () -> Unit): LinearLayout {
                return LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = dp(9)
                    }
                    fun tile(t: String, sub: String, marginEndDp: Int, onClick: () -> Unit): LinearLayout {
                        return LinearLayout(this@MainActivity).apply {
                            orientation = LinearLayout.VERTICAL
                            setBackgroundResource(R.drawable.bg_action_tile)
                            setPadding(dp(14), dp(12), dp(14), dp(12))
                            isClickable = true
                            isFocusable = true
                            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                                marginEnd = dp(marginEndDp)
                            }
                            addView(TextView(this@MainActivity).apply {
                                text = t
                                setTextColor(Color.parseColor("#EEF2FA"))
                                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
                                setTypeface(typeface, Typeface.BOLD)
                            })
                            addView(TextView(this@MainActivity).apply {
                                text = sub
                                setTextColor(Color.parseColor("#8C96AC"))
                                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
                                setPadding(0, dp(2), 0, 0)
                            })
                            setOnClickListener { onClick() }
                        }
                    }
                    addView(tile(leftTitle, leftSub, 9, onLeft))
                    addView(tile(rightTitle, rightSub, 0, onRight))
                }
            }

            root.addView(
                makeGridRow(
                    "跳转链接 / 搜索", "粘贴分享链接或搜词",
                    { hideActionSheet(immediate = true); showAddressSheet() },
                    "划词 / 译剪贴板", "调起选词翻译与朗读",
                    { hideActionSheet(); triggerTranslateSelectionOrClipboard() }
                )
            )
            root.addView(
                makeGridRow(
                    "刷新当前页面", "重新加载视频与字幕",
                    { hideActionSheet(); youtubeSession.reload() },
                    "返回 YouTube 首页", "回到推荐信息流",
                    {
                        hideActionSheet()
                        val home = if (desktopMode) HOME_DESKTOP else HOME_MOBILE
                        currentYoutubeUrl = home
                        currentVideoTitle = ""
                        youtubeSession.loadUri(home)
                    }
                )
            )

            fun makeToggleRow(titleText: String, subText: String, badgeText: () -> String, activeColor: () -> Boolean, onTap: (TextView) -> Unit): LinearLayout {
                return LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setBackgroundResource(R.drawable.bg_action_tile)
                    setPadding(dp(15), dp(12), dp(14), dp(12))
                    isClickable = true
                    isFocusable = true
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = dp(9)
                    }
                    val copy = LinearLayout(this@MainActivity).apply {
                        orientation = LinearLayout.VERTICAL
                        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                        addView(TextView(this@MainActivity).apply {
                            text = titleText
                            setTextColor(Color.parseColor("#EEF2FA"))
                            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
                            setTypeface(typeface, Typeface.BOLD)
                        })
                        addView(TextView(this@MainActivity).apply {
                            text = subText
                            setTextColor(Color.parseColor("#8C96AC"))
                            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
                            setPadding(0, dp(2), 0, 0)
                        })
                    }
                    val pill = TextView(this@MainActivity).apply {
                        setPadding(dp(11), dp(5), dp(11), dp(5))
                        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                        setTypeface(typeface, Typeface.BOLD)
                    }
                    fun paintPill() {
                        val on = activeColor()
                        pill.text = badgeText()
                        pill.setTextColor(Color.parseColor(if (on) "#6EE7B7" else "#C8D1E3"))
                        pill.background = GradientDrawable().apply {
                            cornerRadius = dp(99).toFloat()
                            setColor(Color.parseColor(if (on) "#18362B" else "#282F42"))
                            setStroke(dp(1), Color.parseColor(if (on) "#275B47" else "#364059"))
                        }
                    }
                    paintPill()
                    addView(copy)
                    addView(pill)
                    setOnClickListener {
                        onTap(pill)
                        paintPill()
                    }
                }
            }

            root.addView(
                makeToggleRow(
                    "后台与锁屏继续听",
                    "切出应用或锁屏时保持音频与实时翻译不断流",
                    { if (bgPlayEnabled) "已开启" else "已关闭" },
                    { bgPlayEnabled },
                    { toggleBackgroundPlay(silent = true) }
                )
            )
            root.addView(
                makeToggleRow(
                    "网页视图模式",
                    "手机触屏版含竖屏直播聊天室，桌面版为完整电脑排版",
                    { if (desktopMode) "桌面完整版" else "手机触屏版" },
                    { desktopMode },
                    { hideActionSheet(); toggleUserAgentMode() }
                )
            )

            // 底部主设置入口 + 低调收纳诊断按钮
            val bottomRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    topMargin = dp(4)
                }
            }
            val settingsBtn = TextView(this).apply {
                text = "打开流译完整设置"
                gravity = Gravity.CENTER
                setTextColor(Color.WHITE)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                setTypeface(typeface, Typeface.BOLD)
                setBackgroundResource(R.drawable.bg_btn_blue)
                layoutParams = LinearLayout.LayoutParams(0, dp(44), 1f)
                setOnClickListener {
                    hideActionSheet(immediate = true)
                    if (optionsUrl.isNotEmpty()) openOverlay(optionsUrl, "流译设置", OverlayMode.FULL)
                    else Toast.makeText(this@MainActivity, "流译扩展尚未就绪", Toast.LENGTH_SHORT).show()
                }
            }
            val diagBtn = TextView(this).apply {
                text = "诊断"
                gravity = Gravity.CENTER
                setTextColor(Color.parseColor("#8C96AC"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                setBackgroundResource(R.drawable.bg_btn_dark)
                setPadding(dp(14), 0, dp(14), 0)
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply {
                    marginStart = dp(10)
                }
                setOnClickListener {
                    hideActionSheet(immediate = true)
                    showDiagnoseMenu()
                }
            }
            bottomRow.addView(settingsBtn)
            bottomRow.addView(diagBtn)
            root.addView(bottomRow)
        }
    }

    private fun showAddressSheet() {
        val clipUrl = readClipboardText()?.let { extractFirstHttpUrl(it) }?.let { normalizeYoutubeUrl(it) }
        presentActionSheet { root ->
            val topRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(12)
                }
            }
            val heading = TextView(this).apply {
                text = "搜索或打开视频链接"
                setTextColor(Color.parseColor("#F2F5FA"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
                setTypeface(typeface, Typeface.BOLD)
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            val copyBtn = TextView(this).apply {
                text = "复制当前链接"
                setTextColor(Color.parseColor("#93C5FD"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                setTypeface(typeface, Typeface.BOLD)
                setBackgroundResource(R.drawable.bg_btn_dark)
                setPadding(dp(12), dp(6), dp(12), dp(6))
                setOnClickListener {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("youtube-url", currentYoutubeUrl))
                    Toast.makeText(this@MainActivity, "已复制当前视频链接", Toast.LENGTH_SHORT).show()
                    hideActionSheet()
                }
            }
            topRow.addView(heading)
            topRow.addView(copyBtn)
            root.addView(topRow)

            // 若剪贴板中有别的视频链接，提供一键直达卡片
            if (!clipUrl.isNullOrBlank() && clipUrl != currentYoutubeUrl) {
                val clipCard = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    setBackgroundResource(R.drawable.bg_action_tile)
                    setPadding(dp(14), dp(10), dp(14), dp(10))
                    isClickable = true
                    isFocusable = true
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = dp(12)
                    }
                    addView(TextView(this@MainActivity).apply {
                        text = "一键打开剪贴板中的链接 ›"
                        setTextColor(Color.parseColor("#60A5FA"))
                        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                        setTypeface(typeface, Typeface.BOLD)
                    })
                    addView(TextView(this@MainActivity).apply {
                        text = clipUrl
                        maxLines = 1
                        ellipsize = TextUtils.TruncateAt.END
                        setTextColor(Color.parseColor("#9CA6BA"))
                        setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
                        setPadding(0, dp(2), 0, 0)
                    })
                    setOnClickListener {
                        hideActionSheet()
                        currentYoutubeUrl = clipUrl
                        youtubeSession.loadUri(clipUrl)
                    }
                }
                root.addView(clipCard)
            }

            val inputRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            }
            val input = EditText(this).apply {
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
                imeOptions = EditorInfo.IME_ACTION_GO
                hint = "搜索关键词、粘贴 YouTube 链接或视频 ID"
                setHintTextColor(Color.parseColor("#6E788E"))
                setTextColor(Color.parseColor("#F2F5FA"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                setSingleLine(true)
                setPadding(dp(14), dp(11), dp(14), dp(11))
                background = GradientDrawable().apply {
                    cornerRadius = dp(14).toFloat()
                    setColor(Color.parseColor("#1E2230"))
                    setStroke(dp(1), Color.parseColor("#323A50"))
                }
                layoutParams = LinearLayout.LayoutParams(0, dp(46), 1f)
            }
            val goAction = {
                val raw = input.text?.toString()?.trim().orEmpty()
                if (raw.isNotEmpty()) {
                    val target = resolveUserInputToUrl(raw)
                    hideActionSheet()
                    currentYoutubeUrl = target
                    youtubeSession.loadUri(target)
                }
            }
            input.setOnEditorActionListener { _, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_SEARCH || actionId == EditorInfo.IME_ACTION_DONE) {
                    goAction()
                    true
                } else false
            }
            val goBtn = TextView(this).apply {
                text = "前往"
                gravity = Gravity.CENTER
                setTextColor(Color.WHITE)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                setTypeface(typeface, Typeface.BOLD)
                setBackgroundResource(R.drawable.bg_btn_blue)
                setPadding(dp(18), 0, dp(18), 0)
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(46)).apply {
                    marginStart = dp(9)
                }
                setOnClickListener { goAction() }
            }
            inputRow.addView(input)
            inputRow.addView(goBtn)
            root.addView(inputRow)

            input.postDelayed({
                if (actionSheetShown) {
                    input.requestFocus()
                    val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
                    imm?.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT)
                }
            }, 120)
        }
    }

    private fun hideKeyboard(view: View) {
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.hideSoftInputFromWindow(view.windowToken, 0)
    }

    private fun readClipboardText(): String? {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return null
        return cm.primaryClip
            ?.takeIf { it.itemCount > 0 }
            ?.getItemAt(0)
            ?.coerceToText(this)
            ?.toString()
            ?.trim()
    }

    private fun triggerTranslateSelectionOrClipboard() {
        val port = nativePort
        if (port == null) {
            Toast.makeText(this, "流译扩展尚未就绪", Toast.LENGTH_SHORT).show()
            return
        }
        val clipText = readClipboardText().orEmpty()
        val fallback = if (clipText.startsWith("http://") || clipText.startsWith("https://")) "" else clipText
        port.postMessage(
            JSONObject()
                .put("action", "translateText")
                .put("text", fallback)
        )
    }

    private fun toggleBackgroundPlay(silent: Boolean = false) {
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
        if (!silent) {
            Toast.makeText(
                this,
                if (bgPlayEnabled) "已开启后台与锁屏继续听" else "已关闭后台播放保活",
                Toast.LENGTH_SHORT
            ).show()
        }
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
            if (desktopMode) "已切换为桌面完整版网页" else "已切换为手机触屏版网页",
            Toast.LENGTH_SHORT
        ).show()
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

    private fun friendlyIdleUrlLabel(url: String): String {
        val clean = url.trim()
        if (clean.isEmpty() || clean == HOME_MOBILE || clean == "$HOME_MOBILE/" || clean == HOME_DESKTOP || clean == "$HOME_DESKTOP/") {
            return if (desktopMode) "YouTube 桌面版 · 搜索或粘贴链接" else "YouTube · 搜索或粘贴链接"
        }
        if (clean.contains("/results?")) return "搜索结果 · 点击换词或粘贴链接"
        return currentVideoTitle.ifEmpty {
            clean.removePrefix("https://m.").removePrefix("https://www.").removePrefix("https://")
        }
    }

    private fun bindBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    actionSheetShown -> hideActionSheet()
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
                    setStatusDotColor("#F59E0B")
                    tvStatus.text = "正在重连流译引擎…"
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
                        setStatusDotColor("#EF4444")
                        tvStatus.text = "流译加载失败: ${err?.message ?: err}"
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
                    setStatusDotColor("#64748B")
                    tvStatus.text = friendlyIdleUrlLabel(currentYoutubeUrl)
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

    private fun updateDockProgressWidth() {
        if (lastDockProgressPct <= 0) {
            dockProgressBar.visibility = View.GONE
            return
        }
        dockProgressBar.visibility = View.VISIBLE
        val totalW = bottomDockWrap.width.takeIf { it > 0 } ?: resources.displayMetrics.widthPixels
        val lp = dockProgressBar.layoutParams
        lp.width = (totalW * lastDockProgressPct.coerceIn(4, 100) / 100f).toInt()
        dockProgressBar.layoutParams = lp
    }

    private fun setPrimaryButtonStyle(bgRes: Int, iconRes: Int, label: String) {
        btnPrimaryAction.setBackgroundResource(bgRes)
        ivPrimaryIcon.setImageResource(iconRes)
        tvPrimaryText.text = label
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
        else if (!onWatchPage) currentVideoTitle = ""
        latestCaption = status.optString("latestCaption", "").trim()

        val videoObj = status.optJSONObject("video")
        val vsPhase = videoObj?.optString("phase", "idle") ?: "idle"
        val vsDone = videoObj?.optInt("done", 0) ?: 0
        val vsTotal = videoObj?.optInt("total", 0) ?: 0
        val vsPct = videoObj?.optInt("overallProgress", if (vsTotal > 0) (vsDone * 100 / vsTotal) else 0) ?: 0
        val vsCachedComplete = videoObj?.optBoolean("cachedComplete", false) ?: false

        val activeLive = phase == "starting" || phase == "running"
        val activeVs = vsPhase in setOf("reading", "downloading", "transcribing", "translating")
        statusHasError = err.isNotEmpty() || vsPhase == "error"

        lastDockProgressPct = if (activeVs) vsPct.coerceAtLeast(6) else 0
        updateDockProgressWidth()

        if (activeLive != liveRunning || activeVs != videoSubsWorking) {
            liveRunning = activeLive
            videoSubsWorking = activeVs
            updateKeepScreenOn()
        }
        syncKeepAliveService(goingBackground = isInBackground)

        // 主行动胶囊：按页面类型联动图标、渐变色与紧凑文案
        when {
            activeLive -> {
                primaryAction = PrimaryAction.LIVE_TOGGLE
                setPrimaryButtonStyle(
                    R.drawable.bg_btn_green,
                    R.drawable.ic_stop_square,
                    if (phase == "starting") "取消" else "停止"
                )
            }
            onWatchPage && !isLive -> {
                when {
                    activeVs -> {
                        primaryAction = PrimaryAction.VS_CANCEL
                        setPrimaryButtonStyle(
                            R.drawable.bg_btn_amber,
                            R.drawable.ic_stop_square,
                            if (vsPct > 0) "$vsPct%" else "取消"
                        )
                    }
                    vsPhase == "ready" -> {
                        primaryAction = PrimaryAction.OPEN_PANEL
                        setPrimaryButtonStyle(
                            R.drawable.bg_btn_blue,
                            R.drawable.ic_subtitles_spark,
                            "字幕✓"
                        )
                    }
                    else -> {
                        primaryAction = PrimaryAction.VS_START
                        setPrimaryButtonStyle(
                            R.drawable.bg_btn_blue,
                            R.drawable.ic_subtitles_spark,
                            if (vsCachedComplete) "载入" else "译字幕"
                        )
                    }
                }
            }
            onWatchPage && isLive -> {
                primaryAction = PrimaryAction.LIVE_TOGGLE
                setPrimaryButtonStyle(R.drawable.bg_btn_red, R.drawable.ic_live_wave, "实时译")
            }
            else -> {
                primaryAction = PrimaryAction.OPEN_PANEL
                setPrimaryButtonStyle(R.drawable.bg_btn_dark, R.drawable.ic_sliders, "控制台")
            }
        }

        // 底栏状态胶囊圆点与无噪音单行标题
        when {
            err.isNotEmpty() -> {
                setStatusDotColor("#EF4444")
                tvStatus.text = err
            }
            activeLive -> {
                val netTrace = status.optJSONObject("netTrace")
                setStatusDotColor(if (conn == "ready") "#10B981" else "#F59E0B")
                val connLabel = when {
                    phase == "starting" && netTrace != null -> "正在整理直播背景…"
                    conn == "ready" -> "实时翻译中"
                    conn == "reconnecting" -> "重连中"
                    conn == "rotating" -> "轮换连接"
                    else -> "正在连接…"
                }
                val provName = if (provider == "qwen") "千问" else "Gemini"
                val levelPart = if (conn == "ready" && level > 0) " · 音量 $level%" else ""
                tvStatus.text = if (phase == "starting" && netTrace != null) connLabel else "$connLabel · $provName$levelPart"
            }
            activeVs -> {
                setStatusDotColor("#3B82F6")
                tvStatus.text = if (vsPct > 0) "字幕翻译 $vsPct% · 边看边译" else "正在读取视频字幕…"
            }
            vsPhase == "error" -> {
                setStatusDotColor("#EF4444")
                tvStatus.text = videoObj?.optString("error", "字幕翻译出错").orEmpty()
            }
            vsPhase == "ready" -> {
                setStatusDotColor("#3B82F6")
                tvStatus.text = title.ifEmpty { "双语字幕已就绪" }
            }
            onWatchPage -> {
                setStatusDotColor(if (isLive) "#F43F5E" else "#64748B")
                tvStatus.text = title.ifEmpty { friendlyIdleUrlLabel(currentYoutubeUrl) }
            }
            else -> {
                setStatusDotColor("#64748B")
                tvStatus.text = friendlyIdleUrlLabel(currentYoutubeUrl)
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
        btnBack.alpha = if (canGoBackMain) 1.0f else 0.34f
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
        hideActionSheet(immediate = true)
        val session = createConfiguredSession(isMainYouTube = false)
        session.open(runtime)
        attachOverlaySession(session, title, mode)
        session.loadUri(url)
    }

    private fun attachOverlaySession(session: GeckoSession, title: String, mode: OverlayMode) {
        overlayScrim.animate().cancel()
        overlayCard.animate().cancel()
        overlayClosing = false

        val wasVisible = overlayMode != OverlayMode.NONE && overlayScrim.visibility == View.VISIBLE
        overlaySession?.close()
        overlaySession = session
        overlayMode = mode
        overlayGeckoView.releaseSession()
        overlayGeckoView.setSession(session)
        tvOverlayTitle.text = title
        overlayScrim.visibility = View.VISIBLE
        updateBottomDockVisibility()
        updateOverlayCardGeometry()
        ViewCompat.requestApplyInsets(rootContainer)

        if (!wasVisible) {
            overlayScrim.alpha = 0f
            overlayCard.translationY = dp(if (mode == OverlayMode.SHEET) 240 else 80).toFloat()
            overlayScrim.animate().alpha(1f).setDuration(190).start()
            overlayCard.animate().translationY(0f).setDuration(240).setInterpolator(interpolator).start()
        } else {
            overlayScrim.alpha = 1f
            overlayCard.translationY = 0f
        }

        // 保持底层 YouTube 标签页为扩展视角的 active tab，确保 popup.html 始终绑定当前视频
        runtime.webExtensionController.setTabActive(youtubeSession, true)
    }

    private fun closeOverlay(immediate: Boolean = false) {
        if (overlayMode == OverlayMode.NONE && overlayScrim.visibility != View.VISIBLE) return
        if (overlayClosing && !immediate) return
        hideKeyboard(overlayCard)
        overlayScrim.animate().cancel()
        overlayCard.animate().cancel()

        val finishClose = {
            overlayClosing = false
            overlayMode = OverlayMode.NONE
            overlayCard.translationY = 0f
            overlayScrim.alpha = 1f
            overlayGeckoView.releaseSession()
            overlaySession?.close()
            overlaySession = null
            overlayScrim.visibility = View.GONE
            updateBottomDockVisibility()
            runtime.webExtensionController.setTabActive(youtubeSession, true)
            nativePort?.postMessage(JSONObject().put("action", "queryStatus"))
        }

        if (immediate) {
            finishClose()
            return
        }

        overlayClosing = true
        val dist = (overlayCard.height.takeIf { it > 0 } ?: dp(320)).toFloat()
        overlayScrim.animate().alpha(0f).setDuration(170).start()
        overlayCard.animate()
            .translationY(dist)
            .setDuration(190)
            .setInterpolator(interpolator)
            .withEndAction { if (overlayClosing) finishClose() }
            .start()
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
                    if (!liveRunning && !videoSubsWorking && !statusHasError && onWatchPage) {
                        runOnUiThread { tvStatus.text = cleaned }
                    }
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
                    if (!url.contains("/watch") && !url.contains("/live")) {
                        currentVideoTitle = ""
                    }
                    if (!liveRunning && !videoSubsWorking && !onWatchPage) {
                        runOnUiThread { tvStatus.text = friendlyIdleUrlLabel(url) }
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
        if (fullScreen) {
            hideActionSheet(immediate = true)
            if (overlayMode != OverlayMode.NONE) closeOverlay(immediate = true)
        }
        updateKeepScreenOn()
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (fullScreen) {
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
        updateBottomDockVisibility()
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
