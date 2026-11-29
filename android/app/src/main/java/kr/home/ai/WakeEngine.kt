package kr.home.ai

import android.annotation.SuppressLint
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
class WakeEngine(private val modelDir: File, private val onText: (String, Boolean) -> Unit, private val onLevel: (Float) -> Unit) {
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
            val rate = 16000
            val minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val ar = try {
                AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf, rate))
            } catch (e: Exception) { Log.e("wake", "AudioRecord", e); running = false; return@thread }
            if (ar.state != AudioRecord.STATE_INITIALIZED) { ar.release(); running = false; return@thread }
            val stream = rec.createStream(hotwords)
            val buf = ShortArray(1600) // 0.1초
            var last = ""
            var speech = 0.02f
            ar.startRecording()
            try {
                while (running) {
                    val n = ar.read(buf, 0, buf.size)
                    if (n <= 0) continue
                    val f = FloatArray(n)
                    var s = 0.0
                    for (i in 0 until n) { val v = buf[i] / 32768f; f[i] = v; s += v * v }
                    val rms = sqrt(s / n).toFloat()
                    onLevel(rms)
                    // 마이크 소리가 작은 기기를 위해 말소리 크기를 보통 수준으로 키움 (최대 20배)
                    if (rms > 0.003f) speech = speech * 0.95f + rms * 0.05f
                    val g = (0.08f / speech).coerceIn(1f, 20f)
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
                ar.release()
                stream.release()
            }
        }
    }

    fun stop() {
        running = false
        worker?.join(1500)
        worker = null
    }
}
