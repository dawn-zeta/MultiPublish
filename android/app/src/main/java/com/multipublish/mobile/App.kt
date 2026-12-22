package com.multipublish.mobile

import android.app.Application
import com.multipublish.mobile.data.AppRepository

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        AppRepository.init(this)
    }
}
