package com.pickscore.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * v0.80.0：听歌模式 Android 原生前台服务 / 锁屏媒体控制。
 *
 * 音频仍由 Capacitor WebView 里的 Web Audio 播放（与网页版同一套谱面与音色），
 * 本服务负责：把进程维持在前台、显示常驻播放通知（上一首 / 播放暂停 / 下一首 / 关闭）、
 * 注册系统 MediaSession（锁屏 / 蓝牙耳机媒体键）、在播放时持有 PARTIAL_WAKE_LOCK。
 * 通知栏与锁屏上的媒体按键通过包内广播发回 NativePlayback 插件，再交给 ps-listen.js 执行。
 */
public class PlaybackService extends Service {
    public static final String CHANNEL_ID = "pickscore_listen";
    public static final int NOTIF_ID = 0x50534301;

    public static final String ACTION_START = "com.pickscore.app.playback.START";
    public static final String ACTION_UPDATE = "com.pickscore.app.playback.UPDATE";
    public static final String ACTION_STOP = "com.pickscore.app.playback.STOP";
    public static final String ACTION_TOGGLE = "com.pickscore.app.playback.TOGGLE";
    public static final String ACTION_PREV = "com.pickscore.app.playback.PREV";
    public static final String ACTION_NEXT = "com.pickscore.app.playback.NEXT";

    public static final String ACTION_EVENT = "com.pickscore.app.PLAYBACK_EVENT";
    public static final String EXTRA_ACTION = "action";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_PLAYING = "playing";
    public static final String EXTRA_POSITION_MS = "positionMs";
    public static final String EXTRA_DURATION_MS = "durationMs";
    public static final String EXTRA_HAS_PREV = "hasPrev";
    public static final String EXTRA_HAS_NEXT = "hasNext";

    private MediaSession session;
    private PowerManager.WakeLock wakeLock;
    private NotificationManager nm;
    private String title = "谱刻 PICKSCORE";
    private boolean playing = false;
    private boolean hasPrev = false;
    private boolean hasNext = false;
    private long durationMs = 0L;
    private long positionMs = 0L;
    private long lastNotifyAt = 0L;
    private static volatile PlaybackService instance = null;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    public static boolean isRunning() {
        return instance != null;
    }

    /** 服务已在运行时由插件直接投递状态更新，避免后台再次 startService/startForegroundService 被系统限制。 */
    public static void updateFromIntent(final Intent src) {
        if (src == null) return;
        MAIN.post(new Runnable() {
            @Override
            public void run() {
                PlaybackService s = instance;
                if (s != null) s.applyPayload(src);
            }
        });
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        createChannel();
        session = new MediaSession(this, "PickScoreListen");
        session.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                emit("play");
            }

            @Override
            public void onPause() {
                emit("pause");
            }

            @Override
            public void onSkipToNext() {
                emit("next");
            }

            @Override
            public void onSkipToPrevious() {
                emit("prev");
            }

            @Override
            public void onStop() {
                emit("stop");
                stopSelf();
            }

            @Override
            public void onSeekTo(long pos) {
                Intent i = new Intent(ACTION_EVENT);
                i.setPackage(getPackageName());
                i.putExtra(EXTRA_ACTION, "seek");
                i.putExtra(EXTRA_POSITION_MS, Math.max(0L, pos));
                sendBroadcast(i);
            }
        });
        session.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            emit("stop");
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_TOGGLE.equals(action)) {
            emit("toggle");
            return START_NOT_STICKY;
        }
        if (ACTION_PREV.equals(action)) {
            emit("prev");
            return START_NOT_STICKY;
        }
        if (ACTION_NEXT.equals(action)) {
            emit("next");
            return START_NOT_STICKY;
        }
        if (intent != null) applyPayload(intent);
        return START_NOT_STICKY;
    }

    private void applyPayload(Intent intent) {
        if (intent == null) return;
        if (intent.hasExtra(EXTRA_TITLE)) {
            String t = intent.getStringExtra(EXTRA_TITLE);
            title = (t == null || t.trim().isEmpty()) ? "谱刻 PICKSCORE" : t;
        }
        playing = intent.getBooleanExtra(EXTRA_PLAYING, playing);
        hasPrev = intent.getBooleanExtra(EXTRA_HAS_PREV, hasPrev);
        hasNext = intent.getBooleanExtra(EXTRA_HAS_NEXT, hasNext);
        durationMs = Math.max(0L, intent.getLongExtra(EXTRA_DURATION_MS, durationMs));
        positionMs = Math.max(0L, intent.getLongExtra(EXTRA_POSITION_MS, positionMs));
        promoteForeground();
        updateSessionState();
        updateWakeLock();
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID, "听歌模式播放", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("听歌模式的后台播放与锁屏控制");
        ch.setShowBadge(false);
        ch.setSound(null, null);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        if (nm != null) nm.createNotificationChannel(ch);
    }

    private PendingIntent serviceAction(String action, int reqCode) {
        Intent i = new Intent(this, PlaybackService.class);
        i.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, reqCode, i, flags);
    }

    private Notification buildNotification() {
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent content = PendingIntent.getActivity(this, 0, open, piFlags);

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_pickscore)
                .setContentTitle(title)
                .setContentText(playing ? "听歌模式 · 播放中" : "听歌模式 · 已暂停")
                .setContentIntent(content)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setColor(0xFF2F5BD0);
        if (Build.VERSION.SDK_INT >= 31) {
            b.setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        }
        if (hasPrev) {
            b.addAction(android.R.drawable.ic_media_previous, "上一首", serviceAction(ACTION_PREV, 1));
        }
        b.addAction(
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "暂停" : "播放",
                serviceAction(ACTION_TOGGLE, 2));
        if (hasNext) {
            b.addAction(android.R.drawable.ic_media_next, "下一首", serviceAction(ACTION_NEXT, 3));
        }
        b.addAction(android.R.drawable.ic_menu_close_clear_cancel, "关闭", serviceAction(ACTION_STOP, 4));
        return b.build();
    }

    private void promoteForeground() {
        Notification n = buildNotification();
        lastNotifyAt = SystemClock.elapsedRealtime();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    private void updateSessionState() {
        if (session == null) return;
        MediaMetadata.Builder md = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, "谱刻 PICKSCORE")
                .putString(MediaMetadata.METADATA_KEY_ALBUM, "听歌模式");
        if (durationMs > 0) md.putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
        try {
            session.setMetadata(md.build());
            long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                    | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP
                    | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SKIP_TO_NEXT
                    | PlaybackState.ACTION_SEEK_TO;
            int state = playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
            session.setPlaybackState(new PlaybackState.Builder()
                    .setActions(actions)
                    .setState(state, positionMs, playing ? 1f : 0f, SystemClock.elapsedRealtime())
                    .build());
        } catch (Throwable ignored) {
        }
    }

    private void emit(String action) {
        Intent i = new Intent(ACTION_EVENT);
        i.setPackage(getPackageName());
        i.putExtra(EXTRA_ACTION, action);
        sendBroadcast(i);
    }

    private void updateWakeLock() {
        try {
            if (playing) {
                if (wakeLock == null) {
                    PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                    if (pm == null) return;
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pickscore:listen");
                    wakeLock.setReferenceCounted(false);
                }
                if (!wakeLock.isHeld()) wakeLock.acquire(6L * 60L * 60L * 1000L);
            } else if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // 用户从最近任务划掉 App：WebView 已销毁，通知与前台服务不应残留
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Throwable ignored) {
        }
        try {
            if (session != null) {
                session.setActive(false);
                session.release();
            }
        } catch (Throwable ignored) {
        }
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}