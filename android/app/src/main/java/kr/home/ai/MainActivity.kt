package kr.home.ai

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/**
 * 우리집 AI 앱: 화면과 대화는 GitHub Pages 의 웹 앱을 그대로 띄우고,
 * 호출어 듣기와 화면 밝기 조절만 앱(네이티브)이 맡음.
 */
class MainActivity : Activity() {
    companion object {
        const val APP_URL = "https://ninjalh.github.io/home-ai/?app=1"
        const val MODEL_BASE = "https://ninjalh.github.io/home-ai/ko-model/"
        val MODEL_FILES = listOf(
            Triple("encoder.onnx", listOf("encoder.onnx.part0", "encoder.onnx.part1", "encoder.onnx.part2"), 126968852L),
            Triple("decoder.onnx", listOf("decoder.onnx"), 2844692L),
            Triple("joiner.onnx", listOf("joiner.onnx"), 2581421L),
            Triple("tokens.txt", listOf("tokens.txt"), 60246L),
            Triple("bpe.vocab", listOf("bpe.vocab"), 132232L),
        )
    }

    private lateinit var web: WebView
    private val main = Handler(Looper.getMainLooper())
    private var engine: WakeEngine? = null
    private var wantWake = false
    @Volatile private var level = 0f
    private val exec = Executors.newSingleThreadExecutor() // 호출어 시작/멈춤 순서 보장
    @Volatile private var pendingHotwords = ""
    private val bt by lazy { Bt(applicationContext) }
    private val media by lazy { Media(this) }
    private val presence by lazy { Presence(applicationContext) }
    private val phone by lazy { Phone(applicationContext) }
    private val updater by lazy { Updater(this) { m -> status(m) } }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        web = WebView(this)
        setContentView(web)
        hideBars()
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        web.webViewClient = WebViewClient()
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                // 웹 앱의 대화용 마이크 (호출어가 인식된 뒤에만 Gemini 로 전송됨)
                main.post { request.grant(request.resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }.toTypedArray()) }
            }
        }
        web.addJavascriptInterface(Bridge(), "HomeAIApp")
        val need = mutableListOf(Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 31) need.add(Manifest.permission.BLUETOOTH_CONNECT)
        val missing = need.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) {
            requestPermissions(missing.toTypedArray(), 1)
        }
        try { startForegroundService(android.content.Intent(this, MicService::class.java)) } catch (_: Exception) {}
        web.loadUrl(APP_URL)
        // 재부팅·업데이트 뒤: 아이 잠금을 켜 둔 상태였으면 바로 다시 잠금
        main.postDelayed({ Kiosk.resume(this) }, 1500)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        web.reload()
    }

    private fun hideBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) { super.onWindowFocusChanged(hasFocus); if (hasFocus) hideBars() }

    override fun onPause() { super.onPause(); exec.execute { engine?.stop() } }
    override fun onResume() {
        super.onResume()
        // 안드로이드가 오래 안 쓴 앱의 권한을 끈 경우 다시 요청
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
        exec.execute { if (wantWake) { fixAudio(); engine?.start() } }
    }
    override fun onDestroy() { try { stopService(android.content.Intent(this, MicService::class.java)) } catch (_: Exception) {}; exec.execute { engine?.stop() }; web.destroy(); super.onDestroy() }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() { if (web.canGoBack()) web.goBack() }

    /** 마이크가 '음소거'로 남아 있거나 통화 모드에 걸려 있으면 풀어 줌 (대화 중 웹 마이크가 남긴 상태) */
    @Volatile private var audioNote = ""
    private fun fixAudio() {
        try {
            val am = getSystemService(AUDIO_SERVICE) as android.media.AudioManager
            val was = "음소거 " + (if (am.isMicrophoneMute) "켜짐" else "꺼짐") + ", 모드 " + am.mode
            if (am.isMicrophoneMute) am.isMicrophoneMute = false
            if (am.mode != android.media.AudioManager.MODE_NORMAL) am.mode = android.media.AudioManager.MODE_NORMAL
            audioNote = was + " → 음소거 " + (if (am.isMicrophoneMute) "켜짐" else "꺼짐") + ", 모드 " + am.mode
        } catch (e: Exception) { audioNote = "확인 실패 " + e.message }
    }
    /** 통화 모드(3)나 음소거에 걸려 있으면 풀고 true */
    private fun modeStuck(): Boolean = try {
        val am = getSystemService(AUDIO_SERVICE) as android.media.AudioManager
        if (am.mode != android.media.AudioManager.MODE_NORMAL || am.isMicrophoneMute) { fixAudio(); true } else false
    } catch (_: Exception) { false }
    private fun audioNow(): String = try { val am = getSystemService(AUDIO_SERVICE) as android.media.AudioManager; "모드 " + am.mode + (if (am.isMicrophoneMute) ", 음소거" else "") } catch (_: Exception) { "?" }
    /** 지금 마이크를 쓰는 녹음 목록: 다른 앱 수, 우리 녹음이 안드로이드에 의해 무음 처리됐는지 */
    private fun recInfo(): String = try {
        val am = getSystemService(AUDIO_SERVICE) as android.media.AudioManager
        val l = am.activeRecordingConfigurations
        "녹음 " + l.size + "개" + l.joinToString("") { c -> " [소스 " + c.clientAudioSource + (if (Build.VERSION.SDK_INT >= 29 && c.isClientSilenced) " 무음처리됨" else "") + "]" }
    } catch (e: Exception) { "확인 실패" }
    private fun js(code: String) = main.post { web.evaluateJavascript(code, null) }
    private fun status(msg: String) = js("window.onAppStatus && window.onAppStatus(${JSONObject.quote(msg)})")

    private val modelDir get() = File(filesDir, "ko-model")

    private fun modelReady() = MODEL_FILES.all { (name, _, size) -> File(modelDir, name).length() == size }

    private fun download() {
        modelDir.mkdirs()
        val total = MODEL_FILES.sumOf { it.third }
        var got = 0L
        for ((name, parts, size) in MODEL_FILES) {
            val out = File(modelDir, name)
            if (out.length() == size) { got += size; continue }
            val tmp = File(modelDir, "$name.tmp")
            tmp.outputStream().use { os ->
                for (part in parts) {
                    var tries = 0
                    while (true) {
                        try {
                            val c = URL(MODEL_BASE + part).openConnection() as HttpURLConnection
                            c.connectTimeout = 20000; c.readTimeout = 30000
                            if (c.responseCode != 200) throw Exception("HTTP ${c.responseCode}")
                            val start = got
                            c.inputStream.use { ins ->
                                val b = ByteArray(1 shl 16)
                                var lastPct = -1
                                while (true) {
                                    val r = ins.read(b); if (r < 0) break
                                    os.write(b, 0, r); got += r
                                    val pct = (got * 100 / total).toInt()
                                    if (pct != lastPct) { lastPct = pct; status("호출어 모델 받는 중… $pct%") }
                                }
                            }
                            break
                        } catch (e: Exception) {
                            if (++tries > 3) throw Exception("모델을 받지 못했어요 (${e.message}). 와이파이를 확인해 주세요.")
                            Thread.sleep(2000L * tries)
                        }
                    }
                }
            }
            if (tmp.length() != size) { tmp.delete(); throw Exception("모델 파일 크기가 맞지 않아요. 앱을 다시 열어 주세요.") }
            tmp.renameTo(out)
        }
    }

    inner class Bridge {
        @JavascriptInterface fun version(): String = try { packageManager.getPackageInfo(packageName, 0).versionName ?: "" } catch (e: Exception) { "" }

        /** 모델 준비 (처음에는 내려받기). 끝나면 onAppReady(ok, message) 호출 */
        @JavascriptInterface fun prepare() {
            thread(name = "prepare") {
                try {
                    if (!modelReady()) download()
                    status("호출어 모델 불러오는 중…")
                    if (engine == null) {
                        val vm = VoiceMatch(File(filesDir, "voice")).also { it.load() }
                        val e = WakeEngine(modelDir, vm,
                            onText = { t, f -> js("window.onAppWake && window.onAppWake(${JSONObject.quote(t)}, $f)") },
                            onLevel = { level = it },
                            onVoice = { sc -> js("window.onAppVoice && window.onAppVoice($sc)") },
                            onEnroll = { ok, msg -> js("window.onAppEnroll && window.onAppEnroll($ok, ${JSONObject.quote(msg)}, ${vm.count})") },
                            onMic = { st -> js("window.onAppMic && window.onAppMic(${JSONObject.quote(st)})") },
                            onClap = { js("window.onAppClap && window.onAppClap()") },
                            onPcm = { pcm, n ->
                                val bb = java.nio.ByteBuffer.allocate(n * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                                for (i in 0 until n) bb.putShort(pcm[i])
                                js("window.onAppPcm&&onAppPcm('" + android.util.Base64.encodeToString(bb.array(), android.util.Base64.NO_WRAP) + "')")
                            },
                            modeCheck = { modeStuck() })
                        e.load()
                        e.hotwords = pendingHotwords
                        try { e.inputs = (getSystemService(AUDIO_SERVICE) as android.media.AudioManager).getDevices(android.media.AudioManager.GET_DEVICES_INPUTS).toList() } catch (_: Exception) {}
                        engine = e
                    }
                    js("window.onAppReady && window.onAppReady(true, '')")
                } catch (e: Throwable) {
                    js("window.onAppReady && window.onAppReady(false, ${JSONObject.quote(e.message ?: e.toString())})")
                }
            }
        }

        /** 호출어 듣기 시작/멈춤. 대화 중에는 웹 앱이 마이크를 써야 하므로 멈춤 */
        @JavascriptInterface fun startWake() { exec.execute { wantWake = true; fixAudio(); engine?.start() } }
        @JavascriptInterface fun stopWake() { exec.execute { wantWake = false; engine?.stop(); js("window.onAppWakeStopped && window.onAppWakeStopped()") } }
        @JavascriptInterface fun level(): Float = level
        /** 업데이트 확인: force 면 결과를 항상 알려 줌. 설치 전에 화면 고정을 풂 (설치 화면이 막히지 않게) */
        @JavascriptInterface fun checkUpdate(force: Boolean) { thread { val r = updater.check(force) { try { stopLockTask() } catch (_: Exception) {} }; if (r.isNotEmpty()) js("window.onAppUpdate&&onAppUpdate(" + JSONObject.quote(r) + ")") } }
        @JavascriptInterface fun setMicGain(g: Float) { exec.execute { engine?.preGain = g.coerceIn(1f, 10f) } }
        /** 최근 5초 동안 호출어 마이크에 들어온 소리를 다운로드 폴더에 WAV 로 저장. 성공하면 파일 이름 */
        @JavascriptInterface fun saveLastAudio(): String = try {
            val pcm = engine?.lastAudio() ?: ShortArray(0)
            val bb = java.nio.ByteBuffer.allocate(44 + pcm.size * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            bb.put("RIFF".toByteArray()).putInt(36 + pcm.size * 2).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16)
            bb.put("data".toByteArray()).putInt(pcm.size * 2); for (v in pcm) bb.putShort(v)
            val name = "ddakji-" + java.text.SimpleDateFormat("MMdd-HHmmss", java.util.Locale.KOREA).format(java.util.Date()) + ".wav"
            val cv = android.content.ContentValues().apply { put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name); put(android.provider.MediaStore.MediaColumns.MIME_TYPE, "audio/wav"); put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, "Download") }
            val uri = contentResolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv)!!
            contentResolver.openOutputStream(uri)!!.use { it.write(bb.array()) }
            name
        } catch (e: Exception) { "" }
        /** 대화 중 앱 마이크 소리를 웹으로 넘기기 (웹 마이크 대신) */
        @JavascriptInterface fun setForward(on: Boolean) { exec.execute { val e = engine ?: return@execute; e.forward = on; if (on) { wantWake = true; fixAudio(); e.start() } } }
        @JavascriptInterface fun setClap(on: Boolean) { exec.execute { engine?.clapOn = on } }
        /** 마이크 종류 바꾸기 (다음 듣기부터): 0 음성 인식용, 1 일반, 2 일반+자동 키움 */
        @JavascriptInterface fun setMicSource(n: Int) { exec.execute { engine?.let { e -> e.source = n.coerceIn(0, 3); if (e.isRunning) { e.stop(); e.start() } } } }
        /** 마지막으로 부른 뒤 가장 큰 소리 (부르면 0 으로) */
        @JavascriptInterface fun peakLevel(): Float { val p = engine?.peak ?: 0f; engine?.peak = 0f; return p }
        @JavascriptInterface fun micInfo(): String = JSONObject().put("state", engine?.micState ?: "엔진 없음").put("restarts", engine?.micRestarts ?: 0).put("chosen", engine?.chosen ?: "").put("audio", audioNote).put("now", audioNow()).put("forward", engine?.forward == true).put("rec", recInfo()).put("lock", try { (getSystemService(ACTIVITY_SERVICE) as android.app.ActivityManager).lockTaskModeState } catch (_: Exception) { -1 }).put("running", engine?.isRunning == true)
            .put("permission", checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED).toString()
        /** 아이 잠금: 화면 고정(앱 고정). 기기 관리자면 전원 메뉴까지 숨김(Kiosk.kt). 풀 때는 앱 안에서 부모 PIN 뒤에만 */
        @JavascriptInterface fun lockStart() { main.post { Kiosk.start(this@MainActivity) } }
        @JavascriptInterface fun lockStop() { main.post { Kiosk.stop(this@MainActivity) } }
        @JavascriptInterface fun kioskInfo(): String = Kiosk.info(this@MainActivity)
        /** 부모 PIN 확인 뒤 설정에서만: 기기 관리자 완전히 내려놓기 */
        @JavascriptInterface fun kioskRelease(): Boolean = try { java.util.concurrent.FutureTask { Kiosk.release(this@MainActivity) }.also { main.post(it) }.get() } catch (e: Exception) { false }
        @JavascriptInterface fun lockState(): Int = try { (getSystemService(ACTIVITY_SERVICE) as android.app.ActivityManager).lockTaskModeState } catch (e: Exception) { -1 }
        /** 아이 폰 찾기: 결과는 window.onAppBt(id, json) 으로 (비동기 결과 공통 통로) */
        @JavascriptInterface fun phoneRing(id: Int, name: String, stop: Boolean) { thread { val r = try { phone.ring(name, stop) } catch (e: Exception) { JSONObject().put("ok", false).put("message", e.toString()) }; js("window.onAppBt&&onAppBt($id," + JSONObject.quote(r.toString()) + ")") } }
        /** 음악(지니뮤직) 조절: 결과는 JSON 문자열 */
        @JavascriptInterface fun mediaKey(action: String): String = try { media.key(action).toString() } catch (e: Exception) { JSONObject().put("ok", false).put("message", e.toString()).toString() }
        @JavascriptInterface fun mediaSearch(q: String): String = try { media.search(q).toString() } catch (e: Exception) { JSONObject().put("ok", false).put("message", e.toString()).toString() }
        @JavascriptInterface fun mediaVolume(level: Int, delta: Int): String = try { media.volume(level, delta).toString() } catch (e: Exception) { JSONObject().put("ok", false).put("message", e.toString()).toString() }
        @JavascriptInterface fun mediaPauseIfPlaying(): Boolean = try { media.pauseIfPlaying() } catch (e: Exception) { false }
        @JavascriptInterface fun mediaInfo(): String = try { JSONObject().put("playing", media.playing()).put("genie", media.genieInstalled()).toString() } catch (e: Exception) { "{}" }
        /** 블루투스: 페어링된 기기 목록(JSON), 연결/해제는 결과를 window.onAppBt(id, json) 으로 돌려줌 */
        @JavascriptInterface fun presenceCheck(id: Int, ips: String) { thread { val r = try { presence.check(ips) } catch (e: Exception) { JSONObject().put("error", e.toString()) }; js("window.onAppPresence&&onAppPresence($id," + JSONObject.quote(r.toString()) + ")") } }

        @JavascriptInterface fun btList(): String = try { bt.list().toString() } catch (e: Exception) { "{\"ok\":false}" }
        @JavascriptInterface fun btConnect(id: Int, name: String) { thread { val r = try { bt.connect(name) } catch (e: Exception) { JSONObject().put("ok", false).put("message", e.toString()) }; js("window.onAppBt&&onAppBt($id," + JSONObject.quote(r.toString()) + ")") } }
        @JavascriptInterface fun btDisconnect(id: Int, name: String) { thread { val r = try { bt.disconnect(name) } catch (e: Exception) { JSONObject().put("ok", false).put("message", e.toString()) }; js("window.onAppBt&&onAppBt($id," + JSONObject.quote(r.toString()) + ")") } }
        /** 호출어 목록 (줄바꿈으로 구분). 다음 듣기 시작부터 적용 */
        @JavascriptInterface fun setHotwords(words: String) { exec.execute { engine?.hotwords = words; pendingHotwords = words } }

        /** 가족 목소리 등록: 다음 한 마디를 녹음 (결과는 onAppEnroll) */
        @JavascriptInterface fun enroll() { exec.execute { engine?.let { it.enrolling = true; it.start() } } }
        @JavascriptInterface fun voiceCount(): Int = engine?.voice?.count ?: 0
        @JavascriptInterface fun voiceThreshold(): Float = engine?.voice?.threshold ?: 0f
        @JavascriptInterface fun voiceClear() { exec.execute { engine?.voice?.clear() } }
        /** 목소리 비교 민감도 (1.5 낮음 ~ 1.9 높음) */
        @JavascriptInterface fun voiceFactor(f: Float) { exec.execute { engine?.voice?.let { it.factor = f.coerceIn(1.2f, 2.2f); it.recalc() } } }

        /** 화면 밝기 (0~1, 음수면 기기 설정을 따름) */
        @JavascriptInterface fun setBrightness(v: Float) {
            main.post {
                val lp = window.attributes
                lp.screenBrightness = if (v < 0) WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE else v.coerceIn(0.01f, 1f)
                window.attributes = lp
            }
        }
    }
}
