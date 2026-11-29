package kr.home.ai

import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sqrt

/**
 * 가족이 미리 녹음한 호출어 목소리와 지금 들리는 소리를 비교 (MFCC + DTW, 태블릿 안에서만 계산).
 * 녹음은 앱 내부 저장소(voice/)에만 저장되고 어디에도 보내지 않음.
 */
class VoiceMatch(private val dir: File) {
    companion object {
        const val SR = 16000
        const val WIN = 400
        const val HOP = 160
        const val NFFT = 512
        const val NMEL = 26
        const val NCEP = 12
        const val QFRAMES = 150 // 비교할 최근 소리 길이 (1.5초)

        private val window = FloatArray(WIN) { (0.54 - 0.46 * cos(2 * PI * it / (WIN - 1))).toFloat() }
        private val melFb: Array<FloatArray> = run {
            fun mel(f: Double) = 2595 * log10(1 + f / 700)
            fun imel(m: Double) = 700 * (10.0.pow(m / 2595) - 1)
            val lo = mel(100.0); val hi = mel(7600.0)
            val bins = IntArray(NMEL + 2) { ((NFFT + 1) * imel(lo + (hi - lo) * it / (NMEL + 1)) / SR).toInt() }
            Array(NMEL) { i ->
                val f = FloatArray(NFFT / 2 + 1)
                val l = bins[i]; val c = bins[i + 1]; val r = bins[i + 2]
                for (k in l until c) f[k] = (k - l).toFloat() / maxOf(1, c - l)
                for (k in c until r) f[k] = (r - k).toFloat() / maxOf(1, r - c)
                f
            }
        }
        private val dct = Array(NCEP) { k -> FloatArray(NMEL) { n -> cos(PI * (k + 1) * (n + 0.5) / NMEL).toFloat() } }
        private val cosT = DoubleArray(NFFT / 2) { cos(2 * PI * it / NFFT) }
        private val sinT = DoubleArray(NFFT / 2) { kotlin.math.sin(2 * PI * it / NFFT) }

        /** 한 프레임(400개 표본, 이미 강조 필터 적용)의 MFCC 12개 */
        fun frameMfcc(x: FloatArray, off: Int): FloatArray {
            val re = DoubleArray(NFFT); val im = DoubleArray(NFFT)
            for (i in 0 until WIN) re[i] = (x[off + i] * window[i]).toDouble()
            fft(re, im)
            val p = FloatArray(NFFT / 2 + 1) { (re[it] * re[it] + im[it] * im[it]).toFloat() }
            val lm = FloatArray(NMEL) { m -> var s = 0f; val f = melFb[m]; for (k in f.indices) if (f[k] != 0f) s += f[k] * p[k]; ln(s + 1e-8f) }
            return FloatArray(NCEP) { k -> var s = 0f; for (n in 0 until NMEL) s += dct[k][n] * lm[n]; s }
        }

        private fun fft(re: DoubleArray, im: DoubleArray) {
            val n = re.size
            var j = 0
            for (i in 1 until n) { var bit = n shr 1; while (j and bit != 0) { j = j xor bit; bit = bit shr 1 }; j = j xor bit
                if (i < j) { var t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t } }
            var len = 2
            while (len <= n) {
                val step = n / len
                for (i in 0 until n step len) for (k in 0 until len / 2) {
                    val wr = cosT[k * step]; val wi = -sinT[k * step]
                    val ur = re[i + k]; val ui = im[i + k]
                    val vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi
                    val vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr
                    re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi
                }
                len = len shl 1
            }
        }

        fun mfcc(pcm: FloatArray): Array<FloatArray> {
            val x = FloatArray(pcm.size); if (pcm.isNotEmpty()) x[0] = pcm[0]
            for (i in 1 until pcm.size) x[i] = pcm[i] - 0.97f * pcm[i - 1]
            val n = if (x.size < WIN) 0 else (x.size - WIN) / HOP + 1
            return Array(n) { frameMfcc(x, it * HOP) }
        }

        /** 평균 0, 분산 1 로 맞춤 (목소리 크기·마이크 차이를 줄임) */
        fun norm(f: Array<FloatArray>): Array<FloatArray> {
            if (f.isEmpty()) return f
            val d = f[0].size; val mean = FloatArray(d); val sd = FloatArray(d)
            for (r in f) for (k in 0 until d) mean[k] += r[k]
            for (k in 0 until d) mean[k] = mean[k] / f.size.toFloat()
            for (r in f) for (k in 0 until d) { val v = r[k] - mean[k]; sd[k] += v * v }
            for (k in 0 until d) sd[k] = sqrt(sd[k] / f.size) + 1e-3f
            return Array(f.size) { i -> FloatArray(d) { k -> (f[i][k] - mean[k]) / sd[k] } }
        }

        private fun dist(a: FloatArray, b: FloatArray): Float { var s = 0f; for (k in a.indices) { val v = a[k] - b[k]; s += v * v }; return sqrt(s) }

        fun dtwFull(a: Array<FloatArray>, b: Array<FloatArray>): Float {
            val n = a.size; val m = b.size
            var prev = FloatArray(m + 1) { Float.POSITIVE_INFINITY }; prev[0] = 0f
            for (i in 1..n) {
                val cur = FloatArray(m + 1) { Float.POSITIVE_INFINITY }
                for (j in 1..m) cur[j] = dist(a[i - 1], b[j - 1]) + minOf(prev[j], cur[j - 1], prev[j - 1])
                prev = cur
            }
            return prev[m] / (n + m)
        }

        /** 녹음(t)이 최근 소리(q) 안 어딘가에 있는지: 가장 잘 맞는 부분의 한 걸음당 거리 */
        fun dtwSub(t: Array<FloatArray>, q: Array<FloatArray>): Float {
            val n = t.size; val m = q.size
            var pd = FloatArray(m); var pl = FloatArray(m)
            for (j in 0 until m) { pd[j] = dist(t[0], q[j]); pl[j] = 1f }
            for (i in 1 until n) {
                val cd = FloatArray(m); val cl = FloatArray(m)
                cd[0] = pd[0] + dist(t[i], q[0]); cl[0] = pl[0] + 1
                for (j in 1 until m) {
                    var bd = pd[j]; var bl = pl[j]
                    if (cd[j - 1] / (cl[j - 1] + 1) < bd / (bl + 1)) { bd = cd[j - 1]; bl = cl[j - 1] }
                    if (pd[j - 1] / (pl[j - 1] + 1) < bd / (bl + 1)) { bd = pd[j - 1]; bl = pl[j - 1] }
                    cd[j] = bd + dist(t[i], q[j]); cl[j] = bl + 1
                }
                pd = cd; pl = cl
            }
            var best = Float.POSITIVE_INFINITY
            for (j in 0 until m) { val s = pd[j] / pl[j]; if (s < best) best = s }
            return best
        }

        /** 앞뒤 조용한 부분을 잘라 말소리만 남김 */
        fun trim(pcm: FloatArray): FloatArray? {
            val fr = pcm.size / 160; if (fr < 10) return null
            val e = FloatArray(fr) { i -> var s = 0f; for (k in 0 until 160) { val v = pcm[i * 160 + k]; s += v * v }; sqrt(s / 160) }
            val peak = e.maxOrNull() ?: 0f
            if (peak < 0.003f) return null
            val th = maxOf(peak * 0.1f, 0.002f)
            var a = 0; while (a < fr && e[a] < th) a++
            var b = fr - 1; while (b > a && e[b] < th) b--
            a = maxOf(0, a - 5); b = minOf(fr - 1, b + 5)
            val len = (b - a + 1) * 160
            if (len < SR / 4 || len > SR * 2) return null
            return pcm.copyOfRange(a * 160, a * 160 + len)
        }
    }

    private val templates = ArrayList<Array<FloatArray>>()
    @Volatile var threshold = 2.3f; private set
    @Volatile var factor = 1.7f
    val count get() = templates.size

    @Synchronized
    fun load() {
        templates.clear()
        dir.mkdirs()
        dir.listFiles { f -> f.name.endsWith(".pcm") }?.sortedBy { it.name }?.forEach { f ->
            val bb = ByteBuffer.wrap(f.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
            val pcm = FloatArray(bb.remaining() / 4) { bb.getFloat() }
            val m = mfcc(pcm); if (m.size >= 20) templates.add(norm(m))
        }
        recalc()
    }

    @Synchronized
    fun recalc() {
        val d = ArrayList<Float>()
        for (i in templates.indices) for (j in i + 1 until templates.size) d.add(dtwFull(templates[i], templates[j]))
        val intra = if (d.isEmpty()) 1.4f else d.average().toFloat()
        threshold = (intra * factor).coerceIn(1.5f, 2.6f) // 잘못 켜짐이 잦아 아래쪽 한도를 낮춤
    }

    /** 새 녹음 추가. 말소리가 너무 짧거나 길면 null */
    @Synchronized
    fun add(pcm: FloatArray): Boolean {
        val t = trim(pcm) ?: return false
        dir.mkdirs()
        val bb = ByteBuffer.allocate(t.size * 4).order(ByteOrder.LITTLE_ENDIAN); for (v in t) bb.putFloat(v)
        File(dir, "%04d-%d.pcm".format(templates.size + 1, System.currentTimeMillis() % 100000)).writeBytes(bb.array())
        val m = mfcc(t); if (m.size < 20) return false
        templates.add(norm(m)); recalc(); return true
    }

    @Synchronized
    fun clear() { dir.listFiles()?.forEach { it.delete() }; templates.clear(); recalc() }

    /** 최근 소리(MFCC 프레임들)와 가장 잘 맞는 녹음의 거리 */
    @Synchronized
    fun best(recent: Array<FloatArray>): Float {
        if (templates.isEmpty() || recent.size < 30) return Float.POSITIVE_INFINITY
        val q = norm(recent)
        var b = Float.POSITIVE_INFINITY
        for (t in templates) { val s = dtwSub(t, q); if (s < b) b = s }
        return b
    }
}
