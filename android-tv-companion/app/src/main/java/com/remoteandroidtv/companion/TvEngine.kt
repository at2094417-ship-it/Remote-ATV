package com.remoteandroidtv.companion

import android.content.Context
import android.os.Build
import android.util.Log
import org.json.JSONObject
import java.security.SecureRandom
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/** One WebSocket connection to the TV companion. Implemented by [WsConnection]. */
interface WsSession {
    var authenticatedClientId: String?
    val remoteLabel: String
    fun send(text: String)
    fun close(code: Int, reason: String)
}

/**
 * Protocol v1 state machine for the TV companion. Mirrors the reference
 * behaviour in tools/virtual-tv.mjs so the connector bridge can talk to a real
 * Android TV exactly as it talks to the development peer.
 */
class TvEngine(
    private val context: Context,
    private val identity: IdentityStore,
    private val clients: ClientStore,
    private val onChanged: () -> Unit,
) {
    companion object {
        const val PROTOCOL_VERSION = 1
        const val APP_VERSION = "1.0.0"
        const val CODE_TTL_SECONDS = 120
        const val MAX_ATTEMPTS = 5
        const val LOCKOUT_COOLDOWN_MS = 30_000L
        const val CLOSE_REVOKED = 4001
        private const val CACHE_LIMIT = 128
        private const val TAG = "TvEngine"
    }

    class Pairing(
        val pairingId: String,
        val code: String,
        val createdAt: Long,
        val expiresAt: Long,
        val clientId: String,
        val clientName: String,
        var attemptsRemaining: Int,
        val session: WsSession,
    )

    data class PairingSnapshot(
        val code: String,
        val clientName: String,
        val expiresAt: Long,
        val attemptsRemaining: Int,
    )

    private val lock = Any()
    private val commandLock = Any()
    private val sessions = CopyOnWriteArraySet<WsSession>()
    private val random = SecureRandom()
    private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "tv-engine-timer").apply { isDaemon = true }
    }

    // Access-ordered LRU cache: a retried command id is answered with the original response.
    private val commandCache = object : LinkedHashMap<String, JSONObject>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, JSONObject>?): Boolean =
            size > CACHE_LIMIT
    }

    @Volatile
    private var pairing: Pairing? = null

    @Volatile
    private var pairCooldownUntil: Long = 0L

    private var lastExpiredPairingId: String? = null

    // ------------------------------------------------------------------ state

    fun pairingSnapshot(): PairingSnapshot? {
        val p = pairing ?: return null
        return PairingSnapshot(p.code, p.clientName, p.expiresAt, p.attemptsRemaining)
    }

    fun cooldownRemainingMs(): Long = (pairCooldownUntil - System.currentTimeMillis()).coerceAtLeast(0L)

    fun connectedClientIds(): Set<String> {
        val ids = HashSet<String>()
        for (s in sessions) s.authenticatedClientId?.let { ids.add(it) }
        return ids
    }

    /** Forget transient state when the companion service stops. Pairings are kept on disk. */
    fun reset() {
        synchronized(lock) {
            pairing = null
            pairCooldownUntil = 0L
            lastExpiredPairingId = null
            commandCache.clear()
        }
    }

    // ------------------------------------------------------------- transport

    fun onOpen(session: WsSession) {
        sessions.add(session)
        session.send(welcomeJson())
    }

    fun onClose(session: WsSession) {
        sessions.remove(session)
        if (session.authenticatedClientId != null) onChanged()
        val current = pairing
        if (current != null && current.session === session) {
            // The phone that requested the code disconnected: drop the request
            // so the code does not linger on the TV screen.
            synchronized(lock) {
                if (pairing === current) pairing = null
            }
            onChanged()
        }
    }

    /** Push fresh capabilities to every authenticated session (e.g. Accessibility toggled). */
    fun onAccessibilityChanged() {
        val payload = JSONObject().put("type", "caps").put("capabilities", capabilities()).toString()
        for (s in sessions) {
            if (s.authenticatedClientId != null) {
                try {
                    s.send(payload)
                } catch (t: Throwable) {
                    Log.d(TAG, "caps broadcast failed: ${t.message}")
                }
            }
        }
        onChanged()
    }

    // ------------------------------------------------------- identity & caps

    fun deviceInfo(): JSONObject = JSONObject()
        .put("id", identity.deviceId)
        .put("name", identity.name)
        .put("model", Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android TV")
        .put("manufacturer", Build.MANUFACTURER?.takeIf { it.isNotBlank() } ?: "Android TV")
        .put("androidVersion", Build.VERSION.RELEASE ?: "")
        .put("appVersion", APP_VERSION)
        .put("protocol", PROTOCOL_VERSION)

    fun capabilities(): JSONObject {
        val accessibility = TvAccessibilityService.instance != null
        return JSONObject()
            .put("power", if (Build.VERSION.SDK_INT >= 28) "lock" else "none")
            .put("dpad", accessibility)
            .put("navigation", accessibility)
            .put("menu", false)
            .put("volume", true)
            .put("media", true)
            .put("voice", CommandExecutor.isVoiceAvailable(context))
            .put("textInput", accessibility)
            // Sending an IME Enter action exists from Android 11 (API 30).
            .put("enter", accessibility && Build.VERSION.SDK_INT >= 30)
            .put("accessibility", accessibility)
            .put("engine", CommandExecutor.engineName())
    }

    /** Body of `GET /api/info` (fetched by the connector over pinned TLS). */
    fun infoJson(): String {
        val info = deviceInfo()
        return JSONObject()
            .put("protocol", PROTOCOL_VERSION)
            .put("deviceId", identity.deviceId)
            .put("name", info.getString("name"))
            .put("model", info.getString("model"))
            .put("manufacturer", info.getString("manufacturer"))
            .put("androidVersion", info.getString("androidVersion"))
            .put("appVersion", info.getString("appVersion"))
            .put("requiresAuth", true)
            .put("capabilities", capabilities())
            .toString()
    }

    private fun welcomeJson(): String = JSONObject()
        .put("type", "welcome")
        .put("v", PROTOCOL_VERSION)
        .put("protocol", PROTOCOL_VERSION)
        .put("requiresAuth", true)
        .put("device", deviceInfo())
        .put("capabilities", capabilities())
        .toString()

    // -------------------------------------------------------------- messages

    fun sendError(session: WsSession, requestId: String, code: String, message: String) {
        val o = JSONObject().put("type", "error").put("code", code).put("message", message)
        if (requestId.isNotEmpty()) o.put("requestId", requestId)
        send(session, o)
    }

    private fun send(session: WsSession, message: JSONObject) {
        try {
            session.send(message.toString())
        } catch (t: Throwable) {
            Log.d(TAG, "send failed: ${t.message}")
        }
    }

    fun onMessage(session: WsSession, msg: JSONObject) {
        val requestId = msg.optString("requestId", "")
        when (msg.optString("type", "")) {
            "pair.begin" -> handlePairBegin(session, msg, requestId)
            "pair.verify" -> handlePairVerify(session, msg, requestId)
            "pair.cancel" -> handlePairCancel(session, msg, requestId)
            "session.auth" -> handleSessionAuth(session, msg, requestId)
            "session.revoke" -> handleSessionRevoke(session, msg, requestId)
            "ping" -> {
                val pong = JSONObject().put("type", "pong")
                if (requestId.isNotEmpty()) pong.put("requestId", requestId)
                if (msg.has("t")) pong.put("t", msg.opt("t"))
                pong.put("tvTime", System.currentTimeMillis())
                send(session, pong)
            }
            "cmd" -> handleCommand(session, msg)
            else -> if (requestId.isNotEmpty()) {
                sendError(session, requestId, "UNKNOWN_MESSAGE", "Unknown message type ${msg.optString("type", "")}")
            }
        }
    }

    // --------------------------------------------------------------- pairing

    private fun pairError(requestId: String, pairingId: String, code: String, message: String, attempts: Int? = null): JSONObject {
        val o = JSONObject()
            .put("type", "pair.error")
            .put("code", code)
            .put("message", message)
            .put("pairingId", pairingId)
        if (attempts != null) o.put("attemptsRemaining", attempts)
        if (requestId.isNotEmpty()) o.put("requestId", requestId)
        return o
    }

    private fun handlePairBegin(session: WsSession, msg: JSONObject, requestId: String) {
        if (session.authenticatedClientId != null) {
            sendError(session, requestId, "ALREADY_AUTHENTICATED", "This connection is already paired.")
            return
        }
        var response: JSONObject? = null
        var created: Pairing? = null
        var changed = false
        synchronized(lock) {
            val now = System.currentTimeMillis()
            val current = pairing
            if (current != null && now < current.expiresAt) {
                response = errorObject(requestId, "PAIRING_BUSY", "A pairing request is already active on the TV.")
            } else if (now < pairCooldownUntil) {
                response = errorObject(
                    requestId, "PAIRING_COOLDOWN",
                    "Too many incorrect codes. Wait a moment before requesting a new code.",
                )
            } else {
                if (current != null) {
                    // The previous code has expired: remember it so a late verify reports PAIRING_EXPIRED.
                    lastExpiredPairingId = current.pairingId
                    pairing = null
                }
                val code = String.format(Locale.US, "%06d", random.nextInt(1_000_000))
                val pairingId = if (requestId.isNotEmpty()) requestId else UUID.randomUUID().toString()
                val clientName = msg.optString("clientName", "").trim().take(40).ifEmpty { "Unknown device" }
                val newPairing = Pairing(
                    pairingId = pairingId,
                    code = code,
                    createdAt = now,
                    expiresAt = now + CODE_TTL_SECONDS * 1000L,
                    clientId = msg.optString("clientId", "").take(80),
                    clientName = clientName,
                    attemptsRemaining = MAX_ATTEMPTS,
                    session = session,
                )
                pairing = newPairing
                lastExpiredPairingId = null
                created = newPairing
                changed = true
                response = JSONObject()
                    .put("type", "pair.challenge")
                    .put("pairingId", pairingId)
                    .put("expiresIn", CODE_TTL_SECONDS)
                    .put("attemptsRemaining", MAX_ATTEMPTS)
                    .put("codeLength", 6)
                    .apply { if (requestId.isNotEmpty()) put("requestId", requestId) }
            }
        }
        created?.let { p ->
            try {
                scheduler.schedule({ expirePairingIf(p) }, CODE_TTL_SECONDS.toLong() + 1L, TimeUnit.SECONDS)
            } catch (t: Throwable) {
                Log.d(TAG, "Could not schedule pairing expiry: ${t.message}")
            }
        }
        response?.let { send(session, it) }
        if (changed) onChanged()
    }

    private fun errorObject(requestId: String, code: String, message: String): JSONObject {
        val o = JSONObject().put("type", "error").put("code", code).put("message", message)
        if (requestId.isNotEmpty()) o.put("requestId", requestId)
        return o
    }

    private fun expirePairingIf(target: Pairing) {
        var changed = false
        synchronized(lock) {
            if (pairing === target) {
                lastExpiredPairingId = target.pairingId
                pairing = null
                changed = true
            }
        }
        if (changed) onChanged()
    }

    private fun handlePairVerify(session: WsSession, msg: JSONObject, requestId: String) {
        val pairingId = msg.optString("pairingId", "")
        val code = msg.optString("code", "")
        val response: JSONObject
        var changed = false
        var approved: ClientRecord? = null
        synchronized(lock) {
            val now = System.currentTimeMillis()
            val p = pairing
            if (p != null && pairingId == p.pairingId) {
                when {
                    now >= p.expiresAt -> {
                        lastExpiredPairingId = p.pairingId
                        pairing = null
                        changed = true
                        response = pairError(requestId, pairingId, "PAIRING_EXPIRED", "That code has expired. Request a new code on the TV.")
                    }
                    !safeEqual(code, p.code) -> {
                        p.attemptsRemaining -= 1
                        changed = true
                        response = if (p.attemptsRemaining <= 0) {
                            pairing = null
                            pairCooldownUntil = now + LOCKOUT_COOLDOWN_MS
                            pairError(
                                requestId, pairingId, "PAIRING_LOCKED",
                                "Too many incorrect attempts. Request a new code on the TV.", attempts = 0,
                            )
                        } else {
                            pairError(
                                requestId, pairingId, "INVALID_CODE",
                                "That code doesn't match. Check the TV and try again.", attempts = p.attemptsRemaining,
                            )
                        }
                    }
                    else -> {
                        // Correct code: issue a random per-connector token. Only its hash is stored.
                        val token = randomToken(random)
                        val clientId = p.clientId.ifBlank { UUID.randomUUID().toString() }
                        val previous = clients.get(clientId)
                        val record = ClientRecord(
                            clientId = clientId,
                            name = p.clientName,
                            tokenHash = sha256Hex(token),
                            pairedAt = previous?.pairedAt ?: now,
                            lastPairedAt = now,
                        )
                        clients.put(record)
                        approved = record
                        pairing = null
                        if (pairingId == lastExpiredPairingId) lastExpiredPairingId = null
                        session.authenticatedClientId = clientId
                        changed = true
                        response = JSONObject()
                            .put("type", "pair.approved")
                            .put("pairingId", pairingId)
                            .put("clientId", clientId)
                            .put("token", token)
                            .put("device", deviceInfo())
                            .put("capabilities", capabilities())
                        if (requestId.isNotEmpty()) response.put("requestId", requestId)
                    }
                }
            } else {
                val expired = lastExpiredPairingId != null && pairingId == lastExpiredPairingId
                response = pairError(
                    requestId, pairingId,
                    if (expired) "PAIRING_EXPIRED" else "PAIRING_NOT_FOUND",
                    if (expired) "That code has expired. Request a new code on the TV."
                    else "This pairing request is no longer valid. Request a new code on the TV.",
                )
            }
        }
        send(session, response)
        approved?.let { Log.i(TAG, "Paired with \"${it.name}\" (${it.clientId})") }
        if (changed) onChanged()
    }

    private fun handlePairCancel(session: WsSession, msg: JSONObject, requestId: String) {
        val pairingId = msg.optString("pairingId", "")
        var changed = false
        synchronized(lock) {
            val p = pairing
            if (p != null && (pairingId.isEmpty() || pairingId == p.pairingId)) {
                pairing = null
                changed = true
            }
        }
        val response = JSONObject().put("type", "pair.cancelled").put("pairingId", pairingId)
        if (requestId.isNotEmpty()) response.put("requestId", requestId)
        send(session, response)
        if (changed) onChanged()
    }

    /** Cancel button on the TV screen. */
    fun cancelPairingFromTv() {
        var changed = false
        synchronized(lock) {
            if (pairing != null) {
                pairing = null
                changed = true
            }
        }
        if (changed) onChanged()
    }

    // -------------------------------------------------------------- sessions

    private fun tokenMatches(token: String, expectedHash: String): Boolean =
        safeEqual(sha256Hex(token), expectedHash)

    private fun handleSessionAuth(session: WsSession, msg: JSONObject, requestId: String) {
        val clientId = msg.optString("clientId", "")
        val client = clients.get(clientId)
        if (client == null || !tokenMatches(msg.optString("token", ""), client.tokenHash)) {
            sendError(session, requestId, "UNAUTHORIZED", "Pairing is no longer valid. Pair this device again.")
            return
        }
        session.authenticatedClientId = clientId
        val response = JSONObject()
            .put("type", "session.ready")
            .put("clientId", clientId)
            .put("device", deviceInfo())
            .put("capabilities", capabilities())
        if (requestId.isNotEmpty()) response.put("requestId", requestId)
        send(session, response)
        onChanged()
    }

    private fun handleSessionRevoke(session: WsSession, msg: JSONObject, requestId: String) {
        val clientId = msg.optString("clientId", "")
        val token = msg.optString("token", "")
        val client = clients.get(clientId)
        if (client == null || !tokenMatches(token, client.tokenHash)) {
            sendError(session, requestId, "UNAUTHORIZED", "Pairing token is not valid.")
            return
        }
        val current = session.authenticatedClientId
        if (current != null && current != clientId) {
            sendError(session, requestId, "UNAUTHORIZED", "Cannot revoke another client from this session.")
            return
        }
        clients.remove(clientId)
        val response = JSONObject().put("type", "revoked").put("clientId", clientId)
        if (requestId.isNotEmpty()) response.put("requestId", requestId)
        send(session, response)
        Log.i(TAG, "Revoked pairing for \"${client.name}\" ($clientId)")
        closeSessionsFor(clientId, except = session)
        try {
            scheduler.schedule({
                try {
                    session.close(1000, "revoked")
                } catch (t: Throwable) {
                    Log.d(TAG, "close after revoke failed: ${t.message}")
                }
            }, 80L, TimeUnit.MILLISECONDS)
        } catch (t: Throwable) {
            Log.d(TAG, "Could not schedule close: ${t.message}")
        }
        onChanged()
    }

    private fun closeSessionsFor(clientId: String, except: WsSession?) {
        for (other in sessions) {
            if (other !== except && other.authenticatedClientId == clientId) {
                other.authenticatedClientId = null
                try {
                    other.close(CLOSE_REVOKED, "Pairing revoked")
                } catch (t: Throwable) {
                    Log.d(TAG, "closing revoked session failed: ${t.message}")
                }
            }
        }
    }

    /** Revoke one phone from the TV screen. */
    fun revokeClient(clientId: String) {
        val removed = clients.remove(clientId)
        closeSessionsFor(clientId, except = null)
        if (removed) onChanged()
    }

    /** Revoke every paired phone from the TV screen. */
    fun revokeAll() {
        val had = clients.list().isNotEmpty()
        clients.clear()
        for (s in sessions) {
            val cid = s.authenticatedClientId ?: continue
            s.authenticatedClientId = null
            try {
                s.close(CLOSE_REVOKED, "Pairing revoked")
            } catch (t: Throwable) {
                Log.d(TAG, "closing session failed: ${t.message}")
            }
            Log.i(TAG, "Revoked session for $cid")
        }
        if (had) onChanged()
    }

    // -------------------------------------------------------------- commands

    private fun handleCommand(session: WsSession, msg: JSONObject) {
        val id = msg.optString("id", "")
        if (session.authenticatedClientId == null) {
            send(
                session,
                JSONObject().put("type", "nack").put("id", id).put("ok", false)
                    .put("code", "UNAUTHORIZED").put("message", "Pair this device before sending commands."),
            )
            return
        }
        synchronized(commandLock) {
            val cached = commandCache[id]
            if (cached != null) {
                send(session, cached)
                return
            }
        }
        val action = msg.optString("action", "")
        val started = System.nanoTime()
        val result = try {
            CommandExecutor.execute(context, action, msg.optJSONObject("args"))
        } catch (t: Throwable) {
            Log.w(TAG, "Command $action failed", t)
            CommandExecutor.Result(false, "UNSUPPORTED", "The TV companion could not perform that action.")
        }
        val elapsedMs = (System.nanoTime() - started) / 1_000_000.0
        val execMs = Math.round(elapsedMs * 1000.0) / 1000.0
        val response = if (result.ok) {
            JSONObject().put("type", "ack").put("id", id).put("ok", true).put("execMs", execMs)
        } else {
            JSONObject().put("type", "nack").put("id", id).put("ok", false)
                .put("code", result.code ?: "UNSUPPORTED")
                .put("message", result.message ?: "The TV could not complete the request.")
                .put("execMs", execMs)
        }
        synchronized(commandLock) {
            commandCache[id] = response
        }
        send(session, response)
    }
}
