package kr.home.ai

import android.content.Context
import android.net.wifi.WifiManager
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException

/**
 * 아이 폰의 "폰 찾기" 앱에 집 와이파이로 울림 신호를 보냄 (UDP 47833, 인터넷 사용 안 함).
 * 잠든 폰은 전체 방송(브로드캐스트)을 못 받을 때가 있어, 같은 와이파이의 주소마다 하나씩도 보냄.
 */
class Phone(private val ctx: Context) {
    companion object { const val PORT = 47833 }

    private fun ip(i: Int) = InetAddress.getByAddress(byteArrayOf((i and 0xff).toByte(), (i shr 8 and 0xff).toByte(), (i shr 16 and 0xff).toByte(), (i shr 24 and 0xff).toByte()))

    /** 오래 걸리므로 백그라운드 스레드에서 부를 것. 최대 약 6초 */
    @Suppress("DEPRECATION")
    fun ring(name: String, stop: Boolean = false): JSONObject {
        val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        val me = wm.connectionInfo?.ipAddress ?: 0
        if (me == 0) return JSONObject().put("ok", false).put("message", "태블릿이 와이파이에 연결돼 있지 않아요")
        var mask = wm.dhcpInfo?.netmask ?: 0
        if (mask == 0) mask = 0x00ffffff // 모르면 255.255.255.0 으로 봄
        val net = me and mask
        val bcast = net or mask.inv()
        val msg = ((if (stop) "HOMEAI-STOP|" else "HOMEAI-FIND|") + name).toByteArray(Charsets.UTF_8)
        val targets = mutableListOf(InetAddress.getByName("255.255.255.255"), ip(bcast))
        // 집 와이파이(보통 254개 주소 이하)면 주소마다 하나씩
        val hostBits = Integer.bitCount(mask.inv())
        if (hostBits in 1..9) {
            val n = (1 shl hostBits) - 1
            for (h in 1 until n) {
                // ipAddress 는 바이트 순서가 거꾸로(리틀 엔디언) 되어 있으므로 호스트 부분도 그렇게 맞춤
                val host = Integer.reverseBytes(h)
                val a = net or (host and mask.inv())
                if (a != me) targets.add(ip(a))
            }
        }
        DatagramSocket().use { s ->
            s.broadcast = true
            s.soTimeout = 300
            val buf = ByteArray(256)
            val end = System.currentTimeMillis() + 6000
            var round = 0
            while (System.currentTimeMillis() < end) {
                if (round < 4) { for (t in targets) try { s.send(DatagramPacket(msg, msg.size, t, PORT)) } catch (e: Exception) {} }
                round++
                val until = System.currentTimeMillis() + 1200
                while (System.currentTimeMillis() < until) {
                    try {
                        val p = DatagramPacket(buf, buf.size); s.receive(p)
                        val r = String(p.data, 0, p.length, Charsets.UTF_8)
                        if (r.startsWith("HOMEAI-RINGING|")) return JSONObject().put("ok", true).put("message", if (stop) "울림을 멈췄어요" else "${name} 폰이 울리고 있어요")
                    } catch (e: SocketTimeoutException) {}
                }
                if (stop && round >= 2) break
            }
        }
        if (stop) return JSONObject().put("ok", true).put("message", "멈춤 신호를 보냈어요")
        return JSONObject().put("ok", false).put("message", "${name} 폰이 대답하지 않아요. 폰이 집 와이파이에 연결돼 있고 폰 찾기 앱이 켜져 있는지 확인해 주세요")
    }
}
