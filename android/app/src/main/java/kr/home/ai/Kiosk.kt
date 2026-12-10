package kr.home.ai

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.UserManager
import org.json.JSONObject

/** 기기 관리자(Device Owner) 받는 곳. PC 에서 한 번: adb shell dpm set-device-owner kr.home.ai/.AdminReceiver */
class AdminReceiver : DeviceAdminReceiver()

/** 태블릿을 켜거나 딱지 앱이 업데이트된 뒤 딱지를 바로 다시 띄움 (기기 관리자일 때만 백그라운드에서 화면을 열 수 있음) */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (!Kiosk.isOwner(c)) return
        try { c.startActivity(Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
    }
}

/**
 * 아이 잠금(키오스크).
 * - 기기 관리자가 아니면: 지금처럼 안드로이드 '화면 고정' (켤 때마다 확인 창, 전원 메뉴는 못 막음)
 * - 기기 관리자면: 확인 창 없이 잠그고, 전원 버튼 길게 눌러 나오는 끄기·다시 시작 메뉴, 홈·최근 앱·알림창을 숨김.
 *   딱지를 '홈 화면'으로 지정해 재부팅해도 딱지가 뜨고 바로 다시 잠김. 안전 모드 부팅도 막음.
 * 못 막는 것: 짧게 눌러 화면 끄기, 전원 버튼 10초 이상 강제 재부팅(하드웨어 기능).
 */
object Kiosk {
    private const val PREF = "kiosk"
    private fun admin(c: Context) = ComponentName(c, AdminReceiver::class.java)
    private fun home(c: Context) = ComponentName(c, "kr.home.ai.HomeAlias")
    private fun dpm(c: Context) = c.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager

    fun isOwner(c: Context): Boolean = try { dpm(c).isDeviceOwnerApp(c.packageName) } catch (_: Exception) { false }
    fun wanted(c: Context): Boolean = c.getSharedPreferences(PREF, 0).getBoolean("on", false)
    private fun setWanted(c: Context, on: Boolean) = c.getSharedPreferences(PREF, 0).edit().putBoolean("on", on).apply()
    fun state(c: Context): Int = try { (c.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).lockTaskModeState } catch (_: Exception) { -1 }

    /** 기기 관리자일 때 잠금 정책 적용 (startLockTask 전에) */
    private fun applyPolicies(c: Context, on: Boolean) {
        if (!isOwner(c)) return
        val d = dpm(c); val a = admin(c)
        try { d.setLockTaskPackages(a, if (on) arrayOf(c.packageName) else arrayOf()) } catch (_: Exception) {}
        // 기능을 하나도 켜지 않음 = 전원 메뉴(GLOBAL_ACTIONS)·홈·최근 앱·알림·상태 표시줄 모두 숨김, 잠금 화면 건너뜀
        try { d.setLockTaskFeatures(a, DevicePolicyManager.LOCK_TASK_FEATURE_NONE) } catch (_: Exception) {}
        try { if (on) d.addUserRestriction(a, UserManager.DISALLOW_SAFE_BOOT) else d.clearUserRestriction(a, UserManager.DISALLOW_SAFE_BOOT) } catch (_: Exception) {}
        try {
            if (on) {
                c.packageManager.setComponentEnabledSetting(home(c), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
                val f = IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_HOME); addCategory(Intent.CATEGORY_DEFAULT) }
                d.addPersistentPreferredActivity(a, f, home(c))
            } else {
                d.clearPackagePersistentPreferredActivities(a, c.packageName)
                c.packageManager.setComponentEnabledSetting(home(c), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP)
            }
        } catch (_: Exception) {}
    }

    fun start(act: Activity) {
        setWanted(act, true)
        applyPolicies(act, true)
        try { act.startLockTask() } catch (_: Exception) {}
    }

    fun stop(act: Activity) {
        setWanted(act, false)
        try { act.stopLockTask() } catch (_: Exception) {}
        applyPolicies(act, false)
    }

    /** 앱이 켜질 때: 잠금을 켜 둔 상태였으면 다시 잠금 (재부팅·업데이트 뒤) */
    fun resume(act: Activity) { if (wanted(act) && state(act) == ActivityManager.LOCK_TASK_MODE_NONE) start(act) }

    /** 부모가 기기 관리자를 완전히 내려놓음 (잠금도 풀림). 다시 하려면 PC 에서 명령을 다시 넣어야 함 */
    fun release(act: Activity): Boolean {
        if (!isOwner(act)) return false
        stop(act)
        return try { dpm(act).clearDeviceOwnerApp(act.packageName); true } catch (_: Exception) { false }
    }

    fun info(c: Context): String = JSONObject().put("owner", isOwner(c)).put("wanted", wanted(c)).put("state", state(c)).toString()
}
