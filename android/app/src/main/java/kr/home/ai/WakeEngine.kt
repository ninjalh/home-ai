package kr.home.ai

import android.annotation.SuppressLint
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import com.k2fsa.sherpa.onnx.EndpointConfig
import com.k2fsa.sherpa.onnx.EndpointRule
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import java.io.File
import kotlin.concurrent.thread
import kotlin.math.sqrt

/**
 * 호출어 듣기: 휴대폰 음성 비서처럼 가공 안 된 마이크 소리(VOICE_RECOGNITION)를 받아
 * 태블릿 안에서 한국어 음성 인식(sherpa-onnx, 네이티브)으로 받아 적고, 글자를 웹 화면에 넘김.
 * 소리는 어디에도 전송하지 않음.
 */
class WakeEngine(
    private val modelDir: File,
    val voice: VoiceMatch,
    private val onText: (String, Boolean) -> Unit,
    private val onLevel: (Float) -> Unit,
    private val onVoice: (Float) -> Unit,
    private val onEnroll: (Boolean, String) -> Unit,
    private val onMic: (String) -> Unit = {},
    private val onClap: () -> Unit = {},
    /** 대화 중: 이 마이크 소리(16kHz PCM16)를 그대로 웹 앱으로 넘김 (웹 마이크를 쓰면 통화 모드에 걸려 소리가 죽음) */
    private val onPcm: (ShortArray, Int) -> Unit = { _, _ -> },
    /** 통화 모드에 걸려 있으면 풀고 true (그러면 마이크를 다시 엶) */
    private val modeCheck: () -> Boolean = { false },
) {
    /** 손뼉 두 번으로 부르기 */
    @Volatile var clapOn = true
    @Volatile var forward = false
    // 손뼉: 10ms 단위로 갑자기 커졌다가 0.15초 안에 작아지는 소리 두 번 (0.15~0.8초 간격)
    private var cFloor = 0.002f; private var cPrev = 0f; private var cHot = 0; private var cPeakT = 0L
    private var cFirst = 0L; private var cLastFire = -100000L; private var cT = 0L
    private fun clapFeed(f: FloatArray, n: Int) {
        var i = 0
        while (i + 160 <= n) {
            var s = 0.0; for (k in i until i + 160) s += f[k] * f[k]
            val r = Math.sqrt(s / 160).toFloat(); cT += 10
            val thr = maxOf(0.012f, cFloor * 10f)
            if (cHot == 0) {
                if (r > thr && r > cPrev * 4f) { cHot = 1; cPeakT = cT }
            } else {
                cHot++
                if (r < thr * 0.35f) { // 빨리 작아짐 = 손뼉
                    if (cHot <= 15) {
                        val gap = cPeakT - cFirst
                        if (cFirst > 0 && gap in 150..800 && cT - cLastFire > 2500) { cLastFire = cT; cFirst = 0; onClap() }
                        else cFirst = cPeakT
                    }
                    cHot = 0
                } else if (cHot > 25) cHot = 0 // 길게 이어지면 말소리나 음악
            }
            if (cHot == 0) cFloor = if (r < cFloor) cFloor * 0.9f + r * 0.1f else cFloor * 0.995f + r * 0.005f
            cPrev = r; i += 160
        }
    }
    @Volatile var micState = "꺼짐"; private set
    /** 0 음성 인식용, 1 일반 마이크, 2 일반 마이크 + 자동 소리 키움(AGC) */
    @Volatile var source = 0
    @Volatile var peak = 0f
    /** 설정의 '마이크 소리 키우기' 배수 (모든 처리 전에 곱함) */
    @Volatile var preGain = 1f
    /** 태블릿의 입력 장치 목록 (앱이 넣어 줌) */
    @Volatile var inputs: List<AudioDeviceInfo> = emptyList()
    @Volatile var chosen = ""
    private var pick: Pair<Int, AudioDeviceInfo?>? = null; private var pickAt = 0L
    private val SRC = linkedMapOf(MediaRecorder.AudioSource.MIC to "일반", MediaRecorder.AudioSource.VOICE_RECOGNITION to "음성인식", MediaRecorder.AudioSource.CAMCORDER to "동영상",
        MediaRecorder.AudioSource.VOICE_COMMUNICATION to "통화", MediaRecorder.AudioSource.UNPROCESSED to "원음")
    private fun devName(d: AudioDeviceInfo?): String = if (d == null) "기본" else when (d.type) {
        AudioDeviceInfo.TYPE_BUILTIN_MIC -> "내장" + (if (d.address.isNullOrEmpty()) "" else "(" + d.address + ")"); AudioDeviceInfo.TYPE_WIRED_HEADSET -> "이어폰"
        AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET -> "USB"; AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "블루투스"; AudioDeviceInfo.TYPE_TELEPHONY -> "전화"; else -> "장치" + d.type }
    /** 0.7초 동안 들어 보고 평균 크기 */
    @SuppressLint("MissingPermission")
    private fun probe(src: Int, dev: AudioDeviceInfo?): Float {
        return try {
            val ar = AudioRecord(src, 16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, 32000)
            if (ar.state != AudioRecord.STATE_INITIALIZED) { ar.release(); return -1f }
            if (dev != null) ar.setPreferredDevice(dev)
            ar.startRecording(); val b = ShortArray(1600); var s = 0.0; var c = 0
            for (k in 0 until 7) { val n = ar.read(b, 0, b.size); if (k >= 2 && n > 0) { for (i in 0 until n) s += (b[i] / 32768.0).let { it * it }; c += n } }
            ar.stop(); ar.release(); if (c == 0) -1f else sqrt(s / c).toFloat()
        } catch (e: Exception) { -1f }
    }
    /** 가장 크게 들리는 마이크 고르기 (10분마다 다시) */
    private fun autoPick(): Pair<Int, AudioDeviceInfo?> {
        val now = System.currentTimeMillis()
        if (modeCheck()) pick = null // 통화 모드에서 고른 마이크는 믿을 수 없음
        pick?.let { if (now - pickAt < 600_000) return it }
        val devs: List<AudioDeviceInfo?> = listOf<AudioDeviceInfo?>(null) + inputs.filter { it.type == AudioDeviceInfo.TYPE_BUILTIN_MIC }
        var best = Pair<Int, AudioDeviceInfo?>(MediaRecorder.AudioSource.MIC, null); var bv = -1f; val log = StringBuilder()
        for ((src, nm) in SRC) for (d in devs) {
            if (!running) return best
            val v = probe(src, d); log.append(nm).append("/").append(devName(d)).append(" ").append("%.4f".format(v)).append("  ")
            if (v > bv * 1.15f) { bv = v; best = Pair(src, d) }
        }
        Log.i("wake", "probe $log")
        chosen = SRC[best.first] + "/" + devName(best.second) + " (" + "%.4f".format(bv) + ")  · 비교: " + log.toString().trim()
        pick = best; pickAt = now; return best
    }
    // 최근 5초 원래 소리 (원인 분석용 파일 저장, 태블릿 안에만)
    private val hist = ShortArray(16000 * 5); private var histPos = 0
    @Synchronized private fun keep(b: ShortArray, n: Int) { for (i in 0 until n) { hist[histPos] = b[i]; histPos = (histPos + 1) % hist.size } }
    @Synchronized fun lastAudio(): ShortArray { val o = ShortArray(hist.size); for (i in hist.indices) o[i] = hist[(histPos + i) % hist.size]; return o }
    @Volatile var micRestarts = 0; private set
    private fun mic(st: String) { micState = st; onMic(st) }
    // 목소리 등록: 다음에 들리는 한 마디를 녹음해 저장
    @Volatile var enrolling = false
    @Volatile private var enrollStarted = 0L
    private var recognizer: OnlineRecognizer? = null
    @Volatile private var running = false
    /** 호출어를 더 잘 듣도록 인식기에 미리 알려 주는 말 (한 줄에 하나) */
    @Volatile var hotwords: String = ""
    private var worker: Thread? = null

    fun load() {
        if (recognizer != null) return
        val config = OnlineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = 16000, featureDim = 80),
            modelConfig = OnlineModelConfig(
                transducer = OnlineTransducerModelConfig(
                    encoder = File(modelDir, "encoder.onnx").absolutePath,
                    decoder = File(modelDir, "decoder.onnx").absolutePath,
                    joiner = File(modelDir, "joiner.onnx").absolutePath,
                ),
                tokens = File(modelDir, "tokens.txt").absolutePath,
                numThreads = 2,
                provider = "cpu",
                debug = false,
                modelingUnit = "bpe",
                bpeVocab = File(modelDir, "bpe.vocab").absolutePath,
            ),
            endpointConfig = EndpointConfig(
                rule1 = EndpointRule(false, 1.2f, 0.0f),
                rule2 = EndpointRule(true, 0.6f, 0.0f),
                rule3 = EndpointRule(false, 0.0f, 8.0f),
            ),
            enableEndpoint = true,
            decodingMethod = "modified_beam_search",
            maxActivePaths = 4,
            hotwordsScore = 3.0f,
        )
        recognizer = OnlineRecognizer(config = config)
    }

    val isRunning get() = running

    @SuppressLint("MissingPermission")
    fun start() {
        if (running) return
        val rec = recognizer ?: return
        running = true
        worker = thread(name = "wake") {
          // 마이크가 멈추거나(다른 앱이 가져감, 오디오 서비스 재시작) 계속 0만 들어오면 다시 열어 봄
          var tries = 0
          while (running) {
            val rate = 16000
            val minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            var dev: AudioDeviceInfo? = null
            // 11/30~12/1 잘 되던 방식 그대로: 음성 인식용 마이크(0, 기본). 1·2 는 일반 마이크 (자동 고르기·번갈아 열기 없음)
            val src = if (source == 1 || source == 2) MediaRecorder.AudioSource.MIC else MediaRecorder.AudioSource.VOICE_RECOGNITION
            chosen = (SRC[src] ?: "?") + "/기본" + (if (source == 2) " + 소리 키움" else "")
            val ar = try {
                AudioRecord(src, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf, rate))
            } catch (e: Exception) { Log.e("wake", "AudioRecord", e); null }
            if (ar != null && dev != null) try { ar.setPreferredDevice(dev) } catch (_: Exception) {}
            if (ar == null || ar.state != AudioRecord.STATE_INITIALIZED) {
                try { ar?.release() } catch (_: Exception) {}
                mic("마이크를 열지 못함 (권한 또는 다른 앱 사용 중) · 다시 시도 " + (++tries) + "번째")
                Thread.sleep(3000); continue
            }
            val stream = rec.createStream(hotwords)
            val buf = ShortArray(1600) // 0.1초
            var last = ""
            var speech = 0.02f
            // 최근 1.5초 소리 (목소리 비교용)
            val ringLen = VoiceMatch.QFRAMES * VoiceMatch.HOP + VoiceMatch.WIN
            val ring = FloatArray(ringLen); var ringFill = 0
            val energy = FloatArray(15); var ePos = 0
            var sinceCheck = 0; var refractoryUntil = 0L
            // 등록용
            val enr = ArrayList<FloatArray>(); var enrSpeech = false; var enrQuiet = 0
            var agc: android.media.audiofx.AutomaticGainControl? = null
            if (source == 2) try { if (android.media.audiofx.AutomaticGainControl.isAvailable()) agc = android.media.audiofx.AutomaticGainControl.create(ar.audioSessionId)?.apply { enabled = true } } catch (_: Exception) {}
            try { ar.startRecording() } catch (e: Exception) {}
            if (ar.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                ar.release(); stream.release()
                mic("마이크 녹음을 시작하지 못함 · 다시 시도 " + (++tries) + "번째"); Thread.sleep(3000); continue
            }
            mic(if (tries == 0) "정상" else "정상 (다시 열어서 복구됨)")
            var zeros = 0; var bad = 0; var broken = false; var modeTick = 0; var wasFwd = false
            try {
                while (running) {
                    val n = ar.read(buf, 0, buf.size)
                    if (n <= 0) { if (++bad >= 20) { broken = true; mic("마이크 읽기 오류 " + n); break }; Thread.sleep(50); continue }
                    bad = 0
                    keep(buf, n)
                    // 1초마다 통화 모드 확인: 걸려 있으면 풀고 마이크를 새로 엶 (걸린 채 연 마이크는 거의 무음)
                    if (++modeTick >= 10) { modeTick = 0; if (modeCheck()) { pick = null; broken = true; mic("통화 모드를 풀고 마이크를 다시 엶"); break } }
                    if (forward) {
                        // 원래 소리 그대로 (키우기는 웹 쪽에서 한 번만 곱함)
                        val out = buf.copyOf(n)
                        var s2 = 0.0
                        for (i in 0 until n) { val v = buf[i] / 32768f; s2 += v * v }
                        val r2 = sqrt(s2 / n).toFloat(); onLevel(r2); if (r2 > peak) peak = r2
                        onPcm(out, n); wasFwd = true
                        continue
                    }
                    if (wasFwd) { wasFwd = false; rec.reset(stream); last = ""; refractoryUntil = System.currentTimeMillis() + 1500 }
                    // 완전한 0 이 5초 넘게 이어지면 마이크가 막힌 것 (안드로이드가 소리를 끊음)
                    var allZero = true; for (i in 0 until n) if (buf[i].toInt() != 0) { allZero = false; break }
                    zeros = if (allZero) zeros + n else 0
                    if (zeros > rate * 5) { broken = true; mic("마이크에서 소리가 안 들어옴 (다른 앱이 마이크를 쓰는 중일 수 있음)"); break }
                    val f = FloatArray(n)
                    var s = 0.0
                    val pg = preGain
                    for (i in 0 until n) { val v = if (pg > 1.01f) (buf[i] / 32768f * pg).coerceIn(-1f, 1f) else buf[i] / 32768f; f[i] = v; s += v * v }
                    val rms = sqrt(s / n).toFloat()
                    onLevel(rms); if (rms > peak) peak = rms
                    if (clapOn && !enrolling) clapFeed(f, n)
                    // 원래 소리를 최근 1.5초 버퍼에 보관
                    if (n >= ringLen) { System.arraycopy(f, n - ringLen, ring, 0, ringLen); ringFill = ringLen }
                    else { System.arraycopy(ring, n, ring, 0, ringLen - n); System.arraycopy(f, 0, ring, ringLen - n, n); ringFill = minOf(ringLen, ringFill + n) }
                    energy[ePos] = rms; ePos = (ePos + 1) % energy.size

                    if (enrolling) {
                        val now = System.currentTimeMillis()
                        if (enrollStarted == 0L) { enrollStarted = now; enr.clear(); enrSpeech = false; enrQuiet = 0 }
                        val loud = rms > 0.006f
                        if (!enrSpeech && loud) { enrSpeech = true; enr.add(ring.copyOfRange(ringLen - n - 4800, ringLen - n)) } // 말 시작 0.3초 전부터
                        if (enrSpeech) { enr.add(f.copyOf()); enrQuiet = if (loud) 0 else enrQuiet + n }
                        if (enrSpeech && enrQuiet >= 6400) {
                            val all = FloatArray(enr.sumOf { it.size }); var o = 0; for (b in enr) { System.arraycopy(b, 0, all, o, b.size); o += b.size }
                            enrolling = false; enrollStarted = 0L
                            val ok = voice.add(all)
                            onEnroll(ok, if (ok) "" else "말소리가 너무 짧거나 길어요. 호출어만 한 번 말해 주세요.")
                        } else if (now - enrollStarted > 8000) {
                            enrolling = false; enrollStarted = 0L
                            onEnroll(false, if (enrSpeech) "말이 끝나지 않았어요. 조용한 곳에서 호출어만 말해 주세요." else "소리가 들리지 않았어요.")
                        }
                    } else if (voice.count > 0) {
                        // 0.1초마다: 최근 1.5초에 말소리가 있으면 녹음과 비교
                        sinceCheck += n
                        val now = System.currentTimeMillis()
                        if (sinceCheck >= 1600 && ringFill == ringLen && now > refractoryUntil && (energy.maxOrNull() ?: 0f) > 0.005f) {
                            sinceCheck = 0
                            val score = voice.best(VoiceMatch.mfcc(ring))
                            if (score < voice.threshold) { refractoryUntil = now + 2500; onVoice(score) }
                        }
                    }
                    // 마이크 소리가 작은 기기를 위해 말소리 크기를 보통 수준으로 키움 (최대 20배)
                    if (rms > 0.003f) speech = speech * 0.95f + rms * 0.05f
                    val g = (0.08f / speech).coerceIn(1f, 20f) // 11/30 과 같은 20배 한도
                    if (g > 1.05f) for (i in 0 until n) f[i] = (f[i] * g).coerceIn(-1f, 1f)
                    stream.acceptWaveform(f, rate)
                    while (rec.isReady(stream)) rec.decode(stream)
                    val text = rec.getResult(stream).text.trim()
                    val end = rec.isEndpoint(stream)
                    if (text.isNotEmpty() && (text != last || end)) onText(text, end)
                    last = text
                    if (end) { rec.reset(stream); last = "" }
                }
            } finally {
                try { ar.stop() } catch (_: Exception) {}
                try { agc?.release() } catch (_: Exception) {}
                ar.release()
                stream.release()
            }
            if (!broken) break
            micRestarts++; tries++
            Thread.sleep(if (forward) 200 else 1500)
          }
          if (!running) mic("꺼짐")
        }
    }

    fun stop() {
        running = false
        worker?.join(1500)
        worker = null
    }
}
