package kr.home.ai

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/** 마이크를 쓰는 앱임을 안드로이드에 알려서, 화면 고정·어두운 화면 중에도 마이크 소리가 끊기지 않게 함 */
class MicService : Service() {
    override fun onBind(i: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("mic", "딱지 듣기", NotificationManager.IMPORTANCE_MIN))
        val n = Notification.Builder(this, "mic").setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("딱지가 호출어를 기다리는 중").setContentText("소리는 태블릿 안에서만 처리돼요").setOngoing(true).build()
        if (Build.VERSION.SDK_INT >= 30) startForeground(7, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE) else startForeground(7, n)
        return START_STICKY
    }
}
