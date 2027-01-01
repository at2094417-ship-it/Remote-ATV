package com.remoteandroidtv.companion

import android.app.Application

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        CompanionRuntime.init(this)
    }
}
