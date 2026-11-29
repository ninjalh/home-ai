package kr.home.finder

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** 폰을 껐다 켜거나 앱을 업데이트해도 폰 찾기가 다시 켜지게 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (c.getSharedPreferences("f", Context.MODE_PRIVATE).getString("name", "").isNullOrEmpty()) return
        try { FinderService.start(c) } catch (e: Exception) {}
    }
}
