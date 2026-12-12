package kr.home.ai

import android.content.Context
import android.net.wifi.WifiManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * 아이 폰이 집 와이파이에 붙어 있는지 확인 (같은 집 와이파이 안의 IP 주소로 신호 보내기).
 * 잠든 폰은 신호에 늦게 답하므로 ping 을 여러 번, 그래도 없으면 TCP 연결 시도(거절 응답도 '있음')까지 해 봄.
 * 최종 판단(몇 분 동안 안 보여야 '나갔다')은 웹 앱(app.js presence)이 함.
 */
class Presence(private val ctx: Context) {
    private val pool = Executors.newFixedThreadPool(4)

    @Suppress("DEPRECATION")
    private fun wifiInfo(): JSONObject {
        val o = JSONObject()
        try {
            val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            val g = wm.dhcpInfo?.gateway ?: 0
            if (g != 0) o.put("gateway", "${g and 0xff}.${g shr 8 and 0xff}.${g shr 16 and 0xff}.${g shr 24 and 0xff}")
            val me = wm.connectionInfo?.ipAddress ?: 0
            o.put("wifi", wm.isWifiEnabled && me != 0)
            if (me != 0) o.put("me", "${me and 0xff}.${me shr 8 and 0xff}.${me shr 16 and 0xff}.${me shr 24 and 0xff}")
        } catch (_: Exception) {}
        return o
    }

    private fun ping(ip: String): Boolean = try {
        val p = ProcessBuilder("/system/bin/ping", "-c", "3", "-i", "0.5", "-W", "2", ip).redirectErrorStream(true).start()
        p.inputStream.readBytes()
        p.waitFor(8, TimeUnit.SECONDS) && p.exitValue() == 0
    } catch (_: Exception) { false }

    // 열린 포트가 없어도 폰이 깨어 있으면 '거절'로 바로 답함 → 있음. 시간 초과만 없음.
    private fun tcp(ip: String): Boolean {
        for (port in intArrayOf(80, 443, 7000, 8080)) {
            try { Socket().use { it.connect(InetSocketAddress(ip, port), 1500) }; return true }
            catch (e: java.net.ConnectException) { if ((e.message ?: "").contains("ECONNREFUSED") || (e.message ?: "").contains("refused", true)) return true }
            catch (_: Exception) {}
        }
        return false
    }

    private fun seen(ip: String): Boolean = ping(ip) || (try { InetAddress.getByName(ip).isReachable(1500) } catch (_: Exception) { false }) || tcp(ip)

    /** ips: ["192.168.219.101", ...] → {"wifi":true,"gateway":"..","gw":true,"hosts":{"ip":true}} */
    fun check(ipsJson: String): JSONObject {
        val ips = JSONArray(ipsJson)
        val o = wifiInfo()
        val list = (0 until ips.length()).map { ips.optString(it).trim() }.filter { it.matches(Regex("""\d{1,3}(\.\d{1,3}){3}""")) }.distinct()
        val jobs = list.associateWith { ip -> pool.submit<Boolean> { seen(ip) } }
        val gw = o.optString("gateway", "")
        val gwJob = if (gw.isNotEmpty()) pool.submit<Boolean> { ping(gw) } else null
        val hosts = JSONObject()
        for ((ip, f) in jobs) hosts.put(ip, try { f.get(20, TimeUnit.SECONDS) } catch (_: Exception) { false })
        o.put("hosts", hosts)
        o.put("gw", try { gwJob?.get(10, TimeUnit.SECONDS) ?: false } catch (_: Exception) { false })
        return o
    }
}
