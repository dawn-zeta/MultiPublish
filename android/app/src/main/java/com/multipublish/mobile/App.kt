package com.multipublish.mobile

import android.app.Application
import com.multipublish.mobile.data.AppRepository
import com.multipublish.mobile.platform.PluginRegistry

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        AppRepository.init(this)
        PluginRegistry.init(this)
    }
}
