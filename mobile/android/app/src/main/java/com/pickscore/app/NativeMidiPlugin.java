package com.pickscore.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.midi.MidiDevice;
import android.media.midi.MidiDeviceInfo;
import android.media.midi.MidiManager;
import android.media.midi.MidiOutputPort;
import android.media.midi.MidiReceiver;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.util.Base64;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * v0.77.0：谱刻原生 MIDI 桥接。
 *
 * Android WebView 不支持 Web MIDI 与 Web Bluetooth，因此 App 内通过本插件连接键盘：
 * - 蓝牙 BLE MIDI：直接扫描 BLE MIDI 服务（03b80e5a-...），GATT 连接后开启通知，
 *   把原始 BLE-MIDI 数据包发给前端（前端复用现有 bleMidiParser 解析）；
 * - USB / 系统 MIDI：通过 android.media.midi.MidiManager 打开所有输出端口接收原始 MIDI 消息。
 */
@CapacitorPlugin(
    name = "NativeMidi",
    permissions = {
        @Permission(alias = "bleScan", strings = {Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT}),
        @Permission(alias = "bleLocation", strings = {Manifest.permission.ACCESS_FINE_LOCATION})
    }
)
public class NativeMidiPlugin extends Plugin {
    private static final UUID BLE_MIDI_SERVICE = UUID.fromString("03b80e5a-ede8-4b33-a751-6ce34ec4c700");
    private static final UUID BLE_MIDI_CHAR = UUID.fromString("7772e5db-3868-4112-a1a9-f2669d106bf3");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final long SCAN_MS = 7000L;
    private static final long CONNECT_MS = 12000L;

    private final Handler main = new Handler(Looper.getMainLooper());

    // BLE 扫描 / 连接状态
    private boolean scanning = false;
    private BluetoothLeScanner scanner;
    private ScanCallback scanCallback;
    private final Map<String, BluetoothDevice> found = new LinkedHashMap<>();
    private final Map<String, String> foundNames = new LinkedHashMap<>();
    private Runnable scanTimeout;
    private AlertDialog dialog;
    private PluginCall pendingCall;
    private BluetoothGatt gatt;
    private boolean bleConnected = false;
    private boolean bleConnecting = false;
    private String bleName = "";
    private String bleAddress = "";
    private Runnable connectTimeout;
    private int generation = 0;

    // USB / 系统 MIDI 状态
    private MidiDevice usbDevice;
    private final List<MidiOutputPort> usbPorts = new ArrayList<>();
    private boolean usbConnected = false;
    private String usbName = "";
    private String usbAddress = "";
    private PluginCall usbPendingCall;

    private Context ctx() {
        return getContext();
    }

    private boolean hasPerm(String perm) {
        try {
            return ContextCompat.checkSelfPermission(ctx(), perm) == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable e) {
            return false;
        }
    }

    private JSObject stateObj() {
        JSObject o = new JSObject();
        boolean connected = bleConnected || usbConnected;
        o.put("connected", connected);
        o.put("mode", bleConnected ? "ble" : (usbConnected ? "usb" : ""));
        o.put("name", bleConnected ? bleName : (usbConnected ? usbName : ""));
        o.put("address", bleConnected ? bleAddress : usbAddress);
        o.put("bleConnected", bleConnected);
        o.put("usbConnected", usbConnected);
        return o;
    }

    private void notifyState() {
        try {
            JSObject o = stateObj();
            o.put("connecting", bleConnecting || scanning);
            notifyListeners("midiState", o);
        } catch (Throwable ignored) {}
    }

    private void notifyData(byte[] data, String mode) {
        if (data == null || data.length == 0) return;
        try {
            JSObject o = new JSObject();
            o.put("mode", mode);
            o.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
            notifyListeners("midiData", o);
        } catch (Throwable ignored) {}
    }

    private void resolveState(PluginCall call) {
        if (call == null) return;
        JSObject ret = stateObj();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getState(PluginCall call) {
        resolveState(call);
    }

    @PluginMethod
    public void connectBluetooth(PluginCall call) {
        if (bleConnected) {
            resolveState(call);
            return;
        }
        if (bleConnecting || scanning) {
            call.reject("蓝牙 MIDI 正在连接中，请稍候");
            return;
        }
        BluetoothManager bm = (BluetoothManager) ctx().getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        if (adapter == null) {
            call.reject("此手机不支持蓝牙");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("手机蓝牙未开启，请先在系统设置里打开蓝牙");
            return;
        }
        if (Build.VERSION.SDK_INT >= 31) {
            if (!hasPerm(Manifest.permission.BLUETOOTH_SCAN) || !hasPerm(Manifest.permission.BLUETOOTH_CONNECT)) {
                requestPermissionForAlias("bleScan", call, "blePermissionCallback");
                return;
            }
        } else {
            if (!hasPerm(Manifest.permission.ACCESS_FINE_LOCATION)) {
                requestPermissionForAlias("bleLocation", call, "blePermissionCallback");
                return;
            }
        }
        startBleScan(call);
    }

    @PermissionCallback
    private void blePermissionCallback(PluginCall call) {
        boolean ok;
        if (Build.VERSION.SDK_INT >= 31) {
            ok = hasPerm(Manifest.permission.BLUETOOTH_SCAN) && hasPerm(Manifest.permission.BLUETOOTH_CONNECT);
        } else {
            ok = hasPerm(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (!ok) {
            if (call != null) call.reject("需要蓝牙权限才能搜索 MIDI 键盘，请在系统设置里允许「附近设备」权限");
            return;
        }
        startBleScan(call);
    }

    private void startBleScan(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            if (call != null) call.reject("应用不在前台，无法搜索蓝牙键盘");
            return;
        }
        rejectPending("已取消蓝牙连接");
        stopScanInternal(true);
        closeGattInternal();
        closeUsbInternal();
        pendingCall = call;
        found.clear();
        foundNames.clear();

        BluetoothManager bm = (BluetoothManager) ctx().getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        if (adapter == null || !adapter.isEnabled()) {
            pendingCall = null;
            if (call != null) call.reject("手机蓝牙未开启，请先在系统设置里打开蓝牙");
            return;
        }
        scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) {
            pendingCall = null;
            if (call != null) call.reject("无法启动蓝牙扫描，请重试");
            return;
        }
        List<ScanFilter> filters = new ArrayList<>();
        filters.add(new ScanFilter.Builder().setServiceUuid(new ParcelUuid(BLE_MIDI_SERVICE)).build());
        ScanSettings settings = new ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build();
        scanCallback = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult result) {
                main.post(() -> handleScanResult(result));
            }

            @Override
            public void onBatchScanResults(List<ScanResult> results) {
                if (results == null) return;
                main.post(() -> {
                    for (ScanResult r : results) handleScanResult(r);
                });
            }

            @Override
            public void onScanFailed(int errorCode) {
                main.post(() -> {
                    if (!scanning) return;
                    stopScanInternal(false);
                    PluginCall c = pendingCall;
                    pendingCall = null;
                    if (c != null) c.reject("蓝牙扫描失败（错误码 " + errorCode + "），请确认蓝牙已打开后重试");
                });
            }
        };
        scanning = true;
        notifyState();
        try {
            scanner.startScan(filters, settings, scanCallback);
        } catch (Throwable e) {
            scanning = false;
            scanner = null;
            scanCallback = null;
            pendingCall = null;
            if (call != null) call.reject("启动蓝牙扫描失败：" + safeMsg(e));
            return;
        }
        scanTimeout = () -> {
            scanTimeout = null;
            if (scanning) finishScan();
        };
        main.postDelayed(scanTimeout, SCAN_MS);
    }

    private void handleScanResult(ScanResult result) {
        if (!scanning || result == null) return;
        BluetoothDevice dev = result.getDevice();
        if (dev == null) return;
        String addr;
        try {
            addr = dev.getAddress();
        } catch (Throwable e) {
            return;
        }
        if (addr == null || addr.isEmpty()) return;
        String name = null;
        try {
            if (result.getScanRecord() != null) name = result.getScanRecord().getDeviceName();
        } catch (Throwable ignored) {}
        if (name == null || name.trim().isEmpty()) {
            try {
                name = dev.getName();
            } catch (Throwable ignored) {}
        }
        if (name == null || name.trim().isEmpty()) name = "蓝牙 MIDI 键盘";
        found.put(addr, dev);
        foundNames.put(addr, name.trim());
    }

    private void finishScan() {
        if (!scanning) return;
        stopScanInternal(true);
        PluginCall call = pendingCall;
        if (call == null) return;
        if (found.isEmpty()) {
            pendingCall = null;
            call.reject("没有发现蓝牙 MIDI 键盘，请确认键盘已开机并处于可连接状态、靠近手机后重试");
            return;
        }
        if (found.size() == 1) {
            String addr = found.keySet().iterator().next();
            pendingCall = null;
            connectGattInternal(addr, found.get(addr), foundNames.get(addr), call);
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            pendingCall = null;
            call.reject("应用不在前台，无法选择蓝牙键盘");
            return;
        }
        final List<String> addrs = new ArrayList<>(found.keySet());
        String[] labels = new String[addrs.size()];
        for (int i = 0; i < addrs.size(); i++) {
            String a = addrs.get(i);
            labels[i] = foundNames.get(a) + " · " + a;
        }
        try {
            dialog = new AlertDialog.Builder(activity)
                .setTitle("选择蓝牙 MIDI 键盘")
                .setItems(labels, (d, which) -> {
                    dialog = null;
                    if (pendingCall != call) return;
                    pendingCall = null;
                    String a = addrs.get(which);
                    connectGattInternal(a, found.get(a), foundNames.get(a), call);
                })
                .setOnCancelListener(d -> {
                    dialog = null;
                    if (pendingCall == call) {
                        pendingCall = null;
                        call.reject("已取消选择蓝牙键盘", "cancelled");
                    }
                })
                .show();
        } catch (Throwable e) {
            pendingCall = null;
            call.reject("无法显示蓝牙键盘列表：" + safeMsg(e));
        }
    }

    private void stopScanInternal(boolean stopScanner) {
        if (scanTimeout != null) {
            main.removeCallbacks(scanTimeout);
            scanTimeout = null;
        }
        if (stopScanner && scanner != null && scanCallback != null) {
            try {
                scanner.stopScan(scanCallback);
            } catch (Throwable ignored) {}
        }
        scanning = false;
        scanner = null;
        scanCallback = null;
    }

    private void connectGattInternal(String addr, BluetoothDevice device, String name, PluginCall call) {
        generation++;
        final int myGen = generation;
        closeGattInternal();
        closeUsbInternal();
        pendingCall = call;
        bleConnecting = true;
        bleConnected = false;
        bleName = name;
        bleAddress = addr;
        notifyState();
        BluetoothGattCallback cb = new BluetoothGattCallback() {
            @Override
            public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
                main.post(() -> {
                    if (myGen != generation) return;
                    if (newState == BluetoothProfile.STATE_CONNECTED) {
                        try {
                            if (!g.discoverServices()) failBleConnect("无法读取蓝牙 MIDI 键盘服务");
                        } catch (Throwable e) {
                            failBleConnect("读取蓝牙服务失败：" + safeMsg(e));
                        }
                    } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                        boolean was = bleConnected || bleConnecting;
                        boolean hadPending = pendingCall != null;
                        bleConnected = false;
                        bleConnecting = false;
                        bleName = "";
                        bleAddress = "";
                        if (hadPending) {
                            PluginCall c = pendingCall;
                            pendingCall = null;
                            if (c != null) c.reject("蓝牙 MIDI 连接已断开，请确认键盘已开机后重试");
                        }
                        closeGattInternal();
                        if (was) notifyState();
                    }
                });
            }

            @Override
            public void onServicesDiscovered(BluetoothGatt g, int status) {
                main.post(() -> {
                    if (myGen != generation) return;
                    if (status != BluetoothGatt.GATT_SUCCESS) {
                        failBleConnect("读取蓝牙 MIDI 服务失败（状态 " + status + "）");
                        return;
                    }
                    BluetoothGattService svc = g.getService(BLE_MIDI_SERVICE);
                    if (svc == null) {
                        failBleConnect("这个蓝牙设备不提供 BLE MIDI 服务，可能不是 MIDI 键盘");
                        return;
                    }
                    BluetoothGattCharacteristic ch = svc.getCharacteristic(BLE_MIDI_CHAR);
                    if (ch == null) {
                        failBleConnect("蓝牙 MIDI 键盘缺少数据通道特征");
                        return;
                    }
                    try {
                        if (!g.setCharacteristicNotification(ch, true)) {
                            failBleConnect("无法开启蓝牙 MIDI 通知");
                            return;
                        }
                    } catch (Throwable e) {
                        failBleConnect("开启蓝牙 MIDI 通知失败：" + safeMsg(e));
                        return;
                    }
                    BluetoothGattDescriptor desc = ch.getDescriptor(CCCD);
                    if (desc == null) {
                        failBleConnect("蓝牙 MIDI 键盘缺少通知配置");
                        return;
                    }
                    try {
                        desc.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                        if (!g.writeDescriptor(desc)) failBleConnect("写入蓝牙通知配置失败");
                    } catch (Throwable e) {
                        failBleConnect("写入蓝牙通知配置失败：" + safeMsg(e));
                    }
                });
            }

            @Override
            public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor descriptor, int status) {
                main.post(() -> {
                    if (myGen != generation) return;
                    if (descriptor != null && CCCD.equals(descriptor.getUuid())) {
                        if (status == BluetoothGatt.GATT_SUCCESS) finishBleConnect();
                        else failBleConnect("蓝牙 MIDI 通知开启失败（状态 " + status + "）");
                    }
                });
            }

            @Override
            public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic characteristic) {
                if (characteristic == null) return;
                byte[] value = characteristic.getValue();
                if (value == null) return;
                final byte[] copy = value.clone();
                main.post(() -> {
                    if (myGen == generation) notifyData(copy, "ble");
                });
            }

            @Override
            public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic characteristic, byte[] value) {
                if (value == null) return;
                final byte[] copy = value.clone();
                main.post(() -> {
                    if (myGen == generation) notifyData(copy, "ble");
                });
            }
        };
        try {
            gatt = device.connectGatt(ctx(), false, cb, BluetoothDevice.TRANSPORT_LE);
        } catch (Throwable e) {
            gatt = null;
            failBleConnect("建立蓝牙连接失败：" + safeMsg(e));
            return;
        }
        if (gatt == null) {
            failBleConnect("建立蓝牙连接失败，请重试");
            return;
        }
        connectTimeout = () -> {
            connectTimeout = null;
            if (myGen == generation && bleConnecting) {
                failBleConnect("连接蓝牙 MIDI 超时，请让键盘靠近手机后重试");
            }
        };
        main.postDelayed(connectTimeout, CONNECT_MS);
    }

    private void finishBleConnect() {
        if (connectTimeout != null) {
            main.removeCallbacks(connectTimeout);
            connectTimeout = null;
        }
        bleConnected = true;
        bleConnecting = false;
        PluginCall c = pendingCall;
        pendingCall = null;
        notifyState();
        if (c != null) {
            JSObject ret = stateObj();
            ret.put("ok", true);
            c.resolve(ret);
        }
    }

    private void failBleConnect(String msg) {
        if (connectTimeout != null) {
            main.removeCallbacks(connectTimeout);
            connectTimeout = null;
        }
        PluginCall c = pendingCall;
        pendingCall = null;
        bleConnected = false;
        bleConnecting = false;
        bleName = "";
        bleAddress = "";
        closeGattInternal();
        notifyState();
        if (c != null) c.reject(msg);
    }

    private void closeGattInternal() {
        if (connectTimeout != null) {
            main.removeCallbacks(connectTimeout);
            connectTimeout = null;
        }
        if (gatt != null) {
            try {
                gatt.disconnect();
            } catch (Throwable ignored) {}
            try {
                gatt.close();
            } catch (Throwable ignored) {}
            gatt = null;
        }
    }

    private void rejectPending(String msg) {
        if (dialog != null) {
            try {
                dialog.dismiss();
            } catch (Throwable ignored) {}
            dialog = null;
        }
        PluginCall c = pendingCall;
        pendingCall = null;
        if (c != null) c.reject(msg, "cancelled");
        PluginCall u = usbPendingCall;
        usbPendingCall = null;
        if (u != null) u.reject(msg, "cancelled");
    }

    // ==================== USB / 系统 MIDI（android.media.midi） ====================

    private String midiDeviceName(MidiDeviceInfo info) {
        try {
            Bundle props = info.getProperties();
            if (props != null) {
                String n = props.getString(MidiDeviceInfo.PROPERTY_NAME);
                if (n != null && !n.trim().isEmpty()) return n.trim();
                n = props.getString(MidiDeviceInfo.PROPERTY_PRODUCT);
                if (n != null && !n.trim().isEmpty()) return n.trim();
            }
        } catch (Throwable ignored) {}
        return "MIDI 键盘";
    }

    @PluginMethod
    public void connectUsb(PluginCall call) {
        if (usbConnected) {
            resolveState(call);
            return;
        }
        MidiManager mm;
        try {
            mm = (MidiManager) ctx().getSystemService(Context.MIDI_SERVICE);
        } catch (Throwable e) {
            mm = null;
        }
        if (mm == null) {
            call.reject("此手机不支持 Android MIDI（USB MIDI 不可用）");
            return;
        }
        MidiDeviceInfo[] infos;
        try {
            infos = mm.getDevices();
        } catch (Throwable e) {
            infos = null;
        }
        List<MidiDeviceInfo> eligible = new ArrayList<>();
        if (infos != null) {
            for (MidiDeviceInfo info : infos) {
                if (info == null) continue;
                int type = info.getType();
                boolean allowed = type == MidiDeviceInfo.TYPE_USB || type == MidiDeviceInfo.TYPE_BLUETOOTH;
                if (allowed && info.getOutputPortCount() > 0) eligible.add(info);
            }
        }
        if (eligible.isEmpty()) {
            call.reject("没有发现 USB / 系统已配对的 MIDI 键盘；蓝牙 BLE MIDI 键盘请点「连接蓝牙 MIDI」");
            return;
        }
        if (eligible.size() == 1) {
            openUsbDevice(mm, eligible.get(0), call);
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("应用不在前台，无法选择 MIDI 键盘");
            return;
        }
        String[] labels = new String[eligible.size()];
        for (int i = 0; i < eligible.size(); i++) labels[i] = midiDeviceName(eligible.get(i));
        final MidiManager mmFinal = mm;
        try {
            dialog = new AlertDialog.Builder(activity)
                .setTitle("选择 MIDI 键盘")
                .setItems(labels, (d, which) -> {
                    dialog = null;
                    openUsbDevice(mmFinal, eligible.get(which), call);
                })
                .setOnCancelListener(d -> {
                    dialog = null;
                    call.reject("已取消选择 MIDI 键盘", "cancelled");
                })
                .show();
        } catch (Throwable e) {
            call.reject("无法显示 MIDI 设备列表：" + safeMsg(e));
        }
    }

    private void openUsbDevice(MidiManager mm, MidiDeviceInfo info, PluginCall call) {
        rejectPending("连接已切换");
        closeGattInternal();
        closeUsbInternal();
        usbPendingCall = call;
        String name = midiDeviceName(info);
        try {
            mm.openDevice(info, device -> main.post(() -> {
                if (device == null) {
                    if (usbPendingCall == call) {
                        usbPendingCall = null;
                        call.reject("打开 USB MIDI 键盘失败，请重新插拔后重试");
                    }
                    return;
                }
                List<MidiOutputPort> ports = new ArrayList<>();
                int count = info.getOutputPortCount();
                for (int i = 0; i < count; i++) {
                    try {
                        MidiOutputPort port = device.openOutputPort(i);
                        if (port == null) continue;
                        port.connect(new MidiReceiver() {
                            @Override
                            public void onSend(byte[] msg, int offset, int countBytes, long timestamp) {
                                if (msg == null || countBytes <= 0) return;
                                int off = Math.max(0, offset);
                                int n = Math.min(countBytes, msg.length - off);
                                if (n <= 0) return;
                                byte[] copy = new byte[n];
                                System.arraycopy(msg, off, copy, 0, n);
                                main.post(() -> notifyData(copy, "usb"));
                            }

                            @Override
                            public void onFlush() {}
                        });
                        ports.add(port);
                    } catch (Throwable ignored) {}
                }
                if (ports.isEmpty()) {
                    try {
                        device.close();
                    } catch (Throwable ignored) {}
                    if (usbPendingCall == call) {
                        usbPendingCall = null;
                        call.reject("MIDI 键盘没有可用的输出端口");
                    }
                    return;
                }
                usbDevice = device;
                usbPorts.clear();
                usbPorts.addAll(ports);
                usbConnected = true;
                usbName = name;
                usbAddress = "usb-" + info.getId();
                PluginCall c = usbPendingCall;
                usbPendingCall = null;
                notifyState();
                if (c != null) {
                    JSObject ret = stateObj();
                    ret.put("ok", true);
                    c.resolve(ret);
                }
            }), main);
        } catch (Throwable e) {
            usbPendingCall = null;
            call.reject("打开 USB MIDI 键盘失败：" + safeMsg(e));
        }
    }

    private void closeUsbInternal() {
        for (MidiOutputPort p : usbPorts) {
            try {
                p.close();
            } catch (Throwable ignored) {}
        }
        usbPorts.clear();
        if (usbDevice != null) {
            try {
                usbDevice.close();
            } catch (Throwable ignored) {}
            usbDevice = null;
        }
        usbConnected = false;
        usbName = "";
        usbAddress = "";
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        rejectPending("已取消连接");
        stopScanInternal(true);
        generation++;
        closeGattInternal();
        closeUsbInternal();
        bleConnected = false;
        bleConnecting = false;
        bleName = "";
        bleAddress = "";
        notifyState();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    private String safeMsg(Throwable e) {
        if (e == null) return "未知错误";
        String m = e.getMessage();
        return (m == null || m.isEmpty()) ? e.getClass().getSimpleName() : m;
    }
}