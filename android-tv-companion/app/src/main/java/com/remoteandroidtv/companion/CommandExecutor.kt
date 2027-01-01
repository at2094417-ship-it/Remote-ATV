package com.remoteandroidtv.companion

import android.accessibilityservice.AccessibilityService
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.speech.RecognizerIntent
import android.view.KeyEvent
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject

/**
 * Executes remote-control actions on the TV. Every result is honest about
 * whether the TV actually performed the action or why it could not.
 */
object CommandExecutor {
    data class Result(val ok: Boolean, val code: String? = null, val message: String? = null)

    private fun ok() = Result(true)

    private fun fail(code: String, message: String) = Result(false, code, message)

    private fun accessibilityDisabled() =
        fail("ACCESSIBILITY_DISABLED", "The TV companion's Accessibility service is not enabled on the TV.")

    private fun noWindow() =
        fail("NO_ACCESSIBILITY_WINDOW", "The TV didn't report an active window. Open an app on the TV and try again.")

    /** Name of the navigation strategy currently available, reported to the bridge. */
    fun engineName(): String {
        if (TvAccessibilityService.instance == null) return "unavailable"
        return if (Build.VERSION.SDK_INT >= 33) "accessibility-global" else "accessibility-focus"
    }

    /**
     * The first installed activity that can handle voice input, or null.
     * Declared in <queries> so resolveActivity works on Android 11+.
     */
    fun voiceIntent(context: Context): Intent? {
        val candidates = listOf(
            Intent(Intent.ACTION_ASSIST),
            Intent("android.intent.action.VOICE_COMMAND"),
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM),
            Intent(RecognizerIntent.ACTION_WEB_SEARCH),
        )
        for (intent in candidates) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val resolved = try {
                context.packageManager.resolveActivity(intent, 0)
            } catch (t: Throwable) {
                null
            }
            if (resolved != null) return intent
        }
        return null
    }

    fun isVoiceAvailable(context: Context): Boolean = voiceIntent(context) != null

    fun execute(context: Context, action: String, args: JSONObject?): Result {
        return when (action) {
            "POWER" -> power()
            "UP" -> navigate(AccessibilityService.GLOBAL_ACTION_DPAD_UP, View.FOCUS_UP)
            "DOWN" -> navigate(AccessibilityService.GLOBAL_ACTION_DPAD_DOWN, View.FOCUS_DOWN)
            "LEFT" -> navigate(AccessibilityService.GLOBAL_ACTION_DPAD_LEFT, View.FOCUS_LEFT)
            "RIGHT" -> navigate(AccessibilityService.GLOBAL_ACTION_DPAD_RIGHT, View.FOCUS_RIGHT)
            "OK" -> select()
            "BACK" -> global(AccessibilityService.GLOBAL_ACTION_BACK, "Back isn't available on this screen.")
            "HOME" -> global(AccessibilityService.GLOBAL_ACTION_HOME, "The TV didn't allow going Home.")
            "RECENTS" -> global(AccessibilityService.GLOBAL_ACTION_RECENTS, "Recent apps aren't available on this TV.")
            "MENU" -> fail("UNSUPPORTED", "Opening the TV menu isn't available through Accessibility on Android TV.")
            "VOLUME_UP", "VOLUME_DOWN", "MUTE" -> volume(context, action)
            "PLAY_PAUSE" -> media(context, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
            "PREVIOUS" -> media(context, KeyEvent.KEYCODE_MEDIA_PREVIOUS)
            "NEXT" -> media(context, KeyEvent.KEYCODE_MEDIA_NEXT)
            "REWIND" -> media(context, KeyEvent.KEYCODE_MEDIA_REWIND)
            "FAST_FORWARD" -> media(context, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD)
            "TEXT_INPUT" -> textInput(args)
            "ENTER" -> enter()
            "VOICE" -> voice(context)
            else -> fail("UNSUPPORTED", "Unsupported action: $action")
        }
    }

    // ------------------------------------------------------------ accessibility

    private fun global(action: Int, message: String): Result {
        val service = TvAccessibilityService.instance ?: return accessibilityDisabled()
        return if (service.performGlobalAction(action)) ok() else fail("NAVIGATION_BLOCKED", message)
    }

    private fun power(): Result {
        if (Build.VERSION.SDK_INT < 28) {
            return fail("UNSUPPORTED", "Locking the screen needs Android 9 or newer on the TV.")
        }
        return global(AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN, "The TV didn't allow locking the screen.")
    }

    /**
     * On Android 13+ the platform can inject D-pad navigation as a global
     * action. If it refuses (some OEM builds), fall back to focus navigation.
     */
    private fun navigate(globalAction: Int, direction: Int): Result {
        val service = TvAccessibilityService.instance ?: return accessibilityDisabled()
        if (Build.VERSION.SDK_INT >= 33) {
            if (service.performGlobalAction(globalAction)) return ok()
        }
        return focusMove(service, direction)
    }

    private fun focusMove(service: TvAccessibilityService, direction: Int): Result {
        val root = service.rootInActiveWindow ?: return noWindow()
        val focused = findFocus(root)
        if (focused == null) {
            val first = findFirstFocusable(root)
                ?: return fail("NAVIGATION_BLOCKED", "Nothing on this screen can receive focus.")
            return if (first.performAction(AccessibilityNodeInfo.ACTION_FOCUS)) ok()
            else fail("NAVIGATION_BLOCKED", "Nothing on this screen can receive focus.")
        }
        val target = focused.focusSearch(direction)
            ?: return fail("NAVIGATION_BLOCKED", "Focus can't move further in that direction.")
        if (target == focused) {
            return fail("NAVIGATION_BLOCKED", "Focus can't move further in that direction.")
        }
        return if (target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)) ok()
        else fail("NAVIGATION_BLOCKED", "Focus can't move further in that direction.")
    }

    private fun select(): Result {
        val service = TvAccessibilityService.instance ?: return accessibilityDisabled()
        if (Build.VERSION.SDK_INT >= 33) {
            if (service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_DPAD_CENTER)) return ok()
        }
        val root = service.rootInActiveWindow ?: return noWindow()
        val target = findFocus(root) ?: findFirstFocusable(root)
            ?: return fail("NAVIGATION_BLOCKED", "Nothing on this screen can be selected.")
        if (target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return ok()
        // Some focusable containers need focus before they accept a click.
        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        if (target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return ok()
        return fail("NAVIGATION_BLOCKED", "The highlighted item can't be activated.")
    }

    private fun textInput(args: JSONObject?): Result {
        val text = args?.optString("text", "") ?: ""
        if (text.isEmpty()) return fail("EMPTY_TEXT", "No text was provided.")
        val service = TvAccessibilityService.instance ?: return accessibilityDisabled()
        val root = service.rootInActiveWindow ?: return noWindow()
        val node = findFocus(root)
            ?: return fail("NOT_EDITABLE", "No text field is focused on the TV.")
        if (!node.isEditable) {
            return fail("NOT_EDITABLE", "No text field is focused on the TV.")
        }
        val bundle = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        return if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, bundle)) ok()
        else fail("NOT_EDITABLE", "The focused text field didn't accept the text.")
    }

    private fun enter(): Result {
        val service = TvAccessibilityService.instance ?: return accessibilityDisabled()
        if (Build.VERSION.SDK_INT < 30) {
            return fail("UNSUPPORTED", "Sending Enter needs Android 11 or newer on the TV.")
        }
        val root = service.rootInActiveWindow ?: return noWindow()
        val node = findFocus(root)
            ?: return fail("NOT_EDITABLE", "No text field is focused on the TV.")
        if (!node.isEditable) {
            return fail("NOT_EDITABLE", "No text field is focused on the TV.")
        }
        val imeEnter = AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER
        return if (node.performAction(imeEnter.id)) ok()
        else fail("UNSUPPORTED", "The focused text field doesn't accept an Enter action.")
    }

    private fun findFocus(root: AccessibilityNodeInfo): AccessibilityNodeInfo? =
        root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
            ?: root.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)

    /** Breadth-first search for the first visible focusable node, with a visit cap. */
    private fun findFirstFocusable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        var visited = 0
        while (queue.isNotEmpty() && visited < 800) {
            val node = queue.removeFirst()
            visited += 1
            if (node.isVisibleToUser && node.isFocusable) return node
            for (i in 0 until node.childCount) {
                val child = node.getChild(i) ?: continue
                queue.add(child)
            }
        }
        return null
    }

    // ------------------------------------------------------------ system audio

    private fun volume(context: Context, action: String): Result {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            ?: return fail("UNSUPPORTED", "Audio controls are not available on this TV.")
        val direction = when (action) {
            "VOLUME_UP" -> AudioManager.ADJUST_RAISE
            "VOLUME_DOWN" -> AudioManager.ADJUST_LOWER
            else -> AudioManager.ADJUST_TOGGLE_MUTE
        }
        return try {
            audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, AudioManager.FLAG_SHOW_UI)
            ok()
        } catch (t: Throwable) {
            fail("UNSUPPORTED", "Android didn't allow changing the volume.")
        }
    }

    /**
     * Dispatches a media key event through the system audio service, exactly as
     * a Bluetooth remote would. The event goes to whichever media session is
     * currently active — the companion cannot confirm which app consumed it.
     */
    private fun media(context: Context, keyCode: Int): Result {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            ?: return fail("UNSUPPORTED", "Media keys are not available on this TV.")
        return try {
            val now = SystemClock.uptimeMillis()
            audio.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0))
            audio.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0))
            ok()
        } catch (t: Throwable) {
            fail("UNSUPPORTED", "Android didn't allow dispatching the media key.")
        }
    }

    // ------------------------------------------------------------------- voice

    private fun voice(context: Context): Result {
        val intent = voiceIntent(context)
            ?: return fail("VOICE_UNAVAILABLE", "Voice search isn't available on this TV — no assistant or speech app is installed.")
        return try {
            context.startActivity(intent)
            ok()
        } catch (e: ActivityNotFoundException) {
            fail("VOICE_UNAVAILABLE", "Voice search isn't available on this TV.")
        } catch (e: SecurityException) {
            fail("VOICE_UNAVAILABLE", "Android blocked the TV companion from opening voice search.")
        }
    }
}
