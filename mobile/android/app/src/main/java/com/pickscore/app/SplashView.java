package com.pickscore.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BlurMaskFilter;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.os.SystemClock;
import android.util.AttributeSet;
import android.view.View;

import androidx.core.content.res.ResourcesCompat;

/**
 * 拾谱 PICKSCORE 原生开屏动画（v0.70.0）
 *
 * 与已定稿预览 / PWA / Windows 启动窗共用同一套时间轴（毫秒）：
 *   0–980    图标从底部滑入并淡入（淡入 680ms，scale 0.93→1）
 *   220–1320 字标柔焦淡入（blur 4.5→0、scale 0.955→1、字距 0.12→0.17em、淡入 820ms）
 *   1320–2370 静止停留 1.05s（不呼吸）
 *   2370–3210 图标先向上滑出并淡出
 *   2520–3380 字标晚 150ms 追出并淡出
 *   3380+     留白后交给 MainActivity 淡入主界面
 */
public class SplashView extends View {

    public interface OnDoneListener {
        void onSplashDone();
    }

    private static final long T_ICON_IN = 980L;
    private static final long T_WORD_DELAY = 220L;
    private static final long T_WORD_IN = 1320L;
    private static final long T_HOLD_END = T_WORD_IN + 1050L;
    private static final long T_ICON_OUT = 840L;
    private static final long T_WORD_OUT_DELAY = 150L;
    private static final long T_WORD_OUT = 860L;
    private static final long T_OUT_END = T_HOLD_END + T_WORD_OUT_DELAY + T_WORD_OUT;
    private static final long T_END = T_OUT_END + 120L;

    private static final String WORD_TEXT = "PICKSCORE";

    private float density;
    private int viewW, viewH;

    private float iconSize, iconRadius, gap, wordSize, wordBoxH;
    private float groupTop, iconCenterY, wordCenterY, wordBaseline, wordCenterX;
    private float startY, outY;

    private Bitmap iconBitmap;
    private Typeface wordTypeface;
    private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint glowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint iconShadowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint iconPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path iconClipPath = new Path();
    private final RectF iconRect = new RectF();
    private final float[] charWidths = new float[WORD_TEXT.length()];

    private long startTime = 0L;
    private boolean done = false;
    private boolean started = false;
    private OnDoneListener doneListener;

    public SplashView(Context context) {
        super(context);
        init(context);
    }

    public SplashView(Context context, AttributeSet attrs) {
        super(context, attrs);
        init(context);
    }

    public SplashView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
        init(context);
    }

    private void init(Context context) {
        density = context.getResources().getDisplayMetrics().density;
        // 文本渐变 / 柔焦 / 阴影需要软件图层，整屏 390×844 很轻量
        setLayerType(View.LAYER_TYPE_SOFTWARE, null);
        setBackgroundColor(Color.TRANSPARENT);
        iconBitmap = BitmapFactory.decodeResource(context.getResources(), R.drawable.splash_icon);
        wordTypeface = ResourcesCompat.getFont(context, R.font.dm_serif_display_italic);
        if (wordTypeface == null) wordTypeface = Typeface.create(Typeface.SERIF, Typeface.ITALIC);
        textPaint.setTypeface(wordTypeface);
        textPaint.setSubpixelText(true);
    }

    public void setOnDoneListener(OnDoneListener l) {
        this.doneListener = l;
    }

    /** 首次绘制后启动计时，避免 Activity 创建耗掉开头几帧 */
    public void start() {
        started = true;
        startTime = 0L;
        done = false;
        postInvalidateOnAnimation();
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        viewW = w;
        viewH = h;

        // 手机尺寸（<=640dp 宽）与预览页媒体查询保持一致：104 / 25 / 38 / 29
        boolean compact = w / density <= 640f;
        iconSize = (compact ? 104f : 108f) * density;
        iconRadius = (compact ? 25f : 26f) * density;
        gap = (compact ? 38f : 40f) * density;
        wordSize = (compact ? 29f : 30f) * density;
        wordBoxH = wordSize * 1.12f;

        float groupH = iconSize + gap + wordBoxH;
        float centerY = h / 2f;
        groupTop = centerY - groupH / 2f;
        iconCenterY = groupTop + iconSize / 2f;
        wordCenterY = groupTop + iconSize + gap + wordBoxH / 2f;
        startY = h + 34f * density - (centerY - groupH / 2f);
        outY = -(34f * density + centerY + groupH / 2f);

        textPaint.setTextSize(wordSize);
        Paint.FontMetrics fm = textPaint.getFontMetrics();
        wordBaseline = wordCenterY + wordBoxH / 2f - (fm.ascent + fm.descent) / 2f;
        for (int i = 0; i < WORD_TEXT.length(); i++) {
            charWidths[i] = textPaint.measureText(WORD_TEXT, i, i + 1);
        }

        // 背景：linear-gradient(180deg, #F9FBFF 0%, #F3F8FF 54%, #E9F2FF 100%)
        bgPaint.setShader(new LinearGradient(
                0f, 0f, 0f, h,
                new int[]{0xFFF9FBFF, 0xFFF3F8FF, 0xFFE9F2FF},
                new float[]{0f, 0.54f, 1f}, Shader.TileMode.CLAMP));

        // 顶部径向白光：radial-gradient(120% 72% at 50% 39%, #FFFFFF 0%, transparent 62%)
        RadialGradient radial = new RadialGradient(
                0f, 0f, 1f,
                new int[]{0xFFFFFFFF, 0x00FFFFFF},
                new float[]{0f, 0.62f}, Shader.TileMode.CLAMP);
        Matrix m = new Matrix();
        m.setScale(w * 0.60f, h * 0.36f);
        m.postTranslate(w / 2f, h * 0.39f);
        radial.setLocalMatrix(m);
        glowPaint.setShader(radial);

        // 字标竖向品牌蓝渐变 #6A9BFF 0% → #2F6BFF 48% → #1B4ED6 100%
        textPaint.setShader(new LinearGradient(
                0f, wordBaseline + fm.ascent, 0f, wordBaseline + fm.descent,
                new int[]{0xFF6A9BFF, 0xFF2F6BFF, 0xFF1B4ED6},
                new float[]{0f, 0.48f, 1f}, Shader.TileMode.CLAMP));

        iconShadowPaint.setColor(0xFFF3F8FF);
        iconPaint.setFilterBitmap(true);
    }

    private static float clamp01(float v) {
        return v < 0f ? 0f : (v > 1f ? 1f : v);
    }

    private static float easeOutQuad(float p) {
        p = clamp01(p);
        return 1f - (1f - p) * (1f - p);
    }

    private static float easeOutCubic(float p) {
        p = clamp01(p);
        return 1f - (float) Math.pow(1f - p, 3);
    }

    private static float easeInOutSine(float p) {
        p = clamp01(p);
        return -(float) (Math.cos(Math.PI * p) - 1f) / 2f;
    }

    private static float lerp(float a, float b, float p) {
        return a + (b - a) * p;
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (!started) return;
        long now = SystemClock.uptimeMillis();
        if (startTime == 0L) startTime = now;
        float t = (float) (now - startTime);

        // 背景
        canvas.drawRect(0f, 0f, viewW, viewH, bgPaint);
        canvas.drawRect(0f, 0f, viewW, viewH, glowPaint);

        float iconY, wordY, iconScale = 0.93f, iconOp = 0f, wordOp = 0f;
        float wordScale = 1f, wordBlur = 0f, wordTrack = 0.17f;
        iconY = startY;
        wordY = startY + 28f * density;

        if (t <= T_WORD_IN) {
            float pi = easeOutQuad(clamp01(t / T_ICON_IN));
            iconY = lerp(startY, 0f, pi);
            iconScale = lerp(0.93f, 1f, pi);
            iconOp = easeOutQuad(clamp01(t / 680f));

            float wp = clamp01((t - T_WORD_DELAY) / (float) (T_WORD_IN - T_WORD_DELAY));
            float pw = easeOutCubic(wp);
            wordY = lerp(startY + 30f * density, 0f, pw);
            wordScale = lerp(0.955f, 1f, pw);
            wordBlur = 4.5f * density * (1f - pw);
            wordTrack = lerp(0.12f, 0.17f, pw);
            wordOp = easeOutQuad(clamp01((t - T_WORD_DELAY) / 820f));
        } else if (t <= T_HOLD_END) {
            iconY = 0f;
            wordY = 0f;
            iconOp = 1f;
            wordOp = 1f;
            iconScale = 1f;
        } else if (t <= T_OUT_END) {
            float pIcon = clamp01((t - T_HOLD_END) / (float) T_ICON_OUT);
            float piOut = easeInOutSine(pIcon);
            iconY = lerp(0f, outY, piOut);
            iconScale = lerp(1f, 0.97f, piOut);
            iconOp = 1f - (float) Math.pow(pIcon, 1.15);

            float pWord = clamp01((t - T_HOLD_END - T_WORD_OUT_DELAY) / (float) T_WORD_OUT);
            float pwOut = easeInOutSine(pWord);
            wordY = lerp(0f, outY, pwOut);
            wordOp = 1f - (float) Math.pow(pWord, 1.15);
        } else {
            iconY = outY;
            wordY = outY;
            iconScale = 0.97f;
            iconOp = 0f;
            wordOp = 0f;
        }

        // ---- 图标 ----
        if (iconOp > 0.001f) {
            canvas.save();
            canvas.translate(viewW / 2f, iconCenterY + iconY);
            canvas.scale(iconScale, iconScale);
            iconRect.set(-iconSize / 2f, -iconSize / 2f, iconSize / 2f, iconSize / 2f);
            iconClipPath.reset();
            iconClipPath.addRoundRect(iconRect, iconRadius, iconRadius, Path.Direction.CW);

            // 柔和品牌蓝投影（对应 CSS 0 22px 40px -18px rgba(47,107,255,.40)）
            iconShadowPaint.setAlpha((int) (255 * iconOp));
            iconShadowPaint.setShadowLayer(16f * density, 0f, 9f * density, 0x662F6BFF);
            canvas.drawRoundRect(iconRect, iconRadius, iconRadius, iconShadowPaint);

            canvas.save();
            canvas.clipPath(iconClipPath);
            iconPaint.setAlpha((int) (255 * iconOp));
            if (iconBitmap != null) {
                canvas.drawBitmap(iconBitmap, null, iconRect, iconPaint);
            }
            canvas.restore();
            canvas.restore();
        }

        // ---- 字标 PICKSCORE ----
        if (wordOp > 0.001f) {
            Paint.FontMetrics fm = textPaint.getFontMetrics();
            float track = wordTrack * wordSize;
            float textW = track * (WORD_TEXT.length() - 1);
            for (float cw : charWidths) textW += cw;
            // CSS 的 padding-left:track + left:5px 组合，是整体右移 5px 再让 padding 居中
            float centerX = viewW / 2f + 5f * density + track / 2f;
            float left = centerX - textW / 2f;

            canvas.save();
            canvas.translate(centerX, wordCenterY + wordY);
            canvas.scale(wordScale, wordScale);
            canvas.translate(-centerX, -wordCenterY);

            textPaint.setAlpha((int) (255 * clamp01(wordOp)));
            textPaint.setMaskFilter(wordBlur > 0.08f
                    ? new BlurMaskFilter(wordBlur, BlurMaskFilter.Blur.NORMAL) : null);
            // drop-shadow(0 2px 2px rgba(23,58,150,.22))
            textPaint.setShadowLayer(2f * density, 0f, 2f * density, 0x38173A96);

            float x = left;
            for (int i = 0; i < WORD_TEXT.length(); i++) {
                canvas.drawText(WORD_TEXT, i, i + 1, x, wordBaseline, textPaint);
                x += charWidths[i] + track;
            }
            canvas.restore();
            textPaint.setMaskFilter(null);
            textPaint.setShadowLayer(0f, 0f, 0f, Color.TRANSPARENT);
        }

        if (t < T_END) {
            postInvalidateOnAnimation();
        } else if (!done) {
            done = true;
            if (doneListener != null) post(new Runnable() {
                @Override
                public void run() {
                    if (doneListener != null) doneListener.onSplashDone();
                }
            });
        }
    }

    @Override
    protected void onDetachedFromWindow() {
        super.onDetachedFromWindow();
        doneListener = null;
    }

    }