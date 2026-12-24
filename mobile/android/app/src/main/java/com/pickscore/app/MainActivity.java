package com.pickscore.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // v0.72.0：注册谱刻原生扫码插件（必须在 super.onCreate 之前）
        registerPlugin(NativeQrScannerPlugin.class);
        super.onCreate(savedInstanceState);
    }
}