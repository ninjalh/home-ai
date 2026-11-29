package kr.home.finder

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress

/**
 * 집 와이파이에서 태블릿이 보내는 "폰 찾기" 신호(UDP 47833)를 기다림.
 * 신호: "HOMEAI-FIND|이름" → 이름이 맞으면 알람 소리로 크게 울리고 "HOMEAI-RINGING|이름" 으로 답함.
 * 집 안 와이파이에서만 오가며 인터넷으로는 아무것도 보내지 않음.
 */
class FinderService : Service() {
    companion object {
        const val PORT = 47833
        const val CH_WAIT = "wait"
        const val CH_RING = "ring"
        const val ACTION_STOP = "kr.home.finder.STOP"
        const val ACTION_TEST = "kr.home.finder.TEST"
        fun norm(s: String) = s.lowercase().replace(Regex("\\s"), "")
        fun start(ctx: Context) {
            val i = Intent(ctx, FinderService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }
    }

    private val main = Handler(Looper.getMainLooper())
    @Volatile private var running = false
    private var sock: DatagramSocket? = null
    private var mlock: WifiManager.MulticastLock? = null
    private var player: MediaPlayer? = null
    private var savedVol = -1
    private var ringWake: PowerManager.WakeLock? = null
    private var screenRx: BroadcastReceiver? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_WAIT, "폰 찾기 대기", NotificationManager.IMPORTANCE_MIN))
        nm.createNotificationChannel(NotificationChannel(CH_RING, "폰 찾기 울림", NotificationManager.IMPORTANCE_HIGH))
    }

    private fun name() = getSharedPreferences("f", MODE_PRIVATE).getString("name", "") ?: ""

    private fun waitNote(): Notification =
        Notification.Builder(this, CH_WAIT)
            .setSmallIcon(android.R.drawable.ic_lock_silent_mode_off)
            .setContentTitle("폰 찾기 켜짐")
            .setContentText("집 태블릿에서 '${name()} 폰 찾아줘' 하면 울려요")
            .setOngoing(true)
            .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
            .build()

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, waitNote(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(1, waitNote())
        when (intent?.action) {
            ACTION_STOP -> stopRing()
            ACTION_TEST -> ring()
        }
        if (!running) listen()
        return START_STICKY
    }

    private fun listen() {
        running = true
        try {
            val wm = applicationContext.getSystemService(WIFI_SERVICE) as WifiManager
            mlock = wm.createMulticastLock("finder").apply { setReferenceCounted(false); acquire() }
        } catch (e: Exception) {}
        Thread {
            while (running) {
                try {
                    val s = DatagramSocket(null).apply { reuseAddress = true; broadcast = true; bind(InetSocketAddress(PORT)) }
                    sock = s
                    val buf = ByteArray(512)
                    while (running) {
                        val p = DatagramPacket(buf, buf.size)
                        s.receive(p)
                        val msg = String(p.data, 0, p.length, Charsets.UTF_8)
                        val parts = msg.split("|")
                        if (parts.size < 2) continue
                        val me = name()
                        if (me.isEmpty() || norm(parts[1]) != norm(me)) continue
                        when (parts[0]) {
                            "HOMEAI-FIND" -> {
                                val reply = "HOMEAI-RINGING|$me".toByteArray(Charsets.UTF_8)
                                try { s.send(DatagramPacket(reply, reply.size, p.address, p.port)) } catch (e: Exception) {}
                                main.post { ring() }
                            }
                            "HOMEAI-STOP" -> main.post { stopRing() }
                        }
                    }
                } catch (e: Exception) {
                    try { sock?.close() } catch (x: Exception) {}
                    if (running) Thread.sleep(3000) // 와이파이가 바뀌면 다시 시작
                }
            }
        }.start()
    }

    /** 무음·진동 모드여도 알람 소리로 최대 크기로 45초 울림. 화면을 켜거나 잠금을 풀면 멈춤 */
    private fun ring() {
        if (player != null) return
        val am = getSystemService(AUDIO_SERVICE) as AudioManager
        savedVol = am.getStreamVolume(AudioManager.STREAM_ALARM)
        try { am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0) } catch (e: Exception) {}
        val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        try {
            player = MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                setDataSource(this@FinderService, uri)
                isLooping = true
                prepare(); start()
            }
        } catch (e: Exception) { player = null }
        try {
            val v = getSystemService(VIBRATOR_SERVICE) as Vibrator
            v.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 800, 400), 0))
        } catch (e: Exception) {}
        ringWake = (getSystemService(POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "finder:ring").apply { acquire(60_000) }
        val stopPi = PendingIntent.getService(this, 1, Intent(this, FinderService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(this, CH_RING)
            .setSmallIcon(android.R.drawable.ic_lock_silent_mode_off)
            .setContentTitle("여기 있어요! 🔔")
            .setContentText("눌러서 멈추기")
            .setContentIntent(stopPi)
            .addAction(Notification.Action.Builder(null, "멈추기", stopPi).build())
            .setCategory(Notification.CATEGORY_ALARM)
            .build()
        try { getSystemService(NotificationManager::class.java).notify(2, n) } catch (e: Exception) {}
        val t0 = System.currentTimeMillis()
        // 알림 때문에 화면이 저절로 켜지는 경우는 무시하고, 3초 뒤부터 화면을 켜거나 잠금을 풀면 멈춤
        screenRx = object : BroadcastReceiver() { override fun onReceive(c: Context, i: Intent) { if (i.action == Intent.ACTION_USER_PRESENT || System.currentTimeMillis() - t0 > 3000) stopRing() } }
        registerReceiver(screenRx, IntentFilter().apply { addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_USER_PRESENT) })
        main.postDelayed({ stopRing() }, 45_000)
    }

    private fun stopRing() {
        main.removeCallbacksAndMessages(null)
        try { player?.stop(); player?.release() } catch (e: Exception) {}
        player = null
        try { (getSystemService(VIBRATOR_SERVICE) as Vibrator).cancel() } catch (e: Exception) {}
        if (savedVol >= 0) { try { (getSystemService(AUDIO_SERVICE) as AudioManager).setStreamVolume(AudioManager.STREAM_ALARM, savedVol, 0) } catch (e: Exception) {}; savedVol = -1 }
        try { screenRx?.let { unregisterReceiver(it) } } catch (e: Exception) {}
        screenRx = null
        try { ringWake?.let { if (it.isHeld) it.release() } } catch (e: Exception) {}
        ringWake = null
        try { getSystemService(NotificationManager::class.java).cancel(2) } catch (e: Exception) {}
    }

    override fun onDestroy() {
        running = false
        stopRing()
        try { sock?.close() } catch (e: Exception) {}
        try { mlock?.release() } catch (e: Exception) {}
        super.onDestroy()
    }
}
