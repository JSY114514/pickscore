package com.pickscore.app;

import android.app.Activity;
import android.content.Intent;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

/** v0.72.0：谱刻自带原生扫码桥接（JS 调 NativeQrScanner.scan()） */
@CapacitorPlugin(name = "NativeQrScanner")
public class NativeQrScannerPlugin extends Plugin {

    @PluginMethod
    public void scan(PluginCall call) {
        try {
            Intent intent = new Intent(getActivity(), QrScanActivity.class);
            startActivityForResult(call, intent, "scanResult");
        } catch (Throwable e) {
            call.reject("无法打开相机：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    @ActivityCallback
    private void scanResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result != null ? result.getData() : null;
        if (result != null && result.getResultCode() == Activity.RESULT_OK && data != null) {
            String raw = data.getStringExtra(QrScanActivity.EXTRA_RAW_VALUE);
            if (raw == null || raw.trim().isEmpty()) {
                call.reject("没有识别到二维码，请对准后重试");
                return;
            }
            JSObject ret = new JSObject();
            ret.put("rawValue", raw.trim());
            call.resolve(ret);
            return;
        }
        String err = data != null ? data.getStringExtra(QrScanActivity.EXTRA_ERROR) : null;
        if (err != null && !err.isEmpty()) {
            call.reject(err);
        } else {
            call.reject("已取消扫码", "cancelled");
        }
    }
}