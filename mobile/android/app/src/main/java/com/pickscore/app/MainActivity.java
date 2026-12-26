package com.pickscore.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // v0.72.0：注册谱刻原生扫码插件；v0.77.0：注册原生 MIDI 桥接（BLE MIDI + USB MIDI）
        registerPlugin(NativeQrScannerPlugin.class);
        registerPlugin(NativeMidiPlugin.class);
        super.onCreate(savedInstanceState);
    }
}