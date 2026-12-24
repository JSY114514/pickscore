package com.pickscore.app;

import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;

import androidx.appcompat.app.AppCompatActivity;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.WindowCompat;

/**
 * 原生启动页：先让 Android 12+ 系统 Splash 以同款纸白底衔接（透明图标，避免系统图标闪一下），
 * 再播放与预览完全一致的图标 + PICKSCORE 开屏动画，结束后淡入 MainActivity。
 */
public class SplashActivity extends AppCompatActivity {

    private boolean launched = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 必须在 super.onCreate 之前安装，Android 12+ 系统启动画面才会使用 AppTheme.NoActionBarLaunch 的纸白底
        SplashScreen.installSplashScreen(this);
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
                .setAppearanceLightStatusBars(true);

        SplashView view = new SplashView(this);
        view.setOnDoneListener(this::launchMain);
        setContentView(view);
        view.start();
    }

    private void launchMain() {
        if (launched || isFinishing() || isDestroyed()) return;
        launched = true;
        Intent i = new Intent(this, MainActivity.class);
        startActivity(i);
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
        finish();
    }

    @Override
    public void onBackPressed() {
        // 开屏动画约 3.4 秒，期间不允许返回打断
    }
}