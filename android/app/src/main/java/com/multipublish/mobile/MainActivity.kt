package com.multipublish.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import com.multipublish.mobile.data.AppRepository
import com.multipublish.mobile.ui.MainScreen
import com.multipublish.mobile.ui.MpTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AppRepository.init(this)
        setContent {
            MpTheme {
                MainScreen()
            }
        }
    }
}
