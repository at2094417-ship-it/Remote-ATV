package com.remoteandroidtv.companion

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/**
 * A paired phone/bridge. Only the SHA-256 hash of its pairing token is stored —
 * the plaintext token exists solely in the response to a successful pair.verify
 * and inside the connector's encrypted store.
 */
data class ClientRecord(
    val clientId: String,
    val name: String,
    val tokenHash: String,
    val pairedAt: Long,
    val lastPairedAt: Long,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("clientId", clientId)
        .put("name", name)
        .put("tokenHash", tokenHash)
        .put("pairedAt", pairedAt)
        .put("lastPairedAt", lastPairedAt)
}

class ClientStore(context: Context) {
    private val prefs = context.getSharedPreferences("companion_clients", Context.MODE_PRIVATE)
    private val clients = LinkedHashMap<String, ClientRecord>()

    init {
        load()
    }

    @Synchronized
    fun list(): List<ClientRecord> = clients.values.sortedBy { it.pairedAt }

    @Synchronized
    fun get(clientId: String): ClientRecord? = clients[clientId]

    @Synchronized
    fun put(client: ClientRecord) {
        clients[client.clientId] = client
        persist()
    }

    @Synchronized
    fun remove(clientId: String): Boolean {
        val removed = clients.remove(clientId) != null
        if (removed) persist()
        return removed
    }

    @Synchronized
    fun clear() {
        if (clients.isEmpty()) return
        clients.clear()
        persist()
    }

    private fun load() {
        val raw = prefs.getString(KEY, null) ?: return
        try {
            val array = JSONArray(raw)
            for (i in 0 until array.length()) {
                val o = array.optJSONObject(i) ?: continue
                val id = o.optString("clientId", "")
                val hash = o.optString("tokenHash", "")
                if (id.isEmpty() || hash.isEmpty()) continue
                clients[id] = ClientRecord(
                    clientId = id,
                    name = o.optString("name", "Unknown device").take(40),
                    tokenHash = hash,
                    pairedAt = o.optLong("pairedAt", 0L),
                    lastPairedAt = o.optLong("lastPairedAt", 0L),
                )
            }
        } catch (t: Throwable) {
            Log.w(TAG, "Could not read paired clients; starting empty", t)
            clients.clear()
        }
    }

    private fun persist() {
        val array = JSONArray()
        for (c in clients.values) array.put(c.toJson())
        prefs.edit().putString(KEY, array.toString()).apply()
    }

    companion object {
        private const val TAG = "ClientStore"
        private const val KEY = "clients"
    }
}
