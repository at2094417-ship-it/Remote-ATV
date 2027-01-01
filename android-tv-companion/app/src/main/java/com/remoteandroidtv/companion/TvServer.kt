package com.remoteandroidtv.companion

import android.util.Base64
import android.util.Log
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket

/**
 * TLS server for the TV companion. One port serves both:
 *
 *   GET  /api/info  → plain HTTPS JSON describing this TV (fetched by the connector
 *                     while pinning the certificate fingerprint advertised over mDNS)
 *   GET  /ws        → RFC 6455 WebSocket upgrade carrying protocol v1 JSON messages
 *
 * The server never redirects and never falls back to plain HTTP.
 */
class TvServer(
    private val engine: TvEngine,
    private val identity: IdentityStore,
) {
    @Volatile
    var port: Int = 0
        private set

    @Volatile
    private var running = false
    private var serverSocket: SSLServerSocket? = null
    private var acceptThread: Thread? = null
    private var executor: ExecutorService? = null
    private val openSockets = CopyOnWriteArraySet<SSLSocket>()

    fun start(preferredPort: Int): Int {
        val sslContext = SSLContext.getInstance("TLS")
        val keyStore = KeyStore.getInstance(KeyStore.getDefaultType())
        keyStore.load(null, null)
        val password = CharArray(0)
        keyStore.setKeyEntry("tv", identity.privateKey, password, arrayOf(identity.certificate))
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        kmf.init(keyStore, password)
        sslContext.init(kmf.keyManagers, null, SecureRandom())

        val socket = sslContext.serverSocketFactory.createServerSocket() as SSLServerSocket
        socket.reuseAddress = true
        val protocols = socket.supportedProtocols.filter { it == "TLSv1.2" || it == "TLSv1.3" }
        if (protocols.isNotEmpty()) socket.enabledProtocols = protocols.toTypedArray()
        try {
            socket.bind(InetSocketAddress(preferredPort), 16)
        } catch (e: IOException) {
            // Preferred port taken — fall back to an ephemeral one, still advertised over mDNS.
            socket.bind(InetSocketAddress(0), 16)
        }
        serverSocket = socket
        port = socket.localPort
        running = true
        val counter = AtomicInteger(1)
        executor = Executors.newCachedThreadPool { runnable ->
            Thread(runnable, "tv-conn-${counter.getAndIncrement()}").apply { isDaemon = true }
        }
        acceptThread = Thread({ acceptLoop(socket) }, "tv-accept").also {
            it.isDaemon = true
            it.start()
        }
        Log.i(TAG, "TLS server listening on port $port")
        return port
    }

    fun stop() {
        running = false
        try {
            serverSocket?.close()
        } catch (e: IOException) {
            Log.d(TAG, "close server socket: ${e.message}")
        }
        serverSocket = null
        for (socket in openSockets) {
            try {
                socket.close()
            } catch (_: IOException) {
                // already gone
            }
        }
        openSockets.clear()
        executor?.shutdownNow()
        executor = null
        acceptThread?.interrupt()
        acceptThread = null
        port = 0
    }

    private fun acceptLoop(socket: SSLServerSocket) {
        while (running) {
            val client = try {
                socket.accept() as SSLSocket
            } catch (e: Exception) {
                if (running) Log.w(TAG, "accept failed: ${e.message}")
                break
            }
            openSockets.add(client)
            val pool = executor
            if (pool == null || !running) {
                openSockets.remove(client)
                try {
                    client.close()
                } catch (_: IOException) {
                    // ignore
                }
                continue
            }
            try {
                pool.execute { handle(client) }
            } catch (e: Exception) {
                openSockets.remove(client)
                try {
                    client.close()
                } catch (_: IOException) {
                    // ignore
                }
            }
        }
    }

    private fun handle(socket: SSLSocket) {
        try {
            socket.soTimeout = HANDSHAKE_TIMEOUT_MS
            socket.startHandshake()
            val input = BufferedInputStream(socket.inputStream, 8192)
            val output = BufferedOutputStream(socket.outputStream, 8192)
            val request = readHttpRequest(input)
            if (request == null) {
                respond(output, 400, "Bad Request", JSONObject().put("error", "Bad request").toString())
                return
            }
            val upgrade = request.headers["upgrade"]?.lowercase()
            val connection = request.headers["connection"]?.lowercase().orEmpty()
            if (request.method == "GET" && request.path == "/ws") {
                if (upgrade != "websocket" || !connection.contains("upgrade")) {
                    respond(output, 426, "Upgrade Required", JSONObject().put("error", "WebSocket upgrade required").toString())
                    return
                }
                val key = request.headers["sec-websocket-key"]
                val version = request.headers["sec-websocket-version"]
                if (key.isNullOrBlank() || version != "13") {
                    respond(output, 426, "Upgrade Required", JSONObject().put("error", "WebSocket version 13 required").toString())
                    return
                }
                val accept = Base64.encodeToString(
                    MessageDigest.getInstance("SHA-1")
                        .digest((key.trim() + WS_GUID).toByteArray(Charsets.US_ASCII)),
                    Base64.NO_WRAP,
                )
                val handshake = "HTTP/1.1 101 Switching Protocols\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Accept: $accept\r\n\r\n"
                output.write(handshake.toByteArray(Charsets.US_ASCII))
                output.flush()
                // Keep-alive: the bridge pings every few seconds in Smooth Mode
                // and closes idle standard-mode sockets itself, so an idle
                // socket for this long is dead.
                socket.soTimeout = IDLE_TIMEOUT_MS
                WsConnection(socket, input, output, engine, socket.inetAddress?.hostAddress ?: "unknown").run()
                return
            }
            if (request.method == "GET" && request.path == "/api/info") {
                respond(output, 200, "OK", engine.infoJson())
                return
            }
            respond(output, 404, "Not Found", JSONObject().put("error", "Not found").toString())
        } catch (e: SocketTimeoutException) {
            // Client never finished its request or went silent.
        } catch (e: Exception) {
            Log.d(TAG, "Connection ended: ${e.javaClass.simpleName}: ${e.message}")
        } finally {
            openSockets.remove(socket)
            try {
                socket.close()
            } catch (_: IOException) {
                // ignore
            }
        }
    }

    private fun respond(output: OutputStream, status: Int, reason: String, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val head = "HTTP/1.1 $status $reason\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            "Content-Length: ${bytes.size}\r\n" +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n\r\n"
        output.write(head.toByteArray(Charsets.US_ASCII))
        output.write(bytes)
        output.flush()
    }

    private class HttpRequest(val method: String, val path: String, val headers: Map<String, String>)

    private fun readHttpRequest(input: InputStream): HttpRequest? {
        val buffer = ByteArrayOutputStream(512)
        var matched = 0
        while (buffer.size() < MAX_HEADER_BYTES) {
            val b = input.read()
            if (b < 0) return null
            buffer.write(b)
            matched = when {
                matched == 0 && b == '\r'.code -> 1
                matched == 1 && b == '\n'.code -> 2
                matched == 2 && b == '\r'.code -> 3
                matched == 3 && b == '\n'.code -> 4
                else -> if (b == '\r'.code) 1 else 0
            }
            if (matched == 4) {
                val raw = buffer.toByteArray()
                val text = String(raw, 0, raw.size - 4, Charsets.ISO_8859_1)
                return parseRequest(text)
            }
        }
        return null
    }

    private fun parseRequest(text: String): HttpRequest? {
        val lines = text.split("\r\n")
        val parts = lines.firstOrNull()?.split(" ") ?: return null
        if (parts.size < 2) return null
        val headers = HashMap<String, String>()
        for (i in 1 until lines.size) {
            val idx = lines[i].indexOf(':')
            if (idx > 0) {
                headers[lines[i].substring(0, idx).trim().lowercase()] = lines[i].substring(idx + 1).trim()
            }
        }
        return HttpRequest(parts[0].uppercase(), parts[1].substringBefore('?'), headers)
    }

    companion object {
        private const val TAG = "TvServer"
        private const val WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val HANDSHAKE_TIMEOUT_MS = 10_000
        private const val IDLE_TIMEOUT_MS = 90_000
        private const val MAX_HEADER_BYTES = 8192
    }
}

/**
 * Minimal RFC 6455 server endpoint: reads masked client frames, answers ping
 * with pong, reassembles fragmented text messages, ignores extensions, and
 * never sends compressed or masked frames.
 */
class WsConnection(
    private val socket: SSLSocket,
    private val input: InputStream,
    private val output: OutputStream,
    private val engine: TvEngine,
    override val remoteLabel: String,
) : WsSession {
    @Volatile
    override var authenticatedClientId: String? = null

    private val writeLock = Any()

    @Volatile
    private var closed = false

    @Volatile
    private var closeSent = false

    override fun send(text: String) {
        if (closed) return
        writeFrame(0x1, text.toByteArray(Charsets.UTF_8), allowClosed = false)
    }

    override fun close(code: Int, reason: String) {
        if (!closeSent) {
            closeSent = true
            val reasonBytes = reason.toByteArray(Charsets.UTF_8).let { if (it.size > 120) it.copyOf(120) else it }
            val payload = ByteArray(2 + reasonBytes.size)
            payload[0] = ((code shr 8) and 0xFF).toByte()
            payload[1] = (code and 0xFF).toByte()
            System.arraycopy(reasonBytes, 0, payload, 2, reasonBytes.size)
            sendControl(0x8, payload)
        }
        closed = true
        try {
            socket.close()
        } catch (_: IOException) {
            // already gone
        }
    }

    fun run() {
        engine.onOpen(this)
        try {
            val fragmented = ByteArrayOutputStream()
            var fragmentOpcode = -1
            while (!closed) {
                val b0 = input.read()
                if (b0 < 0) break
                val b1 = input.read()
                if (b1 < 0) break
                val fin = (b0 and 0x80) != 0
                val opcode = b0 and 0x0F
                val masked = (b1 and 0x80) != 0
                var length: Long = (b1 and 0x7F).toLong()
                if (length == 126L) {
                    val hi = input.read()
                    val lo = input.read()
                    if (hi < 0 || lo < 0) break
                    length = ((hi shl 8) or lo).toLong()
                } else if (length == 127L) {
                    var value = 0L
                    var ok = true
                    for (i in 0 until 8) {
                        val x = input.read()
                        if (x < 0) {
                            ok = false
                            break
                        }
                        value = (value shl 8) or x.toLong()
                    }
                    if (!ok) break
                    length = value
                }
                if (opcode >= 0x8 && (!fin || length > 125L)) {
                    close(1002, "Invalid control frame")
                    break
                }
                // RFC 6455: every frame from a client must be masked.
                if (!masked) {
                    close(1002, "Client frames must be masked")
                    break
                }
                if (length < 0 || length > MAX_PAYLOAD) {
                    close(1009, "Message too large")
                    break
                }
                val mask = ByteArray(4)
                if (!readExactly(mask)) break
                val payload = ByteArray(length.toInt())
                if (!readExactly(payload)) break
                for (i in payload.indices) {
                    payload[i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
                }
                when (opcode) {
                    0x8 -> {
                        val code = if (payload.size >= 2) {
                            ((payload[0].toInt() and 0xFF) shl 8) or (payload[1].toInt() and 0xFF)
                        } else {
                            1000
                        }
                        if (!closeSent) {
                            closeSent = true
                            sendControl(0x8, byteArrayOf(((code shr 8) and 0xFF).toByte(), (code and 0xFF).toByte()))
                        }
                        break
                    }
                    0x9 -> sendControl(0xA, payload) // ping → pong
                    0xA -> Unit // pong: nothing to do
                    0x1, 0x2 -> {
                        if (fin) {
                            if (opcode == 0x1) handleText(payload)
                        } else {
                            fragmentOpcode = opcode
                            fragmented.reset()
                            fragmented.write(payload)
                        }
                    }
                    0x0 -> {
                        if (fragmentOpcode < 0) {
                            close(1002, "Unexpected continuation frame")
                            break
                        }
                        fragmented.write(payload)
                        if (fragmented.size() > MAX_PAYLOAD) {
                            close(1009, "Message too large")
                            break
                        }
                        if (fin) {
                            val full = fragmented.toByteArray()
                            val originalOpcode = fragmentOpcode
                            fragmentOpcode = -1
                            fragmented.reset()
                            if (originalOpcode == 0x1) handleText(full)
                        }
                    }
                    else -> Unit // unknown data opcodes are ignored
                }
            }
        } catch (e: SocketTimeoutException) {
            Log.d(TAG, "WebSocket idle timeout ($remoteLabel)")
        } catch (e: IOException) {
            Log.d(TAG, "WebSocket closed ($remoteLabel): ${e.message}")
        } finally {
            closed = true
            engine.onClose(this)
            try {
                socket.close()
            } catch (_: IOException) {
                // ignore
            }
        }
    }

    private fun handleText(payload: ByteArray) {
        val text = String(payload, Charsets.UTF_8)
        val msg = try {
            JSONObject(text)
        } catch (e: Exception) {
            return
        }
        val type = msg.optString("type", "")
        if (type.isEmpty()) return
        try {
            engine.onMessage(this, msg)
        } catch (t: Throwable) {
            Log.w(TAG, "Message handling failed", t)
            val requestId = msg.optString("requestId", "")
            if (requestId.isNotEmpty()) {
                engine.sendError(this, requestId, "INTERNAL_ERROR", "TV companion error.")
            }
        }
    }

    private fun writeFrame(opcode: Int, payload: ByteArray, allowClosed: Boolean) {
        val header = frameHeader(opcode, payload.size)
        synchronized(writeLock) {
            if (closed && !allowClosed) return
            try {
                output.write(header)
                if (payload.isNotEmpty()) output.write(payload)
                output.flush()
            } catch (e: IOException) {
                closed = true
            }
        }
    }

    private fun sendControl(opcode: Int, payload: ByteArray) {
        val data = if (payload.size > 125) payload.copyOf(125) else payload
        val header = frameHeader(opcode, data.size)
        synchronized(writeLock) {
            if (closed) return
            try {
                output.write(header)
                if (data.isNotEmpty()) output.write(data)
                output.flush()
            } catch (e: IOException) {
                closed = true
            }
        }
    }

    private fun frameHeader(opcode: Int, length: Int): ByteArray {
        val first = (0x80 or opcode).toByte()
        return when {
            length < 126 -> byteArrayOf(first, length.toByte())
            length < 65536 -> byteArrayOf(
                first, 126, ((length shr 8) and 0xFF).toByte(), (length and 0xFF).toByte(),
            )
            else -> ByteArray(10).also { out ->
                out[0] = first
                out[1] = 127
                val value = length.toLong()
                for (i in 0 until 8) {
                    out[2 + i] = ((value ushr (56 - 8 * i)) and 0xFF).toByte()
                }
            }
        }
    }

    private fun readExactly(target: ByteArray): Boolean {
        var offset = 0
        while (offset < target.size) {
            val n = input.read(target, offset, target.size - offset)
            if (n < 0) return false
            offset += n
        }
        return true
    }

    companion object {
        private const val TAG = "WsConnection"
        private const val MAX_PAYLOAD = 64 * 1024
    }
}
