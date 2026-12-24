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
 * 拾谱 PICKSCORE 原生开屏动画（v0.70.0 / v0.70.1 性能优化）
 *
 * 与已定稿预览 / PWA / Windows 启动窗共用同一套时间轴（毫秒）：
 *   0–980    图标从底部滑入并淡入（淡入 680ms，scale 0.93→1）
 *   220–1320 字标柔焦淡入（blur 4.5→0、scale 0.955→1、字距 0.12→0.17em、淡入 820ms）
 *   1320–2370 静止停留 1.05s（不呼吸）
 *   2370–3210 图标先向上滑出并淡出
 *   2520–3380 字标晚 150ms 追出并淡出
 *   3380+     留白后交给 MainActivity 淡入主界面
 *
 * 性能要点：不再使用整屏软件图层在 CPU 上逐帧重绘阴影 / 高斯模糊。
 * 图标（含圆角与品牌蓝投影）和字标柔焦残影各自预渲染成一张 ARGB 位图，
 * 动画期间只做 GPU 硬件加速的 drawBitmap / drawText + 矩阵变换；
 * 每帧不创建 Paint / BlurMaskFilter / Path，FontMetrics 也只取一次。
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
    private static final int[] WORD_COLORS = {0xFF6A9BFF, 0xFF2F6BFF, 0xFF1B4ED6};
    private static final float[] WORD_STOPS = {0f, 0.48f, 1f};
    private static final int[] BG_COLORS = {0xFFF9FBFF, 0xFFF3F8FF, 0xFFE9F2FF};
    private static final float[] BG_STOPS = {0f, 0.54f, 1f};

    private float density;
    private int viewW, viewH;

    private float iconSize, iconRadius, gap, wordSize, wordBoxH;
    private float groupTop, iconCenterY, wordCenterY, wordBaseline, wordCenterX;
    private float startY, outY;
    private float wordBaselineLocal;
    private float fmAscent, fmDescent;

    // 预渲染位图与一次性缓存对象（onSizeChanged 中创建，onDraw 只读）
    private Bitmap iconBitmap;
    private Bitmap iconSprite;
    private float iconSpriteW, iconSpriteH;
    private Bitmap wordBlurSprite;
    private float wordBlurTop;
    private float wordBlurHalfW;
    private float wordBlurPadX;

    private Typeface wordTypeface;
    private final Paint bgPaint = new Paint();
    private final Paint glowPaint = new Paint();
    private final Paint iconPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint blurSpritePaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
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
        // 默认硬件加速绘制；纸白底色由 View 背景兜底，避免首帧前透出黑/白闪屏
        setBackgroundColor(0xFFF3F8FF);
        iconBitmap = BitmapFactory.decodeResource(context.getResources(), R.drawable.splash_icon);
        wordTypeface = ResourcesCompat.getFont(context, R.font.dm_serif_display_italic);
        if (wordTypeface == null) wordTypeface = Typeface.create(Typeface.SERIF, Typeface.ITALIC);
        textPaint.setTypeface(wordTypeface);
        textPaint.setSubpixelText(true);
        iconPaint.setFilterBitmap(true);
        blurSpritePaint.setFilterBitmap(true);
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
        wordCenterX = w / 2f + 5f * density;
        startY = h + 34f * density - (centerY - groupH / 2f);
        outY = -(34f * density + centerY + groupH / 2f);

        textPaint.setTextSize(wordSize);
        Paint.FontMetrics fm = textPaint.getFontMetrics();
        fmAscent = fm.ascent;
        fmDescent = fm.descent;
        wordBaseline = wordCenterY + wordBoxH / 2f - (fmAscent + fmDescent) / 2f;
        wordBaselineLocal = wordBaseline - wordCenterY;
        for (int i = 0; i < WORD_TEXT.length(); i++) {
            charWidths[i] = textPaint.measureText(WORD_TEXT, i, i + 1);
        }

        // 背景：linear-gradient(180deg, #F9FBFF 0%, #F3F8FF 54%, #E9F2FF 100%)
        bgPaint.setShader(new LinearGradient(
                0f, 0f, 0f, h, BG_COLORS, BG_STOPS, Shader.TileMode.CLAMP));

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

        // 字标竖向品牌蓝渐变 #6A9BFF 0% → #2F6BFF 48% → #1B4ED6 100%（本地坐标系）
        textPaint.setColor(Color.WHITE);
        textPaint.setShader(new LinearGradient(
                0f, wordBaselineLocal + fmAscent, 0f, wordBaselineLocal + fmDescent,
                WORD_COLORS, WORD_STOPS, Shader.TileMode.CLAMP));
        // drop-shadow(0 2px 2px rgba(23,58,150,.22))：硬件加速 Canvas 原生支持文字阴影
        textPaint.setShadowLayer(2f * density, 0f, 2f * density, 0x38173A96);
        // 硬件 Canvas 不支持 BlurMaskFilter；柔焦改为预渲染位图（见 buildWordBlurSprite）
        textPaint.setMaskFilter(null);

        buildIconSprite();
        buildWordBlurSprite();
    }

    /** 一次性把圆角图标 + 品牌蓝投影烘焙成精灵位图，逐帧只 drawBitmap */
    private void buildIconSprite() {
        if (iconSprite != null && !iconSprite.isRecycled()) iconSprite.recycle();
        float pad = 44f * density;
        int sw = Math.max(1, Math.round(iconSize + pad * 2f));
        int sh = Math.max(1, Math.round(iconSize + pad * 2f));
        iconSprite = Bitmap.createBitmap(sw, sh, Bitmap.Config.ARGB_8888);
        iconSpriteW = sw;
        iconSpriteH = sh;

        Canvas c = new Canvas(iconSprite);
        float l = (sw - iconSize) / 2f;
        float t = (sh - iconSize) / 2f;
        float r = l + iconSize;
        float b = t + iconSize;

        // 柔和品牌蓝投影（对应 CSS 0 22px 40px -18px rgba(47,107,255,.40)）：只在建表时算一次高斯阴影
        Paint shadow = new Paint(Paint.ANTI_ALIAS_FLAG);
        shadow.setColor(0x662F6BFF);
        shadow.setShadowLayer(16f * density, 0f, 9f * density, 0x662F6BFF);
        c.drawRoundRect(l, t, r, b, iconRadius, iconRadius, shadow);

        Path clip = new Path();
        clip.addRoundRect(new RectF(l, t, r, b), iconRadius, iconRadius, Path.Direction.CW);
        c.save();
        c.clipPath(clip);
        if (iconBitmap != null) c.drawBitmap(iconBitmap, null, new RectF(l, t, r, b), iconPaint);
        c.restore();
    }

    /** 一次性把「初始字距 0.12em + 4.5dp 柔焦」的字标烘焙为位图，入场时与清晰字标交叉淡入 */
    private void buildWordBlurSprite() {
        if (wordBlurSprite != null && !wordBlurSprite.isRecycled()) wordBlurSprite.recycle();
        float track = 0.12f * wordSize;
        float textW = 0f;
        float[] startWidths = new float[WORD_TEXT.length()];
        Paint mPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        mPaint.setTypeface(wordTypeface);
        mPaint.setTextSize(wordSize);
        mPaint.setSubpixelText(true);
        for (int i = 0; i < WORD_TEXT.length(); i++) {
            startWidths[i] = mPaint.measureText(WORD_TEXT, i, i + 1);
            textW += startWidths[i];
        }
        textW += track * (WORD_TEXT.length() - 1);

        float padX = 22f * density;
        float padY = 22f * density;
        float top = wordBaselineLocal + fmAscent - padY;
        float bottom = wordBaselineLocal + fmDescent + padY;
        int bw = Math.max(1, (int) Math.ceil(textW + padX * 2f));
        int bh = Math.max(1, (int) Math.ceil(bottom - top));
        wordBlurSprite = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888);
        wordBlurTop = top;
        wordBlurHalfW = textW / 2f;
        wordBlurPadX = padX;

        Canvas c = new Canvas(wordBlurSprite);
        mPaint.setShader(new LinearGradient(
                0f, wordBaselineLocal + fmAscent - top, 0f, wordBaselineLocal + fmDescent - top,
                WORD_COLORS, WORD_STOPS, Shader.TileMode.CLAMP));
        mPaint.setMaskFilter(new BlurMaskFilter(4.5f * density, BlurMaskFilter.Blur.NORMAL));
        float x = padX;
        float baseline = wordBaselineLocal - top;
        for (int i = 0; i < WORD_TEXT.length(); i++) {
            c.drawText(WORD_TEXT, i, i + 1, x, baseline, mPaint);
            x += startWidths[i] + track;
        }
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
        if (!started || viewW <= 0 || viewH <= 0) return;
        long now = SystemClock.uptimeMillis();
        if (startTime == 0L) startTime = now;
        float t = (float) (now - startTime);

        // 背景（硬件加速的两个渐变矩形，开销极低）
        canvas.drawRect(0f, 0f, viewW, viewH, bgPaint);
        canvas.drawRect(0f, 0f, viewW, viewH, glowPaint);

        float iconY, wordY, iconScale = 0.93f, iconOp = 0f, wordOp = 0f;
        float wordScale = 1f, wordTrack = 0.17f;
        float wordCrispFactor = 1f, wordBlurFactor = 0f;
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
            wordTrack = lerp(0.12f, 0.17f, pw);
            wordOp = easeOutQuad(clamp01((t - T_WORD_DELAY) / 820f));
            // 柔焦位图 → 清晰字标的交叉淡入：不再每帧做模糊计算
            wordBlurFactor = (1f - pw) * 0.8f;
            wordCrispFactor = 0.35f + 0.65f * pw;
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

        // ---- 图标（预渲染精灵位图，逐帧仅平移/缩放/透明度） ----
        if (iconOp > 0.001f && iconSprite != null) {
            canvas.save();
            canvas.translate(viewW / 2f, iconCenterY + iconY);
            canvas.scale(iconScale, iconScale);
            iconPaint.setAlpha((int) (255 * clamp01(iconOp)));
            canvas.drawBitmap(iconSprite, -iconSpriteW / 2f, -iconSpriteH / 2f, iconPaint);
            canvas.restore();
        }

        // ---- 字标 PICKSCORE（硬件加速文字 + 预渲染柔焦残影，逐帧无新对象） ----
        if (wordOp > 0.001f) {
            float track = wordTrack * wordSize;
            float textW = track * (WORD_TEXT.length() - 1);
            for (int i = 0; i < charWidths.length; i++) textW += charWidths[i];

            canvas.save();
            // 与定稿一致：letter-spacing 末尾留白让整体轻微右移 track/2
            canvas.translate(wordCenterX + track / 2f, wordCenterY + wordY);
            canvas.scale(wordScale, wordScale);

            if (wordBlurFactor > 0.001f && wordBlurSprite != null) {
                blurSpritePaint.setAlpha((int) (255 * clamp01(wordOp * wordBlurFactor)));
                canvas.drawBitmap(wordBlurSprite, -wordBlurHalfW - wordBlurPadX, wordBlurTop, blurSpritePaint);
            }

            int alpha = (int) (255 * clamp01(wordOp * wordCrispFactor));
            if (alpha > 0) {
                textPaint.setAlpha(alpha);
                float x = -textW / 2f;
                for (int i = 0; i < WORD_TEXT.length(); i++) {
                    canvas.drawText(WORD_TEXT, i, i + 1, x, wordBaselineLocal, textPaint);
                    x += charWidths[i] + track;
                }
            }
            canvas.restore();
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
        if (iconSprite != null && !iconSprite.isRecycled()) iconSprite.recycle();
        if (wordBlurSprite != null && !wordBlurSprite.isRecycled()) wordBlurSprite.recycle();
        if (iconBitmap != null && !iconBitmap.isRecycled()) iconBitmap.recycle();
    }
}