package com.remoteandroidtv.companion

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import android.util.Log

/**
 * Advertises the companion as `_remotetv._tcp` with TXT records
 * `v=1`, `proto=1`, `id=<deviceId>`, `fp=<sha256 cert fingerprint>`.
 * The connector refuses any record without a matching, pinned certificate.
 */
class NsdRegistrar(context: Context, private val onChanged: () -> Unit) {
    private val nsd = context.getSystemService(Context.NSD_SERVICE) as? NsdManager
    private val handler = Handler(Looper.getMainLooper())
    private var listener: NsdManager.RegistrationListener? = null
    private var wantName: String? = null
    private var wantPort: Int = 0
    private var wantAttributes: Map<String, String> = emptyMap()
    private var retries = 0

    @Volatile
    var registered: Boolean = false
        private set

    @Volatile
    var registeredName: String? = null
        private set

    fun start(serviceName: String, port: Int, attributes: Map<String, String>) {
        handler.post {
            wantName = serviceName
            wantPort = port
            wantAttributes = attributes
            retries = 0
            registerNow()
        }
    }

    fun stop() {
        handler.post {
            wantName = null
            handler.removeCallbacksAndMessages(null)
            unregisterQuietly()
            onChanged()
        }
    }

    private fun registerNow() {
        val name = wantName ?: return
        val manager = nsd
        if (manager == null) {
            Log.w(TAG, "NSD is not available on this device")
            return
        }
        unregisterQuietly()
        val info = NsdServiceInfo().apply {
            serviceName = name
            serviceType = SERVICE_TYPE
            port = wantPort
            for ((key, value) in wantAttributes) {
                try {
                    setAttribute(key, value)
                } catch (e: IllegalArgumentException) {
                    Log.w(TAG, "TXT attribute $key rejected: ${e.message}")
                }
            }
        }
        val registration = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(registeredInfo: NsdServiceInfo) {
                if (listener !== this) return
                registered = true
                registeredName = registeredInfo.serviceName
                retries = 0
                Log.i(TAG, "mDNS registered: ${registeredInfo.serviceName} on port $wantPort")
                onChanged()
            }

            override fun onRegistrationFailed(failedInfo: NsdServiceInfo, errorCode: Int) {
                if (listener !== this) return
                Log.w(TAG, "mDNS registration failed (code $errorCode); will retry")
                listener = null
                registered = false
                scheduleRetry()
                onChanged()
            }

            override fun onServiceUnregistered(info: NsdServiceInfo) {
                if (listener === this) {
                    registered = false
                    onChanged()
                }
            }

            override fun onUnregistrationFailed(info: NsdServiceInfo, errorCode: Int) {
                if (listener === this) registered = false
            }
        }
        listener = registration
        try {
            manager.registerService(info, NsdManager.PROTOCOL_DNS_SD, registration)
        } catch (e: Exception) {
            Log.w(TAG, "registerService threw: ${e.message}")
            listener = null
            scheduleRetry()
        }
    }

    private fun scheduleRetry() {
        if (wantName == null) return
        retries += 1
        if (retries > 30) return
        handler.postDelayed({ if (wantName != null && listener == null) registerNow() }, RETRY_DELAY_MS)
    }

    private fun unregisterQuietly() {
        val current = listener ?: return
        listener = null
        registered = false
        try {
            nsd?.unregisterService(current)
        } catch (e: Exception) {
            Log.d(TAG, "unregisterService: ${e.message}")
        }
    }

    companion object {
        const val SERVICE_TYPE = "_remotetv._tcp"
        private const val TAG = "NsdRegistrar"
        private const val RETRY_DELAY_MS = 5000L
    }
}
