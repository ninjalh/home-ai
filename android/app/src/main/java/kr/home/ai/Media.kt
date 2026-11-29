package kr.home.ai

import android.app.Activity
import android.app.SearchManager
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.view.KeyEvent
import org.json.JSONObject

/**
 * 지니뮤직(또는 마지막으로 음악을 튼 앱) 조절.
 * 재생/멈춤/다음/이전은 안드로이드 미디어 버튼 신호로, 노래 검색 재생은 지니뮤직에 검색 재생 요청으로 보냄.
 */
class Media(private val act: Activity) {
    companion object { const val GENIE = "com.ktmusic.geniemusic" }
    private val am = act.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val main = Handler(Looper.getMainLooper())

    private fun send(code: Int) {
        val t = SystemClock.uptimeMillis()
        am.dispatchMediaKeyEvent(KeyEvent(t, t, KeyEvent.ACTION_DOWN, code, 0))
        am.dispatchMediaKeyEvent(KeyEvent(t, t, KeyEvent.ACTION_UP, code, 0))
    }

    fun playing(): Boolean = am.isMusicActive
    fun genieInstalled(): Boolean = act.packageManager.getLaunchIntentForPackage(GENIE) != null

    /** 잠깐 뒤 우리 앱을 다시 앞으로 (지니뮤직 화면이 덮었을 때) */
    private fun comeBack(delay: Long) {
        main.postDelayed({
            try { act.startActivity(Intent(act, act.javaClass).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) {}
        }, delay)
    }

    private fun openGenie(): Boolean {
        val i = act.packageManager.getLaunchIntentForPackage(GENIE) ?: return false
        act.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return true
    }

    /** 대화 시작할 때: 음악이 나오고 있으면 잠시 멈추고 true */
    fun pauseIfPlaying(): Boolean {
        if (!am.isMusicActive) return false
        send(KeyEvent.KEYCODE_MEDIA_PAUSE); return true
    }

    fun key(action: String): JSONObject {
        val code = when (action) {
            "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
            "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
            "stop" -> KeyEvent.KEYCODE_MEDIA_PAUSE
            "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
            "previous" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            else -> return JSONObject().put("ok", false).put("message", "모르는 동작: $action")
        }
        send(code)
        if (action == "play") {
            // 재생할 음악 앱이 없으면(지니뮤직이 꺼져 있으면) 지니뮤직을 열고 다시 재생
            main.postDelayed({
                if (!am.isMusicActive && openGenie()) {
                    main.postDelayed({ send(KeyEvent.KEYCODE_MEDIA_PLAY) }, 3000)
                    comeBack(4500)
                }
            }, 1500)
        }
        return JSONObject().put("ok", true)
    }

    fun search(q: String): JSONObject {
        if (!genieInstalled()) return JSONObject().put("ok", false).put("message", "태블릿에 지니뮤직이 없어요")
        val i = Intent(MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH).setPackage(GENIE)
            .putExtra(SearchManager.QUERY, q).putExtra(MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/*")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (i.resolveActivity(act.packageManager) != null) {
            act.startActivity(i)
            comeBack(5000)
            return JSONObject().put("ok", true).put("message", "지니뮤직에 '$q' 재생을 요청했어요")
        }
        openGenie()
        return JSONObject().put("ok", false).put("message", "지니뮤직이 말로 검색해서 틀기를 지원하지 않아서 지니뮤직 앱만 열었어요. 재생, 멈춤, 다음 곡은 말로 할 수 있어요")
    }

    /** level 0~100 이면 그 크기로, 아니면 delta(+1/-1) 만큼 */
    fun volume(level: Int, delta: Int): JSONObject {
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        if (level in 0..100) am.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(level / 100f * max), 0)
        else if (delta != 0) {
            val cur = am.getStreamVolume(AudioManager.STREAM_MUSIC)
            val step = maxOf(1, max / 7)
            am.setStreamVolume(AudioManager.STREAM_MUSIC, (cur + delta * step).coerceIn(0, max), 0)
        }
        val now = Math.round(am.getStreamVolume(AudioManager.STREAM_MUSIC) * 100f / max)
        return JSONObject().put("ok", true).put("volume", now)
    }
}
