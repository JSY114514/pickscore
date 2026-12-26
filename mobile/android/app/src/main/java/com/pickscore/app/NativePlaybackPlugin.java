package com.pickscore.app;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * v0.80.0：听歌模式原生前台播放桥。
 * JS 通过 start/update/stop 同步曲名、播放状态、进度；通知栏 / 锁屏 / 蓝牙媒体键动作通过 action 事件发回 JS。
 */
@CapacitorPlugin(
    name = "NativePlayback",
    permissions = {
        @Permission(alias = "notifications", strings = {Manifest.permission.POST_NOTIFICATIONS})
    }
)
public class NativePlaybackPlugin extends Plugin {
    private BroadcastReceiver receiver;
    private boolean receiverRegistered = false;

    private Context ctx() {
        return getContext();
    }

    @Override
    public void load() {
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null || !PlaybackService.ACTION_EVENT.equals(intent.getAction())) return;
                JSObject data = new JSObject();
                data.put("action", intent.getStringExtra(PlaybackService.EXTRA_ACTION));
                if (intent.hasExtra(PlaybackService.EXTRA_POSITION_MS)) {
                    data.put("position", intent.getLongExtra(PlaybackService.EXTRA_POSITION_MS, 0L) / 1000.0);
                }
                notifyListeners("action", data);
            }
        };
        try {
            IntentFilter filter = new IntentFilter(PlaybackService.ACTION_EVENT);
            ContextCompat.registerReceiver(ctx().getApplicationContext(), receiver, filter,
                    ContextCompat.RECEIVER_NOT_EXPORTED);
            receiverRegistered = true;
        } catch (Throwable ignored) {
        }
    }

    private boolean hasNotifPerm() {
        if (Build.VERSION.SDK_INT < 33) return true;
        try {
            return ContextCompat.checkSelfPermission(ctx(), Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable e) {
            return false;
        }
    }

    private void launchService(PluginCall call, String action) {
        try {
            Intent i = new Intent(ctx(), PlaybackService.class);
            i.setAction(action);
            if (call != null) {
                i.putExtra(PlaybackService.EXTRA_TITLE, call.getString("title", "谱刻 PICKSCORE"));
                i.putExtra(PlaybackService.EXTRA_PLAYING, call.getBoolean("playing", false));
                i.putExtra(PlaybackService.EXTRA_HAS_PREV, call.getBoolean("hasPrev", false));
                i.putExtra(PlaybackService.EXTRA_HAS_NEXT, call.getBoolean("hasNext", false));
                i.putExtra(PlaybackService.EXTRA_DURATION_MS,
                        Math.max(0L, Math.round(call.getDouble("duration", 0.0) * 1000.0)));
                i.putExtra(PlaybackService.EXTRA_POSITION_MS,
                        Math.max(0L, Math.round(call.getDouble("position", 0.0) * 1000.0)));
            }
            if (PlaybackService.isRunning()) {
                // 服务已在运行（包括暂停后从锁屏/通知栏继续）：直接投递，避免 Android 12+ 后台启动前台服务限制
                PlaybackService.updateFromIntent(i);
            } else {
                ContextCompat.startForegroundService(ctx(), i);
            }
            if (call != null) {
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("notificationPermission", hasNotifPerm());
                call.resolve(ret);
            }
        } catch (Throwable e) {
            if (call != null) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", String.valueOf(e.getMessage()));
                call.resolve(ret);
            }
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (!hasNotifPerm()) {
            requestPermissionForAlias("notifications", call, "notifPermissionCallback");
            return;
        }
        launchService(call, PlaybackService.ACTION_START);
    }

    @PermissionCallback
    private void notifPermissionCallback(PluginCall call) {
        // 用户拒绝通知权限也照常起播：Android 13+ 只是不显示通知抽屉里的那条通知，前台服务与锁屏控制仍可用
        launchService(call, PlaybackService.ACTION_START);
    }

    @PluginMethod
    public void update(PluginCall call) {
        launchService(call, PlaybackService.ACTION_UPDATE);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        try {
            ctx().stopService(new Intent(ctx(), PlaybackService.class));
        } catch (Throwable ignored) {
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getState(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("running", PlaybackService.isRunning());
        call.resolve(ret);
    }

    @Override
    protected void handleOnDestroy() {
        try {
            if (receiverRegistered && receiver != null) {
                ctx().getApplicationContext().unregisterReceiver(receiver);
            }
        } catch (Throwable ignored) {
        }
        receiverRegistered = false;
        // Activity 真正销毁（用户退出 App）时收掉前台服务；仅切到后台（Home 键）不会触发这里
        try {
            ctx().stopService(new Intent(ctx(), PlaybackService.class));
        } catch (Throwable ignored) {
        }
        super.handleOnDestroy();
    }
}