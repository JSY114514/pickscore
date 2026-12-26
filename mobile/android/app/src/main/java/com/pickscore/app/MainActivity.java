package com.pickscore.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // v0.72.0：注册谱刻原生扫码插件；v0.77.0：注册原生 MIDI 桥接（BLE MIDI + USB MIDI）
        // v0.80.0：注册听歌模式原生前台播放服务桥（通知栏 / 锁屏 / 蓝牙媒体键）
        registerPlugin(NativeQrScannerPlugin.class);
        registerPlugin(NativeMidiPlugin.class);
        registerPlugin(NativePlaybackPlugin.class);
        super.onCreate(savedInstanceState);
    }
}