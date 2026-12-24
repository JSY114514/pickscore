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
 * 谱刻 PICKSCORE 原生开屏动画（v0.70.0 设计 / v0.70.1 硬件加速 / v0.70.2 全精灵位图渲染）
 *
 * 与定稿预览 / PWA / Windows 启动窗共用同一套时间轴（毫秒）：
 *   0–980    图标从底部滑入并淡入（淡入 680ms，scale 0.93→1）
 *   220–1320 字标柔焦淡入（blur 4.5→0、scale 0.955→1、字距 0.12→0.17em、淡入 820ms）
 *   1320–2370 静止停留 1.05s（不呼吸）
 *   2370–3210 图标先向上滑出并淡出
 *   2520–3380 字标晚 150ms 追出并淡出
 *   3380+     留白后交给 MainActivity 淡入主界面
 *
 * 性能要点（v0.70.2）：
 *   - 背景渐变 + 径向白光一次性烘焙成一张屏幕位图，逐帧只 blit 1 次；
 *   - 图标（含圆角与品牌蓝投影）预渲染成 ARGB 精灵；
 *   - 柔焦残影预渲染成 ARGB 位图；
 *   - 清晰字标逐字符预渲染成带渐变与轻投影的小位图（8 张小图），逐帧不再调用硬件 drawText /
 *     LinearGradient / shadowLayer，只按当前字距把 8 张小图 drawBitmap 到对应 x；
 *   - onDraw 里不再创建任何 Paint / Path / Shader / MaskFilter / FontMetrics，全部是已缓存位图的
 *     硬件加速 drawBitmap + translate/scale/alpha，避免中低端机 GPU 文字阴影与全屏渐变掉帧。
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
    private float groupTop, iconCenterY, wordCenterY, wordBaseline;
    private float wordCenterX;
    private float startY, outY;
    private float wordBaselineLocal;
    private float fmAscent, fmDescent;

    // 预渲染位图与一次性缓存对象（onSizeChanged 中创建，onDraw 只读）
    private Bitmap bgBitmap;
    private Bitmap iconBitmap;
    private Bitmap iconSprite;
    private float iconSpriteW, iconSpriteH;
    private Bitmap wordBlurSprite;
    private float wordBlurTop;
    private float wordBlurHalfW;
    private float wordBlurPadX;
    private Bitmap[] glyphSprites;
    private float glyphPadX, glyphPadY;

    private Typeface wordTypeface;
    private final Paint iconPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint blurSpritePaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint glyphPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint measurePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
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
        measurePaint.setTypeface(wordTypeface);
        measurePaint.setSubpixelText(true);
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
        if (w <= 0 || h <= 0) return;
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

        measurePaint.setTextSize(wordSize);
        Paint.FontMetrics fm = measurePaint.getFontMetrics();
        fmAscent = fm.ascent;
        fmDescent = fm.descent;
        wordBaseline = wordCenterY + wordBoxH / 2f - (fmAscent + fmDescent) / 2f;
        wordBaselineLocal = wordBaseline - wordCenterY;
        for (int i = 0; i < WORD_TEXT.length(); i++) {
            charWidths[i] = measurePaint.measureText(WORD_TEXT, i, i + 1);
        }

        buildBackground();
        buildIconSprite();
        buildWordBlurSprite();
        buildWordGlyphSprites();
    }

    /** 背景（线性三段渐变 + 径向白光 + 极淡中心蓝光）一次性烘焙为全屏位图 */
    private void buildBackground() {
        if (bgBitmap != null && !bgBitmap.isRecycled()) bgBitmap.recycle();
        bgBitmap = Bitmap.createBitmap(viewW, viewH, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bgBitmap);

        Paint base = new Paint(Paint.DITHER_FLAG);
        base.setShader(new LinearGradient(
                0f, 0f, 0f, viewH, BG_COLORS, BG_STOPS, Shader.TileMode.CLAMP));
        c.drawRect(0f, 0f, viewW, viewH, base);

        // 顶部径向白光：radial-gradient(120% 72% at 50% 39%, #FFFFFF 0%, transparent 62%)
        RadialGradient radial = new RadialGradient(
                0f, 0f, 1f,
                new int[]{0xFFFFFFFF, 0x00FFFFFF},
                new float[]{0f, 0.62f}, Shader.TileMode.CLAMP);
        Matrix m = new Matrix();
        m.setScale(viewW * 0.60f, viewH * 0.36f);
        m.postTranslate(viewW / 2f, viewH * 0.39f);
        radial.setLocalMatrix(m);
        Paint glow = new Paint(Paint.DITHER_FLAG);
        glow.setShader(radial);
        c.drawRect(0f, 0f, viewW, viewH, glow);

        // 中心极淡蓝氛围光（对应 CSS radial-gradient(46% 26% at 50% 48%, rgba(47,107,255,.055), transparent 72%)）
        RadialGradient blue = new RadialGradient(
                0f, 0f, 1f,
                new int[]{0x0E2F6BFF, 0x002F6BFF},
                new float[]{0f, 0.72f}, Shader.TileMode.CLAMP);
        Matrix bm = new Matrix();
        bm.setScale(viewW * 0.46f, viewH * 0.26f);
        bm.postTranslate(viewW / 2f, viewH * 0.48f);
        blue.setLocalMatrix(bm);
        Paint bluePaint = new Paint(Paint.DITHER_FLAG);
        bluePaint.setShader(blue);
        c.drawRect(0f, 0f, viewW, viewH, bluePaint);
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
        if (iconBitmap != null) {
            Paint bmp = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG | Paint.DITHER_FLAG);
            c.drawBitmap(iconBitmap, null, new RectF(l, t, r, b), bmp);
        }
        c.restore();
    }

    /** 一次性把「初始字距 0.12em + 4.5dp 柔焦」的字标烘焙为位图，入场时与清晰字标交叉淡入 */
    private void buildWordBlurSprite() {
        if (wordBlurSprite != null && !wordBlurSprite.isRecycled()) wordBlurSprite.recycle();
        float track = 0.12f * wordSize;
        float textW = 0f;
        float[] startWidths = new float[WORD_TEXT.length()];
        Paint mPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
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

    /**
     * 清晰字标逐字符预渲染：每个字一张带品牌蓝竖向渐变 + 2dp 轻投影的小位图。
     * 之后逐帧按实时字距（0.12→0.17em）摆放 8 张位图即可，不再每帧 drawText / 设置渐变与阴影。
     */
    private void buildWordGlyphSprites() {
        if (glyphSprites != null) {
            for (Bitmap b : glyphSprites) {
                if (b != null && !b.isRecycled()) b.recycle();
            }
        }
        glyphPadX = 10f * density;
        glyphPadY = 10f * density;
        int bh = Math.max(1, (int) Math.ceil((fmDescent - fmAscent) + glyphPadY * 2f));
        float baseY = glyphPadY - fmAscent;

        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
        p.setTypeface(wordTypeface);
        p.setTextSize(wordSize);
        p.setSubpixelText(true);
        p.setShader(new LinearGradient(
                0f, baseY + fmAscent, 0f, baseY + fmDescent,
                WORD_COLORS, WORD_STOPS, Shader.TileMode.CLAMP));
        p.setShadowLayer(2f * density, 0f, 2f * density, 0x38173A96);

        glyphSprites = new Bitmap[WORD_TEXT.length()];
        for (int i = 0; i < WORD_TEXT.length(); i++) {
            int gw = Math.max(1, (int) Math.ceil(charWidths[i] + glyphPadX * 2f));
            Bitmap bmp = Bitmap.createBitmap(gw, bh, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(bmp);
            c.drawText(WORD_TEXT, i, i + 1, glyphPadX, baseY, p);
            glyphSprites[i] = bmp;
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
        if (!started || viewW <= 0 || viewH <= 0) return;
        long now = SystemClock.uptimeMillis();
        if (startTime == 0L) startTime = now;
        float t = (float) (now - startTime);

        // 背景：整屏位图 1 次 blit（已烘焙全部渐变）
        if (bgBitmap != null) canvas.drawBitmap(bgBitmap, 0f, 0f, null);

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

        // ---- 字标 PICKSCORE（柔焦残影位图 + 逐字符预渲染位图，逐帧零文字绘制） ----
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
            if (alpha > 0 && glyphSprites != null) {
                glyphPaint.setAlpha(alpha);
                float x = -textW / 2f;
                float top = wordBaselineLocal + fmAscent - glyphPadY;
                for (int i = 0; i < glyphSprites.length; i++) {
                    canvas.drawBitmap(glyphSprites[i], x - glyphPadX, top, glyphPaint);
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
        if (bgBitmap != null && !bgBitmap.isRecycled()) bgBitmap.recycle();
        bgBitmap = null;
        if (iconSprite != null && !iconSprite.isRecycled()) iconSprite.recycle();
        iconSprite = null;
        if (wordBlurSprite != null && !wordBlurSprite.isRecycled()) wordBlurSprite.recycle();
        wordBlurSprite = null;
        if (glyphSprites != null) {
            for (Bitmap b : glyphSprites) {
                if (b != null && !b.isRecycled()) b.recycle();
            }
            glyphSprites = null;
        }
        if (iconBitmap != null && !iconBitmap.isRecycled()) iconBitmap.recycle();
        iconBitmap = null;
    }
}