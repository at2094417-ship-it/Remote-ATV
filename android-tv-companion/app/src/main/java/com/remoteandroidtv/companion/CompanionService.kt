package com.remoteandroidtv.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Foreground service that keeps the TLS server and mDNS advertisement alive
 * while the TV is on. Started when the companion activity opens.
 */
class CompanionService : Service() {
    private val updateScheduled = AtomicBoolean(false)
    private var started = false

    private val listener: () -> Unit = {
        if (updateScheduled.compareAndSet(false, true)) {
            Handler(Looper.getMainLooper()).post {
                updateScheduled.set(false)
                if (started) updateNotification()
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        createChannel()
        CompanionRuntime.addListener(listener)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notification = buildNotification(null)
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        started = true
        val error = CompanionRuntime.startCompanion()
        if (error != null) {
            updateNotification(error)
        } else {
            updateNotification(null)
        }
        return START_STICKY
    }

    override fun onDestroy() {
        started = false
        CompanionRuntime.removeListener(listener)
        CompanionRuntime.stopCompanion()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun updateNotification(error: String? = null) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        try {
            manager.notify(NOTIFICATION_ID, buildNotification(error))
        } catch (t: Throwable) {
            // Missing POST_NOTIFICATIONS on Android 13+ only suppresses the drawer entry.
        }
    }

    private fun buildNotification(error: String?): Notification {
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val pairing = CompanionRuntime.engine.pairingSnapshot()
        val text = when {
            error != null -> "Service error: $error"
            pairing != null -> "Pairing code ${pairing.code} — enter it on your phone"
            CompanionRuntime.serverRunning -> "Ready on port ${CompanionRuntime.serverPort} · waiting for your phone"
            else -> "Starting…"
        }
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_tv)
            .setContentTitle("Remote Android TV companion")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .build()
    }

    private fun createChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(CHANNEL_ID, "TV companion", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Keeps this TV ready for your paired phone."
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    companion object {
        private const val CHANNEL_ID = "companion"
        private const val NOTIFICATION_ID = 4201
    }
}
