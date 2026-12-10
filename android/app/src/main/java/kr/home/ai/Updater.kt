package kr.home.ai

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.os.Build
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * 스스로 업데이트: GitHub 릴리스 'app' 의 버전 번호가 지금보다 크면 APK 를 받아 설치 화면을 띄움.
 * 안드로이드는 스토어 밖 앱을 사람 확인 없이 설치하지 못하게 하므로 "업데이트"(설치) 버튼은 한 번 눌러야 함.
 */
class Updater(private val act: Activity, private val onStatus: (String) -> Unit) {
    companion object {
        const val API = "https://api.github.com/repos/ninjalh/home-ai/releases/tags/app"
        const val ACTION = "kr.home.ai.INSTALL_STATUS"
    }
    @Volatile var busy = false

    private fun current(): Long = try {
        val pi = act.packageManager.getPackageInfo(act.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else @Suppress("DEPRECATION") pi.versionCode.toLong()
    } catch (e: Exception) { 0 }

    /** 백그라운드 스레드에서 부를 것. 새 버전 번호 (없으면 0) */
    fun latest(): Long {
        val c = URL(API).openConnection() as HttpURLConnection
        c.setRequestProperty("Accept", "application/vnd.github+json"); c.connectTimeout = 15000; c.readTimeout = 15000
        val j = JSONObject(c.inputStream.bufferedReader().readText())
        val m = Regex("""1\.0\.(\d+)""").find(j.optString("body")) ?: return 0
        return m.groupValues[1].toLong()
    }

    fun check(force: Boolean, beforeInstall: () -> Unit): String {
        if (busy) return "이미 업데이트 중이에요"
        busy = true
        try {
            val now = current(); val v = latest()
            if (v <= now) { return if (force) "최신 버전이에요 (1.0.$now)" else "" }
            onStatus("새 버전 1.0.$v 받는 중…")
            val f = File(act.cacheDir, "update.apk")
            val c = URL("https://github.com/ninjalh/home-ai/releases/download/app/home-ai.apk").openConnection() as HttpURLConnection
            c.instanceFollowRedirects = true; c.connectTimeout = 20000; c.readTimeout = 60000
            c.inputStream.use { inp -> f.outputStream().use { inp.copyTo(it) } }
            act.runOnUiThread { beforeInstall(); install(f) }
            // 기기 관리자(아이 잠금 키오스크)면 안드로이드가 확인 없이 바로 설치하고, 끝나면 딱지가 다시 켜짐
            return if (Kiosk.isOwner(act)) "새 버전 1.0.$v 설치 중이에요. 잠시 뒤 딱지가 다시 켜져요" else "새 버전 1.0.$v 설치 화면을 띄웠어요"
        } catch (e: Exception) {
            return if (force) "업데이트 확인 실패: " + e.message else ""
        } finally { busy = false }
    }

    private fun install(f: File) {
        val pi = act.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        val id = pi.createSession(params)
        pi.openSession(id).use { s ->
            s.openWrite("app", 0, f.length()).use { out -> f.inputStream().use { it.copyTo(out) }; s.fsync(out) }
            act.registerReceiver(object : BroadcastReceiver() {
                override fun onReceive(c: Context, i: Intent) {
                    when (i.getIntExtra(PackageInstaller.EXTRA_STATUS, -99)) {
                        PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                            @Suppress("DEPRECATION") val confirm = i.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                            try { act.startActivity(confirm!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { onStatus("설치 화면을 열지 못했어요") }
                        }
                        PackageInstaller.STATUS_SUCCESS -> {}
                        else -> { onStatus("업데이트 설치 안 됨: " + (i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "")); try { act.unregisterReceiver(this) } catch (_: Exception) {} }
                    }
                }
            }, IntentFilter(ACTION))
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            s.commit(PendingIntent.getBroadcast(act, id, Intent(ACTION).setPackage(act.packageName), flags).intentSender)
        }
    }
}
