package com.remoteandroidtv.companion

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * TV-side screen of the companion. Built entirely from framework views so the
 * APK has no AndroidX/AppCompat dependency. Dark, TV-safe (D-pad focusable
 * buttons with a visible focus ring).
 */
class MainActivity : Activity() {

    private lateinit var content: LinearLayout
    private val handler = Handler(Looper.getMainLooper())
    private val liveUpdaters = ArrayList<() -> Unit>()
    private var lastPairingKey: String? = null
    private var cooldownShown = false
    private var resumed = false

    private val refreshRunnable = Runnable { render() }

    private val listener: () -> Unit = { scheduleRefresh() }

    private val ticker = object : Runnable {
        override fun run() {
            if (!resumed) return
            val snapshot = CompanionRuntime.engine.pairingSnapshot()
            val key = snapshot?.let { "${it.code}|${it.clientName}|${it.expiresAt}|${it.attemptsRemaining}" }
            if (key != lastPairingKey || (key == null && cooldownShown && CompanionRuntime.engine.cooldownRemainingMs() <= 0L)) {
                scheduleRefresh()
            } else {
                for (updater in liveUpdaters) updater()
            }
            handler.postDelayed(this, 500L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = BG
        window.navigationBarColor = BG

        val root = FrameLayout(this).apply { setBackgroundColor(BG) }
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(BG)
            overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
        }
        val width = minOf(resources.displayMetrics.widthPixels, dp(960))
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(24), dp(20), dp(36))
        }
        scroll.addView(content, FrameLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL))
        root.addView(scroll, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)

        CompanionRuntime.addListener(listener)
        render()
        ensureServiceRunning()
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        render()
        handler.removeCallbacks(ticker)
        handler.post(ticker)
    }

    override fun onPause() {
        resumed = false
        handler.removeCallbacks(ticker)
        handler.removeCallbacks(refreshRunnable)
        super.onPause()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        CompanionRuntime.removeListener(listener)
        super.onDestroy()
    }

    private fun scheduleRefresh() {
        if (!resumed) return
        handler.removeCallbacks(refreshRunnable)
        handler.postDelayed(refreshRunnable, 60L)
    }

    private fun ensureServiceRunning() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            // Optional: without it the foreground service still runs, only the
            // notification drawer entry is hidden on Android 13+.
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
        }
        try {
            startForegroundService(Intent(this, CompanionService::class.java))
        } catch (t: Throwable) {
            Toast.makeText(this, "Could not start the companion service: ${t.message}", Toast.LENGTH_LONG).show()
        }
    }

    // ------------------------------------------------------------------- UI

    private fun render() {
        content.removeAllViews()
        liveUpdaters.clear()

        val running = CompanionRuntime.serverRunning
        val port = CompanionRuntime.serverPort
        val addresses = CompanionRuntime.localAddresses()
        val error = CompanionRuntime.lastError

        // Header -------------------------------------------------------------
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(4), 0, dp(4), dp(18))
        }
        header.addView(tv("REMOTE ANDROID TV", 13f, ACCENT, bold = true))
        header.addView(tv("TV companion", 30f, TEXT, bold = true).apply { setPadding(0, dp(4), 0, 0) })
        val statusText = when {
            running && CompanionRuntime.nsdRegistered && addresses.isNotEmpty() ->
                "Running · ${addresses.joinToString(", ") { "$it:$port" }}"
            running && CompanionRuntime.nsdRegistered -> "Running on port $port · discoverable on this network"
            running -> "Running on port $port · advertising on the network…"
            else -> "Not running"
        }
        header.addView(tv(statusText, 14f, if (running) OK else MUTED).apply { setPadding(0, dp(8), 0, 0) })
        if (running && CompanionRuntime.nsdRegistered) {
            header.addView(
                tv("mDNS “${CompanionRuntime.nsdName ?: "RemoteTV"}” · _remotetv._tcp", 12.5f, MUTED)
                    .apply { setPadding(0, dp(4), 0, 0) },
            )
        }
        if (error != null) {
            header.addView(tv("Service error: $error", 13f, DANGER).apply { setPadding(0, dp(6), 0, 0) })
        }
        content.addView(header)

        // Accessibility ------------------------------------------------------
        val a11yEnabled = TvAccessibilityService.instance != null
        val a11yCard = card()
        a11yCard.addView(sectionTitle("Accessibility service"))
        a11yCard.addView(pill(if (a11yEnabled) "Enabled · ${CommandExecutor.engineName()}" else "Not enabled", if (a11yEnabled) OK else WARN))
        a11yCard.addView(
            bodyText(
                if (a11yEnabled) {
                    "D-pad, OK, Back, Home, Recents, text entry, Enter and screen lock are handled through Accessibility. The service only acts when your phone sends a command — it does not collect or store what is on screen."
                } else {
                    "Android doesn't let third-party apps inject D-pad key events into other apps. Enable this companion's Accessibility service so it can move focus, press OK, go Back/Home, type into text fields and lock the screen. Until then, only volume, media and voice keys work."
                },
            ),
        )
        a11yCard.addView(
            actionButton(if (a11yEnabled) "Accessibility settings" else "Enable Accessibility service", primary = !a11yEnabled) {
                try {
                    startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                } catch (t: Throwable) {
                    Toast.makeText(this, "Open Settings → Accessibility to enable the service.", Toast.LENGTH_LONG).show()
                }
            }.withTop(dp(14)),
        )
        content.addView(a11yCard)

        // Pairing ------------------------------------------------------------
        val pairing = CompanionRuntime.engine.pairingSnapshot()
        cooldownShown = false
        val pairCard = card()
        pairCard.addView(sectionTitle("Pair Your Device"))
        if (pairing != null) {
            pairCard.addView(tv("Enter this code on your phone", 18f, TEXT, bold = true).apply { setPadding(0, dp(12), 0, 0) })
            val codeView = TextView(this).apply {
                text = pairing.code.chunked(3).joinToString("  ")
                setTextColor(TEXT)
                typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
                gravity = Gravity.CENTER_HORIZONTAL
                includeFontPadding = false
                setPadding(0, dp(10), 0, dp(10))
                setAutoSizeTextTypeUniformWithConfiguration(30, 58, 2, TypedValue.COMPLEX_UNIT_SP)
            }
            pairCard.addView(codeView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            val meta = tv("", 14.5f, MUTED).apply { gravity = Gravity.CENTER_HORIZONTAL }
            pairCard.addView(meta, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            pairCard.addView(
                tv("Requested by ${pairing.clientName.ifBlank { "Unknown device" }}", 13f, MUTED)
                    .apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, dp(6), 0, 0) },
            )
            val update = {
                val remaining = pairing.expiresAt - System.currentTimeMillis()
                meta.text = if (remaining > 0) {
                    val attempts = if (pairing.attemptsRemaining == 1) "1 attempt" else "${pairing.attemptsRemaining} attempts"
                    "Expires in ${formatDuration(remaining)} · $attempts remaining"
                } else {
                    "This code has expired"
                }
            }
            liveUpdaters.add(update)
            update()
            pairCard.addView(actionButton("Cancel pairing", danger = true) { CompanionRuntime.engine.cancelPairingFromTv() }.withTop(dp(16)))
        } else {
            pairCard.addView(bodyText("No active pairing request.").withTop(0))
            pairCard.addView(
                bodyText(
                    "On your phone, open REMOTE ANDROID TV, tap CONNECT on this TV, then type the 6-digit code shown here. " +
                        "Codes are valid for 2 minutes and lock after $MAX_ATTEMPTS incorrect attempts. " +
                        "The code is only ever displayed on this screen and is never sent over the network.",
                ),
            )
            val cooldown = CompanionRuntime.engine.cooldownRemainingMs()
            if (cooldown > 0) {
                cooldownShown = true
                val cd = tv("", 14f, WARN, bold = true)
                pairCard.addView(cd.withTop(dp(10)))
                val update = {
                    val left = CompanionRuntime.engine.cooldownRemainingMs()
                    cd.text = if (left > 0) "Too many incorrect attempts · new codes blocked for ${formatDuration(left)}"
                    else "You can request a new code on your phone now."
                }
                liveUpdaters.add(update)
                update()
            }
        }
        content.addView(pairCard)
        lastPairingKey = pairing?.let { "${it.code}|${it.clientName}|${it.expiresAt}|${it.attemptsRemaining}" }

        // Paired devices -----------------------------------------------------
        val list = CompanionRuntime.clients.list()
        val connected = CompanionRuntime.engine.connectedClientIds()
        val devicesCard = card()
        val titleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        titleRow.addView(sectionTitle("Paired devices"), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        titleRow.addView(pill(if (list.size == 1) "1 paired" else "${list.size} paired", MUTED))
        devicesCard.addView(titleRow)
        if (list.isEmpty()) {
            devicesCard.addView(bodyText("No phones paired yet.").withTop(4))
        } else {
            for (client in list) {
                val item = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(0, dp(16), 0, 0)
                }
                item.addView(tv(client.name.ifBlank { "Unknown device" }, 17f, TEXT, bold = true))
                val online = connected.contains(client.clientId)
                item.addView(
                    tv(
                        "Paired ${formatDate(client.pairedAt)} · ${if (online) "connected now" else "not connected"}",
                        13f,
                        if (online) OK else MUTED,
                    ).apply { setPadding(0, dp(3), 0, 0) },
                )
                item.addView(
                    actionButton("Revoke", danger = true) { confirmRevoke(client.clientId, client.name.ifBlank { "this phone" }) }
                        .withTop(dp(10)),
                )
                devicesCard.addView(item)
            }
            devicesCard.addView(actionButton("Revoke all", danger = true) { confirmRevoke(null, null) }.withTop(dp(18)))
        }
        content.addView(devicesCard)

        // Honest limits ------------------------------------------------------
        val limitsCard = card()
        limitsCard.addView(sectionTitle("What this companion can and can't do"))
        limitsCard.addView(
            bodyText(
                "• Volume and mute use Android's system audio controls.\n" +
                    "• Media keys are dispatched to Android's active media session — whichever player is in front receives them, and the companion can't confirm which app consumed the key.\n" +
                    "• Power locks the screen on Android 9+ through Accessibility. Android does not let third-party apps truly power a TV off or on.\n" +
                    "• Voice opens the TV's assistant or speech recogniser, if one is installed.\n" +
                    "• Menu is not available on Android TV and stays disabled on the remote.\n" +
                    "• D-pad, OK, Back, Home, Recents, text entry and Enter depend on the Accessibility service and on what the current app exposes to Accessibility. On Android 8–10, D-pad moves Accessibility focus — apps that ignore Accessibility focus can't be navigated this way.\n" +
                    "• Nothing is sent to the internet. Pairing tokens are stored only as SHA-256 hashes on this TV.",
            ),
        )
        limitsCard.addView(
            tv(
                "Device ID  ${CompanionRuntime.identity.deviceId}\nCertificate SHA-256\n${formatFingerprint(CompanionRuntime.identity.fingerprint)}",
                11.5f,
                MUTED,
            ).apply {
                setPadding(0, dp(14), 0, 0)
                setTextIsSelectable(true)
                typeface = Typeface.MONOSPACE
            },
        )
        content.addView(limitsCard)
    }

    private fun confirmRevoke(clientId: String?, name: String?) {
        val title = if (clientId == null) "Revoke all pairings?" else "Revoke “$name”?"
        val message = if (clientId == null) {
            "Every paired phone will be disconnected and must pair again with a new code."
        } else {
            "That phone will be disconnected and must pair again with a new code."
        }
        AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton("Revoke") { _, _ ->
                if (clientId == null) CompanionRuntime.engine.revokeAll() else CompanionRuntime.engine.revokeClient(clientId)
                scheduleRefresh()
            }
            .setNegativeButton("Keep", null)
            .show()
    }

    // ------------------------------------------------------------ view utils

    private fun dp(value: Int): Int = Math.round(value * resources.displayMetrics.density)

    private fun tv(text: CharSequence, sizeSp: Float, color: Int, bold: Boolean = false): TextView =
        TextView(this).apply {
            this.text = text
            setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
            setTextColor(color)
            if (bold) setTypeface(typeface, Typeface.BOLD)
            setLineSpacing(0f, 1.2f)
        }

    private fun sectionTitle(text: String): TextView =
        tv(text.uppercase(Locale.US), 12.5f, MUTED, bold = true).apply { letterSpacing = 0.08f }

    private fun bodyText(text: String): TextView =
        tv(text, 14f, MUTED).apply { setPadding(0, dp(8), 0, 0) }

    private fun pill(text: String, color: Int): TextView =
        tv(text, 12.5f, color, bold = true).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(100).toFloat()
                setColor((color and 0x00FFFFFF) or 0x24000000)
            }
            setPadding(dp(11), dp(5), dp(11), dp(5))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                .apply { topMargin = dp(8) }
        }

    private fun card(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(20).toFloat()
            setColor(CARD)
            setStroke(dp(1), 0x1AFFFFFF)
        }
        setPadding(dp(20), dp(20), dp(20), dp(20))
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            .apply { bottomMargin = dp(16) }
    }

    private fun <T : View> T.withTop(margin: Int): T {
        val params = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        params.topMargin = margin
        layoutParams = params
        return this
    }

    private fun blend(from: Int, to: Int, ratio: Float): Int {
        fun channel(shift: Int): Int {
            val a = (from ushr shift) and 0xFF
            val b = (to ushr shift) and 0xFF
            return Math.round(a + (b - a) * ratio) and 0xFF
        }
        return (channel(24) shl 24) or (channel(16) shl 16) or (channel(8) shl 8) or channel(0)
    }

    private fun actionButton(label: String, primary: Boolean = false, danger: Boolean = false, onClick: () -> Unit): Button {
        val button = Button(this)
        val baseColor = when {
            danger -> 0x33FF5C5C
            primary -> ACCENT
            else -> CARD_ALT
        }
        val textColor = when {
            danger -> DANGER
            primary -> Color.WHITE
            else -> TEXT
        }
        fun background(focused: Boolean) = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(12).toFloat()
            setColor(if (focused) blend(baseColor, Color.WHITE, 0.22f) else baseColor)
            if (focused) setStroke(dp(2), Color.WHITE) else setStroke(dp(1), 0x24FFFFFF)
        }
        button.background = background(false)
        button.text = label
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        button.setTextColor(textColor)
        button.isAllCaps = false
        button.typeface = Typeface.DEFAULT_BOLD
        button.stateListAnimator = null
        button.minHeight = dp(48)
        button.minimumHeight = dp(48)
        button.setPadding(dp(18), dp(10), dp(18), dp(10))
        button.isFocusable = true
        button.setOnFocusChangeListener { view, hasFocus -> view.background = background(hasFocus) }
        button.setOnClickListener { onClick() }
        return button
    }

    private fun formatDuration(ms: Long): String {
        val totalSeconds = (ms.coerceAtLeast(0L) + 999L) / 1000L
        return String.format(Locale.US, "%d:%02d", totalSeconds / 60, totalSeconds % 60)
    }

    private fun formatDate(timestamp: Long): String =
        SimpleDateFormat("d MMM yyyy, HH:mm", Locale.getDefault()).format(Date(timestamp))

    companion object {
        private const val BG = 0xFF101114.toInt()
        private const val CARD = 0xFF191B20.toInt()
        private const val CARD_ALT = 0xFF22252B.toInt()
        private const val TEXT = 0xFFFFFFFF.toInt()
        private const val MUTED = 0xFF9297A1.toInt()
        private const val ACCENT = 0xFF4C8DFF.toInt()
        private const val OK = 0xFF34D399.toInt()
        private const val WARN = 0xFFF5A524.toInt()
        private const val DANGER = 0xFFFF5C5C.toInt()
        private const val MAX_ATTEMPTS = TvEngine.MAX_ATTEMPTS
        private const val REQUEST_NOTIFICATIONS = 101
    }
}
