package com.remoteandroidtv.companion

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.CopyOnWriteArraySet

/**
 * Process-wide state shared by the foreground service and the activity.
 * Lives for the whole process so the UI can render even while the service is
 * starting or after it was stopped.
 */
object CompanionRuntime {
    const val PREFERRED_PORT = 47654
    private const val TAG = "CompanionRuntime"

    private lateinit var appContext: Context
    private val listeners = CopyOnWriteArraySet<() -> Unit>()
    private val mainHandler = Handler(Looper.getMainLooper())

    lateinit var identity: IdentityStore
        private set
    lateinit var clients: ClientStore
        private set
    lateinit var engine: TvEngine
        private set

    private var nsd: NsdRegistrar? = null
    private var server: TvServer? = null

    @Volatile
    var serverRunning: Boolean = false
        private set

    @Volatile
    var serverPort: Int = 0
        private set

    @Volatile
    var lastError: String? = null
        private set

    val nsdRegistered: Boolean get() = nsd?.registered == true
    val nsdName: String? get() = nsd?.registeredName

    fun init(context: Context) {
        if (::identity.isInitialized) return
        appContext = context.applicationContext
        identity = IdentityStore(appContext)
        clients = ClientStore(appContext)
        nsd = NsdRegistrar(appContext) { notifyChanged() }
        engine = TvEngine(appContext, identity, clients) { notifyChanged() }
    }

    fun addListener(listener: () -> Unit) {
        listeners.add(listener)
    }

    fun removeListener(listener: () -> Unit) {
        listeners.remove(listener)
    }

    /** Safe to call from any thread; listeners always run on the main thread. */
    fun notifyChanged() {
        mainHandler.post {
            for (listener in listeners) {
                try {
                    listener()
                } catch (t: Throwable) {
                    Log.w(TAG, "listener failed", t)
                }
            }
        }
    }

    /** Starts the TLS server and mDNS advertisement. Returns null on success or an error message. */
    @Synchronized
    fun startCompanion(): String? {
        if (serverRunning) return null
        return try {
            val instance = TvServer(engine, identity)
            val boundPort = instance.start(PREFERRED_PORT)
            server = instance
            serverPort = boundPort
            serverRunning = true
            lastError = null
            nsd?.start(
                serviceName(),
                boundPort,
                mapOf(
                    "v" to "1",
                    "proto" to TvEngine.PROTOCOL_VERSION.toString(),
                    "id" to identity.deviceId,
                    "fp" to identity.fingerprint,
                ),
            )
            notifyChanged()
            null
        } catch (t: Throwable) {
            Log.e(TAG, "Could not start the TV server", t)
            lastError = t.message ?: t.javaClass.simpleName
            server = null
            serverRunning = false
            serverPort = 0
            notifyChanged()
            lastError
        }
    }

    @Synchronized
    fun stopCompanion() {
        nsd?.stop()
        server?.stop()
        server = null
        serverRunning = false
        serverPort = 0
        engine.reset()
        notifyChanged()
    }

    fun onAccessibilityChanged() {
        engine.onAccessibilityChanged()
    }

    private fun serviceName(): String {
        val clean = identity.name
            .replace(Regex("[^A-Za-z0-9 _-]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
            .ifEmpty { "Android TV" }
        return "RemoteTV $clean ${identity.deviceId.take(4)}".take(60)
    }

    fun localAddresses(): List<String> {
        val result = ArrayList<String>()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return result
            for (iface in interfaces) {
                if (!iface.isUp || iface.isLoopback) continue
                for (address in iface.inetAddresses) {
                    if (address is Inet4Address && !address.isLoopbackAddress) {
                        address.hostAddress?.let { result.add(it) }
                    }
                }
            }
        } catch (t: Throwable) {
            Log.d(TAG, "Could not list local addresses: ${t.message}")
        }
        return result
    }
}
