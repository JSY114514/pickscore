package com.pickscore.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.lifecycle.Lifecycle;

import com.google.common.util.concurrent.ListenableFuture;
import com.google.mlkit.vision.barcode.BarcodeScanner;
import com.google.mlkit.vision.barcode.BarcodeScannerOptions;
import com.google.mlkit.vision.barcode.BarcodeScanning;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.common.InputImage;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 谱刻 PICKSCORE · v0.72.0 原生全屏扫码页。
 *
 * 完全独立于 WebView / 第三方 startScan 预览层：
 *   1) 自己在 Activity 内申请 CAMERA 权限；
 *   2) 授权结果回来后等页面真正 onResume 再绑定 CameraX（避免授权弹窗刚关闭时绑定失败）；
 *   3) PreviewView 直接铺满全屏，ML Kit 只识别二维码；
 *   4) 识别成功把 rawValue 返回给 NativeQrScannerPlugin，取消返回 cancelled。
 */
public class QrScanActivity extends AppCompatActivity {
    public static final String EXTRA_RAW_VALUE = "rawValue";
    public static final String EXTRA_ERROR = "error";
    private static final int REQ_CAMERA = 7201;

    private PreviewView previewView;
    private TextView hintView;
    private Button torchBtn;
    private ProcessCameraProvider cameraProvider;
    private Camera camera;
    private BarcodeScanner scanner;
    private ExecutorService analyzerExecutor;
    private boolean wantStart = false;
    private boolean cameraStarting = false;
    private boolean cameraStarted = false;
    private boolean torchOn = false;
    private boolean finished = false;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window w = getWindow();
        w.setStatusBarColor(Color.BLACK);
        w.setNavigationBarColor(Color.BLACK);
        setContentView(buildContentView());

        BarcodeScannerOptions opts = new BarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
                .build();
        scanner = BarcodeScanning.getClient(opts);
        analyzerExecutor = Executors.newSingleThreadExecutor();

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            scheduleStart(60);
        } else {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
        }
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private GradientDrawable pill(int color, int strokeColor) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(22));
        if (strokeColor != 0) g.setStroke(dp(1), strokeColor);
        return g;
    }

    private View buildContentView() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        previewView = new PreviewView(this);
        previewView.setScaleType(PreviewView.ScaleType.FILL_CENTER);
        previewView.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
        root.addView(previewView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        ScanMaskView mask = new ScanMaskView(this);
        root.addView(mask, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // 顶部栏：取消 / 标题 / 手电筒
        FrameLayout top = new FrameLayout(this);
        FrameLayout.LayoutParams topLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56));
        topLp.gravity = Gravity.TOP;
        root.addView(top, topLp);

        Button cancel = new Button(this);
        cancel.setText("取消");
        cancel.setTextColor(Color.WHITE);
        cancel.setTextSize(15);
        cancel.setAllCaps(false);
        cancel.setBackground(pill(0x66000000, 0x33FFFFFF));
        cancel.setPadding(dp(14), 0, dp(14), 0);
        cancel.setOnClickListener(v -> finishWithCancel());
        FrameLayout.LayoutParams cLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(38), Gravity.START | Gravity.CENTER_VERTICAL);
        cLp.leftMargin = dp(14);
        top.addView(cancel, cLp);

        TextView title = new TextView(this);
        title.setText("扫码连接电脑");
        title.setTextColor(Color.WHITE);
        title.setTextSize(17);
        title.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams tLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        top.addView(title, tLp);

        torchBtn = new Button(this);
        torchBtn.setText("手电筒");
        torchBtn.setTextColor(Color.WHITE);
        torchBtn.setTextSize(13);
        torchBtn.setAllCaps(false);
        torchBtn.setBackground(pill(0x66000000, 0x33FFFFFF));
        torchBtn.setPadding(dp(12), 0, dp(12), 0);
        torchBtn.setVisibility(View.GONE);
        torchBtn.setOnClickListener(v -> toggleTorch());
        FrameLayout.LayoutParams tl = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(38), Gravity.END | Gravity.CENTER_VERTICAL);
        tl.rightMargin = dp(14);
        top.addView(torchBtn, tl);

        hintView = new TextView(this);
        hintView.setText("对准电脑端「手机连接」里的二维码");
        hintView.setTextColor(0xE6FFFFFF);
        hintView.setTextSize(14);
        hintView.setGravity(Gravity.CENTER);
        hintView.setPadding(dp(20), dp(10), dp(20), dp(10));
        hintView.setBackground(pill(0x66000000, 0));
        FrameLayout.LayoutParams hLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        hLp.bottomMargin = dp(56);
        root.addView(hintView, hLp);

        return root;
    }

    private void scheduleStart(long delayMs) {
        wantStart = true;
        mainHandler.postDelayed(() -> {
            if (finished || cameraStarted || cameraStarting) return;
            if (getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) {
                wantStart = false;
                startCamera();
            }
        }, delayMs);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (wantStart && !cameraStarted && !cameraStarting && !finished) {
            wantStart = false;
            startCamera();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_CAMERA || finished) return;
        boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            // 授权弹窗刚关闭时 Activity 可能还没恢复；延迟到 onResume 后绑定相机
            scheduleStart(160);
        } else {
            finishWithError("没有相机权限，请在系统设置里允许谱刻使用相机");
        }
    }

    private void startCamera() {
        if (finished || cameraStarting || cameraStarted) return;
        cameraStarting = true;
        if (hintView != null) hintView.setText("正在启动相机…");
        try {
            ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(this);
            future.addListener(() -> {
                if (finished) return;
                try {
                    cameraProvider = future.get();
                    cameraProvider.unbindAll();

                    Preview preview = new Preview.Builder().build();
                    preview.setSurfaceProvider(previewView.getSurfaceProvider());

                    ImageAnalysis analysis = new ImageAnalysis.Builder()
                            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                            .build();
                    analysis.setAnalyzer(analyzerExecutor, this::analyze);

                    CameraSelector selector = CameraSelector.DEFAULT_BACK_CAMERA;
                    camera = cameraProvider.bindToLifecycle(this, selector, preview, analysis);
                    cameraStarting = false;
                    cameraStarted = true;
                    if (hintView != null) hintView.setText("对准电脑端「手机连接」里的二维码");
                    try {
                        if (camera.getCameraInfo().hasFlashUnit()) {
                            torchBtn.setVisibility(View.VISIBLE);
                        }
                    } catch (Throwable ignored) {}
                } catch (Throwable e) {
                    cameraStarting = false;
                    finishWithError("无法启动相机：" + shortMsg(e));
                }
            }, ContextCompat.getMainExecutor(this));
        } catch (Throwable e) {
            cameraStarting = false;
            finishWithError("无法启动相机：" + shortMsg(e));
        }
    }

    private void analyze(ImageProxy image) {
        if (finished || image.getImage() == null) {
            image.close();
            return;
        }
        InputImage input;
        try {
            input = InputImage.fromMediaImage(image.getImage(), image.getImageInfo().getRotationDegrees());
        } catch (Throwable e) {
            image.close();
            return;
        }
        scanner.process(input)
                .addOnSuccessListener(barcodes -> {
                    if (finished || barcodes == null) return;
                    for (Barcode b : barcodes) {
                        String raw = b.getRawValue();
                        if (raw != null && !raw.trim().isEmpty()) {
                            finishWithResult(raw.trim());
                            return;
                        }
                    }
                })
                .addOnCompleteListener(task -> image.close());
    }

    private void toggleTorch() {
        if (camera == null) return;
        boolean next = !torchOn;
        try {
            ListenableFuture<Void> f = camera.getCameraControl().enableTorch(next);
            f.addListener(() -> {
                torchOn = next;
                torchBtn.setText(next ? "关闭" : "手电筒");
            }, ContextCompat.getMainExecutor(this));
        } catch (Throwable e) {
            if (hintView != null) hintView.setText("当前设备手电筒不可用，可继续对准二维码");
        }
    }

    private String shortMsg(Throwable e) {
        String m = e.getMessage();
        if (m == null || m.isEmpty()) m = e.getClass().getSimpleName();
        return m.length() > 90 ? m.substring(0, 90) : m;
    }

    private void finishWithResult(String raw) {
        if (finished) return;
        finished = true;
        Intent data = new Intent();
        data.putExtra(EXTRA_RAW_VALUE, raw);
        setResult(RESULT_OK, data);
        finish();
    }

    private void finishWithError(String msg) {
        if (finished) return;
        finished = true;
        Intent data = new Intent();
        data.putExtra(EXTRA_ERROR, msg == null ? "扫码启动失败" : msg);
        setResult(RESULT_CANCELED, data);
        finish();
    }

    private void finishWithCancel() {
        if (finished) return;
        finished = true;
        setResult(RESULT_CANCELED);
        finish();
    }

    @Override
    protected void onDestroy() {
        finished = true;
        mainHandler.removeCallbacksAndMessages(null);
        try { if (cameraProvider != null) cameraProvider.unbindAll(); } catch (Throwable ignored) {}
        try { if (scanner != null) scanner.close(); } catch (Throwable ignored) {}
        try { if (analyzerExecutor != null) analyzerExecutor.shutdown(); } catch (Throwable ignored) {}
        super.onDestroy();
    }

    /** 扫描框遮罩：中间挖空透明，四角画品牌色取景角 */
    private static class ScanMaskView extends View {
        private final Paint dim = new Paint();
        private final Paint corner = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF hole = new RectF();

        ScanMaskView(Context ctx) {
            super(ctx);
            dim.setColor(0x99000000);
            dim.setStyle(Paint.Style.FILL);
            corner.setColor(0xFF7DE8C3);
            corner.setStyle(Paint.Style.STROKE);
            corner.setStrokeWidth(ctx.getResources().getDisplayMetrics().density * 3f);
            corner.setStrokeCap(Paint.Cap.ROUND);
        }

        @Override
        protected void onDraw(@NonNull Canvas c) {
            super.onDraw(c);
            float w = getWidth(), h = getHeight();
            float side = Math.min(w, h) * 0.68f;
            float cx = w / 2f, cy = h * 0.46f;
            hole.set(cx - side / 2f, cy - side / 2f, cx + side / 2f, cy + side / 2f);
            c.drawRect(0, 0, w, hole.top, dim);
            c.drawRect(0, hole.bottom, w, h, dim);
            c.drawRect(0, hole.top, hole.left, hole.bottom, dim);
            c.drawRect(hole.right, hole.top, w, hole.bottom, dim);
            float len = side * 0.16f, r = side * 0.06f;
            // 左上
            c.drawLine(hole.left, hole.top + len, hole.left, hole.top + r, corner);
            c.drawLine(hole.left, hole.top + r, hole.left + r, hole.top, corner);
            c.drawLine(hole.left + r, hole.top, hole.left + len, hole.top, corner);
            // 右上
            c.drawLine(hole.right, hole.top + len, hole.right, hole.top + r, corner);
            c.drawLine(hole.right, hole.top + r, hole.right - r, hole.top, corner);
            c.drawLine(hole.right - r, hole.top, hole.right - len, hole.top, corner);
            // 左下
            c.drawLine(hole.left, hole.bottom - len, hole.left, hole.bottom - r, corner);
            c.drawLine(hole.left, hole.bottom - r, hole.left + r, hole.bottom, corner);
            c.drawLine(hole.left + r, hole.bottom, hole.left + len, hole.bottom, corner);
            // 右下
            c.drawLine(hole.right, hole.bottom - len, hole.right, hole.bottom - r, corner);
            c.drawLine(hole.right, hole.bottom - r, hole.right - r, hole.bottom, corner);
            c.drawLine(hole.right - r, hole.bottom, hole.right - len, hole.bottom, corner);
        }
    }
}