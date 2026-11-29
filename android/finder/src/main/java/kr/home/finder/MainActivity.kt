package kr.home.finder

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** 아이 폰에서 한 번만 설정: 이름 넣고 저장 → 폰 찾기가 계속 켜져 있음 */
class MainActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var nameBox: EditText

    @SuppressLint("BatteryLife")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (20 * resources.displayMetrics.density).toInt()
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(pad, pad * 2, pad, pad) }
        fun text(t: String, size: Float = 16f) = TextView(this).apply { text = t; textSize = size; setTextColor(Color.rgb(30, 30, 30)); setPadding(0, pad / 2, 0, pad / 2) }
        fun button(t: String, f: () -> Unit) = Button(this).apply { text = t; textSize = 17f; setOnClickListener { f() } }

        col.addView(text("폰 찾기", 28f))
        col.addView(text("집 태블릿에 \"딱지야, (이름) 폰 찾아줘\" 하면 이 폰이 무음이어도 크게 울려요. 집 와이파이 안에서만 동작하고 인터넷으로는 아무것도 보내지 않아요."))
        col.addView(text("이 폰 주인 이름 (태블릿 설정에 넣은 이름과 똑같이)"))
        nameBox = EditText(this).apply { inputType = InputType.TYPE_CLASS_TEXT; textSize = 20f; setText(prefs().getString("name", "")) }
        col.addView(nameBox)
        col.addView(button("저장하고 켜기") { save() })
        col.addView(button("배터리 최적화에서 빼기 (잠들어도 울리게)") {
            try { startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) }
            catch (e: Exception) { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
        })
        col.addView(button("시험으로 울려 보기") { startService(Intent(this, FinderService::class.java).setAction(FinderService.ACTION_TEST)) })
        col.addView(button("울림 멈추기") { startService(Intent(this, FinderService::class.java).setAction(FinderService.ACTION_STOP)) })
        status = text("", 15f).apply { gravity = Gravity.START }
        col.addView(status)
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.WHITE); addView(col) })

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        if (!prefs().getString("name", "").isNullOrEmpty()) FinderService.start(this)
    }

    override fun onResume() { super.onResume(); if (::status.isInitialized) refresh() }

    private fun prefs() = getSharedPreferences("f", MODE_PRIVATE)

    private fun save() {
        val n = nameBox.text.toString().trim()
        if (n.isEmpty()) { status.text = "이름을 넣어 주세요"; return }
        prefs().edit().putString("name", n).apply()
        FinderService.start(this)
        refresh()
    }

    private fun refresh() {
        val n = prefs().getString("name", "") ?: ""
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        val batt = pm.isIgnoringBatteryOptimizations(packageName)
        status.text = (if (n.isEmpty()) "아직 이름이 없어요" else "켜짐: \"$n 폰 찾아줘\" 를 기다리는 중") +
            "\n배터리 최적화 제외: " + (if (batt) "예" else "아니오 (위 버튼을 눌러 주세요)")
    }
}
