package kr.home.ai

import android.annotation.SuppressLint
import android.bluetooth.BluetoothA2dp
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothHeadset
import android.bluetooth.BluetoothProfile
import android.content.Context
import android.content.Intent
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject

/**
 * 이미 연결해 둔(페어링된) 블루투스 기기를 말로 연결/해제.
 * 안드로이드는 앱이 오디오 기기를 직접 연결하는 공식 방법을 주지 않아서 숨은 connect() 를 부름.
 * 안 되면 블루투스 설정 화면을 열어 주고 그 사실을 알려 줌.
 */
@SuppressLint("MissingPermission")
class Bt(private val ctx: Context) {
    private val adapter: BluetoothAdapter? = BluetoothAdapter.getDefaultAdapter()
    @Volatile private var a2dp: BluetoothA2dp? = null
    @Volatile private var headset: BluetoothHeadset? = null

    init {
        val l = object : BluetoothProfile.ServiceListener {
            override fun onServiceConnected(p: Int, proxy: BluetoothProfile) {
                if (p == BluetoothProfile.A2DP) a2dp = proxy as BluetoothA2dp
                if (p == BluetoothProfile.HEADSET) headset = proxy as BluetoothHeadset
            }
            override fun onServiceDisconnected(p: Int) {
                if (p == BluetoothProfile.A2DP) a2dp = null
                if (p == BluetoothProfile.HEADSET) headset = null
            }
        }
        try { adapter?.getProfileProxy(ctx, l, BluetoothProfile.A2DP); adapter?.getProfileProxy(ctx, l, BluetoothProfile.HEADSET) } catch (e: Exception) {}
    }

    private fun bonded(): List<BluetoothDevice> = try { adapter?.bondedDevices?.toList() ?: emptyList() } catch (e: Exception) { emptyList() }
    private fun name(d: BluetoothDevice): String = try {
        (if (android.os.Build.VERSION.SDK_INT >= 30) d.alias else null) ?: d.name ?: d.address
    } catch (e: Throwable) { d.name ?: d.address }
    private fun connected(d: BluetoothDevice): Boolean = try {
        (a2dp?.getConnectionState(d) == BluetoothProfile.STATE_CONNECTED) || (headset?.getConnectionState(d) == BluetoothProfile.STATE_CONNECTED)
    } catch (e: Exception) { false }

    fun names(): List<String> = bonded().map { name(it) }

    fun list(): JSONObject {
        val arr = JSONArray()
        for (d in bonded()) arr.put(JSONObject().put("name", name(d)).put("connected", connected(d)))
        return JSONObject().put("ok", adapter != null).put("bluetoothOn", adapter?.isEnabled == true).put("devices", arr)
    }

    /** 말한 이름과 가장 비슷한 기기 (공백·대소문자 무시, 포함 관계 허용) */
    private fun find(q: String): BluetoothDevice? {
        val k = q.lowercase().replace(" ", "")
        if (k.isEmpty()) return null
        val all = bonded()
        return all.firstOrNull { name(it).lowercase().replace(" ", "") == k }
            ?: all.firstOrNull { name(it).lowercase().replace(" ", "").contains(k) }
            ?: all.firstOrNull { k.contains(name(it).lowercase().replace(" ", "")) }
    }

    private fun call(proxy: Any?, method: String, d: BluetoothDevice): Boolean = try {
        if (proxy == null) false
        else proxy.javaClass.getMethod(method, BluetoothDevice::class.java).invoke(proxy, d) as? Boolean ?: false
    } catch (e: Throwable) { false }

    private fun waitProxies() { var n = 0; while ((a2dp == null || headset == null) && n++ < 20) Thread.sleep(100) }

    private fun ensureOn(): Boolean {
        val a = adapter ?: return false
        if (a.isEnabled) return true
        try { @Suppress("DEPRECATION") a.enable() } catch (e: Exception) { return false }
        var n = 0; while (!a.isEnabled && n++ < 50) Thread.sleep(100)
        return a.isEnabled
    }

    fun openSettings() {
        try { ctx.startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) {}
    }

    /** 오래 걸리므로 백그라운드 스레드에서 부를 것 */
    fun connect(q: String): JSONObject {
        if (adapter == null) return JSONObject().put("ok", false).put("message", "이 태블릿에는 블루투스가 없어요")
        if (!ensureOn()) return JSONObject().put("ok", false).put("message", "블루투스를 켜지 못했어요. 블루투스를 켜 주세요")
        waitProxies()
        val d = find(q) ?: return JSONObject().put("ok", false).put("message", "'$q' 기기를 찾지 못했어요").put("paired", JSONArray(names()))
        if (connected(d)) return JSONObject().put("ok", true).put("device", name(d)).put("message", "이미 연결돼 있어요")
        // 소리 기기는 하나만 연결되므로, 연결돼 있는 다른 기기는 먼저 끊음
        try { a2dp?.connectedDevices?.filter { it != d }?.forEach { call(a2dp, "disconnect", it) } } catch (e: Exception) {}
        val asked = call(a2dp, "connect", d) or call(headset, "connect", d)
        if (asked) {
            var n = 0; while (!connected(d) && n++ < 80) Thread.sleep(100)
            if (connected(d)) return JSONObject().put("ok", true).put("device", name(d)).put("message", "연결했어요")
            return JSONObject().put("ok", false).put("device", name(d)).put("message", "연결을 요청했지만 8초 안에 연결되지 않았어요. 기기가 켜져 있는지 확인해 주세요")
        }
        openSettings()
        return JSONObject().put("ok", false).put("device", name(d)).put("message", "이 태블릿에서는 앱이 직접 연결할 수 없어서 블루투스 설정 화면을 열었어요. 화면에서 기기 이름을 눌러 주세요")
    }

    fun disconnect(q: String): JSONObject {
        waitProxies()
        val d = find(q) ?: return JSONObject().put("ok", false).put("message", "'$q' 기기를 찾지 못했어요")
        if (!connected(d)) return JSONObject().put("ok", true).put("device", name(d)).put("message", "이미 끊겨 있어요")
        val asked = call(a2dp, "disconnect", d) or call(headset, "disconnect", d)
        if (asked) return JSONObject().put("ok", true).put("device", name(d)).put("message", "연결을 끊었어요")
        openSettings()
        return JSONObject().put("ok", false).put("device", name(d)).put("message", "직접 끊을 수 없어서 블루투스 설정 화면을 열었어요")
    }
}
