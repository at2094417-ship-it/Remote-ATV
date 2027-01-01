package com.remoteandroidtv.companion

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.view.accessibility.AccessibilityEvent

/**
 * Accessibility service used as the remote-control actuator.
 *
 * Android does not allow third-party apps to inject D-pad key events into other
 * apps (INJECT_EVENTS is a system permission), so navigation is performed with
 * Accessibility instead:
 *
 *  - Android 13+ (API 33+): global D-pad actions (performGlobalAction) with a
 *    fallback to focus navigation when the platform refuses them.
 *  - Android 8–12 (API 26–32): focus navigation through AccessibilityNodeInfo
 *    (focusSearch / ACTION_FOCUS / ACTION_CLICK / ACTION_SET_TEXT).
 *
 * The service never inspects or stores screen content; it only looks up the
 * currently focused node in the instant a command from a paired phone arrives.
 */
class TvAccessibilityService : AccessibilityService() {

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        CompanionRuntime.onAccessibilityChanged()
    }

    override fun onRebind(intent: Intent?) {
        super.onRebind(intent)
        instance = this
        CompanionRuntime.onAccessibilityChanged()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        if (instance === this) instance = null
        CompanionRuntime.onAccessibilityChanged()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        CompanionRuntime.onAccessibilityChanged()
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Events are intentionally not collected or stored.
    }

    override fun onInterrupt() {
        // Nothing to interrupt: commands are one-shot.
    }

    companion object {
        @Volatile
        var instance: TvAccessibilityService? = null
            private set
    }
}
