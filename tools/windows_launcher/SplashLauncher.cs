// 谱刻 PICKSCORE · Windows 原生启动窗（v0.70.0）
// 与定稿预览 / Android / PWA 同一套开屏动画：
//   0–980 图标从底部滑入淡入；220–1320 字标柔焦淡入舒展；1320–2370 静止 1.05s；
//   2370–3210 图标先向上滑出淡出；2520–3380 字标晚 150ms 追出；随后打开主界面。
// 编译（csc .NET 4.8）：
//   csc /target:winexe /optimize+ /win32icon:谱刻.ico
//       /resource:..\..\web\fonts\DMSerifDisplay-Italic.ttf,DMSerifDisplay-Italic.ttf
//       /resource:..\..\web\icons\icon-512.png,SplashIcon.png
//       /r:System.Windows.Forms.dll /r:System.Drawing.dll /out:谱刻启动器.exe SplashLauncher.cs
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace PickScoreLauncher
{
    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static void Main(string[] args)
        {
            try { SetProcessDPIAware(); } catch { }
            string url = "http://127.0.0.1:8000/?nosplash=1";
            string health = "http://127.0.0.1:8000/api/health";
            bool waitHealth = false;
            bool noOpen = false;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--url" && i + 1 < args.Length) url = args[++i];
                else if (args[i] == "--health" && i + 1 < args.Length) health = args[++i];
                else if (args[i] == "--wait-health") waitHealth = true;
                else if (args[i] == "--no-open") noOpen = true;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SplashForm(url, health, waitHealth, noOpen));
        }
    }

    internal sealed class SplashForm : Form
    {
        // 时间轴（毫秒）— 与预览 / Android / PWA 完全一致
        private const double T_ICON_IN = 980, T_WORD_DELAY = 220, T_WORD_IN = 1320;
        private const double T_HOLD_END = T_WORD_IN + 1050;
        private const double T_ICON_OUT = 840, T_WORD_OUT_DELAY = 150, T_WORD_OUT = 860;
        private const double T_OUT_END = T_HOLD_END + T_WORD_OUT_DELAY + T_WORD_OUT;
        private const double T_END = T_OUT_END + 120;

        private readonly string _url;
        private readonly string _health;
        private readonly bool _waitHealth;
        private readonly bool _noOpen;
        private readonly System.Windows.Forms.Timer _timer;
        private readonly System.Diagnostics.Stopwatch _sw = new System.Diagnostics.Stopwatch();
        private readonly SplashCanvas _canvas;
        private volatile bool _healthOk;
        private volatile bool _stopHealth;
        private bool _animDone;
        private bool _opened;

        public SplashForm(string url, string health, bool waitHealth, bool noOpen)
        {
            _url = url;
            _health = health;
            _waitHealth = waitHealth;
            _noOpen = noOpen;
            _healthOk = !waitHealth;

            Text = "谱刻 PICKSCORE";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(420, 760);
            BackColor = Color.FromArgb(243, 248, 255);
            DoubleBuffered = true;
            KeyPreview = true;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            _canvas = new SplashCanvas();
            _canvas.Dock = DockStyle.Fill;
            Controls.Add(_canvas);

            if (waitHealth) StartHealthThread();

            _timer = new System.Windows.Forms.Timer();
            _timer.Interval = 15;
            _timer.Tick += OnTick;
            Shown += delegate
            {
                _sw.Start();
                _timer.Start();
            };
        }

        private void StartHealthThread()
        {
            Thread t = new Thread(delegate()
            {
                while (!_stopHealth)
                {
                    try
                    {
                        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(_health);
                        req.Timeout = 900;
                        req.ReadWriteTimeout = 900;
                        req.AllowAutoRedirect = false;
                        req.Proxy = null;
                        using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                        {
                            if ((int)resp.StatusCode == 200) { _healthOk = true; break; }
                        }
                    }
                    catch { }
                    Thread.Sleep(350);
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private void OnTick(object sender, EventArgs e)
        {
            double elapsed = _sw.Elapsed.TotalMilliseconds;
            if (!_animDone && elapsed >= T_END)
            {
                _animDone = true;
                _canvas.SetWaiting(true);
            }
            _canvas.SetElapsed(elapsed);
            if (_animDone && _healthOk && !_opened)
            {
                _opened = true;
                _timer.Stop();
                _stopHealth = true;
                OpenMain();
            }
        }

        private void OpenMain()
        {
            try
            {
                if (!_noOpen)
                {
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(_url)
                    {
                        UseShellExecute = true
                    });
                }
            }
            catch { }
            Close();
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            _stopHealth = true;
            if (_timer != null) { _timer.Stop(); _timer.Dispose(); }
            base.OnFormClosed(e);
        }
    }

    internal sealed class SplashCanvas : Control
    {
        private static readonly Color BrandMid = Color.FromArgb(47, 107, 255);
        // 与预览 / Android / PWA 共用时间轴（毫秒）
        private const double T_WORD_IN = 1320, T_ICON_IN = 980, T_WORD_DELAY = 220;
        private const double T_HOLD_END = T_WORD_IN + 1050;
        private const double T_ICON_OUT = 840, T_WORD_OUT_DELAY = 150, T_WORD_OUT = 860;
        private const double T_OUT_END = T_HOLD_END + T_WORD_OUT_DELAY + T_WORD_OUT;
        private const float IconSize = 108f, IconRadius = 26f, Gap = 40f, WordSize = 30f;
        private const string WordText = "PICKSCORE";

        private readonly Bitmap _icon;
        private Bitmap _iconShadow;
        private Bitmap _bg;
        private readonly PrivateFontCollection _pfc = new PrivateFontCollection();
        private readonly FontFamily _family;
        private readonly FontStyle _style;
        private byte[] _fontBytes;
        private double _elapsed;
        private bool _waiting;

        public SplashCanvas()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            BackColor = Color.FromArgb(243, 248, 255);
            try
            {
                using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("SplashIcon.png"))
                {
                    if (s != null) using (Bitmap tmp = new Bitmap(s)) _icon = new Bitmap(tmp);
                }
            }
            catch { }
            try
            {
                using (Stream fs = Assembly.GetExecutingAssembly().GetManifestResourceStream("DMSerifDisplay-Italic.ttf"))
                {
                    if (fs != null)
                    {
                        using (MemoryStream ms = new MemoryStream())
                        {
                            fs.CopyTo(ms);
                            _fontBytes = ms.ToArray();
                        }
                        IntPtr ptr = Marshal.AllocCoTaskMem(_fontBytes.Length);
                        Marshal.Copy(_fontBytes, 0, ptr, _fontBytes.Length);
                        _pfc.AddMemoryFont(ptr, _fontBytes.Length);
                    }
                }
            }
            catch { }
            _family = _pfc.Families.Length > 0 ? _pfc.Families[0] : FontFamily.GenericSerif;
            _style = _family.IsStyleAvailable(FontStyle.Italic) ? FontStyle.Italic : FontStyle.Regular;
            BuildIconShadowBitmap();
        }

        public void SetElapsed(double ms)
        {
            _elapsed = ms;
            Invalidate();
        }

        public void SetWaiting(bool waiting)
        {
            _waiting = waiting;
        }

        private static float Clamp01(float v) { return v < 0f ? 0f : (v > 1f ? 1f : v); }
        private static float EaseOutQuad(float p) { p = Clamp01(p); return 1f - (1f - p) * (1f - p); }
        private static float EaseOutCubic(float p) { p = Clamp01(p); return 1f - (float)Math.Pow(1f - p, 3); }
        private static float EaseInOutSine(float p) { p = Clamp01(p); return -(float)(Math.Cos(Math.PI * p) - 1f) / 2f; }
        private static float Lerp(float a, float b, float p) { return a + (b - a) * p; }

        private static GraphicsPath RoundRect(RectangleF r, float radius)
        {
            float d = radius * 2f;
            GraphicsPath p = new GraphicsPath();
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        /// <summary>按 CSS 三层背景逐像素合成一次（缓存位图），避免 GDI+ PathGradient 出现硬边圆环</summary>
        private static Bitmap BuildBackground(int w, int h)
        {
            if (w <= 0 || h <= 0) return null;
            Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppPArgb);
            BitmapData data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
            try
            {
                int[] px = new int[w * h];
                double rx1 = w * 1.20, ry1 = h * 0.72, cx1 = w * 0.50, cy1 = h * 0.39;
                double rx2 = w * 0.46, ry2 = h * 0.26, cx2 = w * 0.50, cy2 = h * 0.48;
                for (int y = 0; y < h; y++)
                {
                    double ty = h <= 1 ? 0 : y / (double)(h - 1);
                    double br, bg, bb;
                    if (ty <= 0.54)
                    {
                        double k = ty / 0.54;
                        br = Lerp(249, 243, k); bg = Lerp(251, 248, k); bb = Lerp(255, 255, k);
                    }
                    else
                    {
                        double k = (ty - 0.54) / 0.46;
                        br = Lerp(243, 233, k); bg = Lerp(248, 242, k); bb = Lerp(255, 255, k);
                    }
                    double dy1 = y - cy1, dy2 = y - cy2;
                    for (int x = 0; x < w; x++)
                    {
                        double r = br, g = bg, b = bb;
                        // 1) 顶部径向白光：radial-gradient(120% 72% at 50% 39%, #FFF 0%, transparent 62%)
                        double dx1 = x - cx1;
                        double d1 = Math.Sqrt((dx1 / rx1) * (dx1 / rx1) + (dy1 / ry1) * (dy1 / ry1));
                        double a1 = 1.0 - d1 / 0.62;
                        if (a1 > 0)
                        {
                            if (a1 > 1) a1 = 1;
                            r = r * (1 - a1) + 255 * a1;
                            g = g * (1 - a1) + 255 * a1;
                            b = b * (1 - a1) + 255 * a1;
                        }
                        // 2) 中央极淡品牌蓝氛围光：rgba(47,107,255,.055) 到 72% 透明
                        double dx2 = x - cx2;
                        double d2 = Math.Sqrt((dx2 / rx2) * (dx2 / rx2) + (dy2 / ry2) * (dy2 / ry2));
                        double a2 = 0.055 * (1.0 - d2 / 0.72);
                        if (a2 > 0)
                        {
                            r = r * (1 - a2) + 47 * a2;
                            g = g * (1 - a2) + 107 * a2;
                            b = b * (1 - a2) + 255 * a2;
                        }
                        int ri = (int)(r + 0.5), gi = (int)(g + 0.5), bi = (int)(b + 0.5);
                        px[y * w + x] = unchecked((int)0xFF000000) | (ri << 16) | (gi << 8) | bi;
                    }
                }
                Marshal.Copy(px, 0, data.Scan0, px.Length);
            }
            finally
            {
                bmp.UnlockBits(data);
            }
            return bmp;
        }

        private static double Lerp(double a, double b, double p) { return a + (b - a) * p; }

        private void BuildIconShadowBitmap()
        {
            int size = 180;
            Bitmap bmp = new Bitmap(size, size, PixelFormat.Format32bppPArgb);
            using (Graphics gb = Graphics.FromImage(bmp))
            using (GraphicsPath sp = RoundRect(new RectangleF((size - IconSize) / 2f, (size - IconSize) / 2f, IconSize, IconSize), IconRadius))
            using (SolidBrush sb = new SolidBrush(Color.FromArgb(110, 47, 107, 255)))
            {
                gb.Clear(Color.Transparent);
                gb.SmoothingMode = SmoothingMode.AntiAlias;
                gb.FillPath(sb, sp);
            }
            BoxBlur(bmp, 14);
            _iconShadow = bmp;
        }

        private GraphicsPath BuildWordPath(double trackEm, out RectangleF bounds)
        {
            GraphicsPath all = new GraphicsPath(FillMode.Winding);
            float track = (float)trackEm * WordSize;
            float x = 0f;
            using (Font measureFont = new Font(_family, WordSize, _style, GraphicsUnit.Pixel))
            using (StringFormat sf = (StringFormat)StringFormat.GenericTypographic.Clone())
            {
                sf.FormatFlags |= StringFormatFlags.MeasureTrailingSpaces;
                for (int i = 0; i < WordText.Length; i++)
                {
                    string ch = WordText.Substring(i, 1);
                    float adv = gMeasure(measureFont, ch, sf);
                    using (GraphicsPath cp = new GraphicsPath())
                    {
                        cp.AddString(ch, _family, (int)_style, WordSize, new PointF(x, 0f), sf);
                        all.AddPath(cp, false);
                    }
                    x += adv + (i < WordText.Length - 1 ? track : 0f);
                }
            }
            bounds = all.GetBounds();
            all.Transform(new Matrix(1, 0, 0, 1, 0, 0));
            return all;
        }

        private static float gMeasure(Font font, string text, StringFormat sf)
        {
            using (Bitmap bmp = new Bitmap(1, 1))
            using (Graphics gg = Graphics.FromImage(bmp))
                return gg.MeasureString(text, font, 1000, sf).Width;
        }

        private static Bitmap BlurPath(GraphicsPath path, RectangleF pb, float radius, ColorBlend blend, float alpha)
        {
            int pad = (int)Math.Ceiling(radius * 2.2f) + 4;
            int bw = Math.Max(2, (int)Math.Ceiling(pb.Width) + pad * 2);
            int bh = Math.Max(2, (int)Math.Ceiling(pb.Height) + pad * 2);
            Bitmap bmp = new Bitmap(bw, bh, PixelFormat.Format32bppPArgb);
            using (Graphics gb = Graphics.FromImage(bmp))
            {
                gb.Clear(Color.Transparent);
                gb.SmoothingMode = SmoothingMode.AntiAlias;
                gb.TranslateTransform(pad - pb.X, pad - pb.Y);
                using (LinearGradientBrush lb = new LinearGradientBrush(
                    new PointF(0, pb.Top), new PointF(0, pb.Bottom), Color.Black, Color.Black))
                {
                    lb.InterpolationColors = new ColorBlend
                    {
                        Colors = new[]
                        {
                            Color.FromArgb((int)(255 * alpha), blend.Colors[0]),
                            Color.FromArgb((int)(255 * alpha), blend.Colors[1]),
                            Color.FromArgb((int)(255 * alpha), blend.Colors[2])
                        },
                        Positions = new[] { 0f, 0.48f, 1f }
                    };
                    gb.FillPath(lb, path);
                }
            }
            int r = Math.Max(1, (int)Math.Round(radius));
            BoxBlur(bmp, r);
            return bmp;
        }

        private static void BoxBlur(Bitmap bmp, int radius)
        {
            int w = bmp.Width, h = bmp.Height;
            BitmapData data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadWrite, PixelFormat.Format32bppPArgb);
            try
            {
                int stride = data.Stride;
                byte[] px = new byte[stride * h];
                Marshal.Copy(data.Scan0, px, 0, px.Length);
                byte[] tmp = new byte[px.Length];
                int win = radius * 2 + 1;
                // 横向
                for (int y = 0; y < h; y++)
                {
                    int row = y * stride;
                    int[] sum = new int[4];
                    for (int x = -radius; x <= radius; x++)
                    {
                        int xx = Math.Max(0, Math.Min(w - 1, x));
                        int o = row + xx * 4;
                        for (int c = 0; c < 4; c++) sum[c] += px[o + c];
                    }
                    for (int x = 0; x < w; x++)
                    {
                        int o = row + x * 4;
                        for (int c = 0; c < 4; c++) tmp[o + c] = (byte)(sum[c] / win);
                        int addX = Math.Min(w - 1, x + radius + 1);
                        int remX = Math.Max(0, x - radius);
                        int oa = row + addX * 4, or = row + remX * 4;
                        for (int c = 0; c < 4; c++) sum[c] += px[oa + c] - px[or + c];
                    }
                }
                // 纵向
                for (int x = 0; x < w; x++)
                {
                    int[] sum = new int[4];
                    for (int y = -radius; y <= radius; y++)
                    {
                        int yy = Math.Max(0, Math.Min(h - 1, y));
                        int o = yy * stride + x * 4;
                        for (int c = 0; c < 4; c++) sum[c] += tmp[o + c];
                    }
                    for (int y = 0; y < h; y++)
                    {
                        int o = y * stride + x * 4;
                        for (int c = 0; c < 4; c++) px[o + c] = (byte)(sum[c] / win);
                        int addY = Math.Min(h - 1, y + radius + 1);
                        int remY = Math.Max(0, y - radius);
                        int oa = addY * stride + x * 4, or = remY * stride + x * 4;
                        for (int c = 0; c < 4; c++) sum[c] += tmp[oa + c] - tmp[or + c];
                    }
                }
                Marshal.Copy(px, 0, data.Scan0, px.Length);
            }
            finally
            {
                bmp.UnlockBits(data);
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;

            int w = ClientSize.Width, h = ClientSize.Height;
            if (_bg == null || _bg.Width != w || _bg.Height != h)
            {
                if (_bg != null) _bg.Dispose();
                _bg = BuildBackground(w, h);
            }
            if (_bg != null) g.DrawImageUnscaled(_bg, 0, 0);

            float wordBoxH = WordSize * 1.12f;
            float groupH = IconSize + Gap + wordBoxH;
            float centerY = h / 2f;
            float groupTop = centerY - groupH / 2f;
            float iconCenterY = groupTop + IconSize / 2f;
            float wordCenterY = groupTop + IconSize + Gap + wordBoxH / 2f;
            float startY = h + 34f - (centerY - groupH / 2f);
            float outY = -(34f + centerY + groupH / 2f);

            float t = (float)_elapsed;
            float iconY = startY, wordY = startY + 28f, iconScale = 0.93f, iconOp = 0f, wordOp = 0f;
            float wordScale = 1f, wordBlur = 0f, wordTrack = 0.17f;

            if (t <= T_WORD_IN)
            {
                float pi = EaseOutQuad(Clamp01(t / (float)T_ICON_IN));
                iconY = Lerp(startY, 0f, pi);
                iconScale = Lerp(0.93f, 1f, pi);
                iconOp = EaseOutQuad(Clamp01(t / 680f));
                float wp = Clamp01((t - (float)T_WORD_DELAY) / (float)(T_WORD_IN - T_WORD_DELAY));
                float pw = EaseOutCubic(wp);
                wordY = Lerp(startY + 30f, 0f, pw);
                wordScale = Lerp(0.955f, 1f, pw);
                wordBlur = 4.5f * (1f - pw);
                wordTrack = Lerp(0.12f, 0.17f, pw);
                wordOp = EaseOutQuad(Clamp01((t - (float)T_WORD_DELAY) / 820f));
            }
            else if (t <= T_HOLD_END)
            {
                iconY = 0f; wordY = 0f; iconOp = 1f; wordOp = 1f; iconScale = 1f;
            }
            else if (t <= T_OUT_END)
            {
                float pIcon = Clamp01((t - (float)T_HOLD_END) / (float)T_ICON_OUT);
                float piOut = EaseInOutSine(pIcon);
                iconY = Lerp(0f, outY, piOut);
                iconScale = Lerp(1f, 0.97f, piOut);
                iconOp = 1f - (float)Math.Pow(pIcon, 1.15);
                float pWord = Clamp01((t - (float)T_HOLD_END - (float)T_WORD_OUT_DELAY) / (float)T_WORD_OUT);
                float pwOut = EaseInOutSine(pWord);
                wordY = Lerp(0f, outY, pwOut);
                wordOp = 1f - (float)Math.Pow(pWord, 1.15);
            }
            else
            {
                iconY = outY; wordY = outY; iconScale = 0.97f; iconOp = 0f; wordOp = 0f;
            }

            // ---- 图标 ----
            if (iconOp > 0.001f && _icon != null)
            {
                GraphicsState st0 = g.Save();
                g.TranslateTransform(w / 2f, iconCenterY + iconY);
                g.ScaleTransform(iconScale, iconScale);

                // 预模糊的品牌蓝投影（对应 CSS 0 22px 40px -18px rgba(47,107,255,.40)）
                if (_iconShadow != null)
                {
                    float ss = _iconShadow.Width;
                    using (ImageAttributes sha = new ImageAttributes())
                    {
                        ColorMatrix scm = new ColorMatrix();
                        scm.Matrix33 = iconOp;
                        sha.SetColorMatrix(scm);
                        g.DrawImage(_iconShadow, new Rectangle((int)Math.Round(-ss / 2f), (int)Math.Round(-ss / 2f + 10f),
                            (int)ss, (int)ss), 0, 0, _iconShadow.Width, _iconShadow.Height, GraphicsUnit.Pixel, sha);
                    }
                }

                RectangleF ir = new RectangleF(-IconSize / 2f, -IconSize / 2f, IconSize, IconSize);
                using (GraphicsPath clip = RoundRect(ir, IconRadius))
                {
                    GraphicsState st1 = g.Save();
                    g.SetClip(clip, CombineMode.Intersect);
                    using (ImageAttributes ia = new ImageAttributes())
                    {
                        ColorMatrix cm = new ColorMatrix();
                        cm.Matrix33 = iconOp;
                        ia.SetColorMatrix(cm);
                        Rectangle dst = new Rectangle((int)Math.Round(ir.X), (int)Math.Round(ir.Y),
                            (int)Math.Round(ir.Width), (int)Math.Round(ir.Height));
                        g.DrawImage(_icon, dst,
                            0, 0, _icon.Width, _icon.Height, GraphicsUnit.Pixel, ia);
                    }
                    g.Restore(st1);
                }
                g.Restore(st0);
            }

            // ---- 字标 PICKSCORE ----
            if (wordOp > 0.001f)
            {
                float track = wordTrack * WordSize;
                GraphicsPath wordPath = null;
                try
                {
                    RectangleF bounds;
                    wordPath = BuildWordPath(wordTrack, out bounds);
                    // 局部坐标：以字标中心为原点，便于缩放/上滑
                    float cx = w / 2f + 5f + track / 2f;
                    float centerYLocal = wordCenterY;
                    wordPath.Transform(new Matrix(1, 0, 0, 1, -bounds.Left - bounds.Width / 2f, -bounds.Top - bounds.Height / 2f));
                    RectangleF localB = wordPath.GetBounds();

                    GraphicsState stWord = g.Save();
                    g.TranslateTransform(cx, centerYLocal + wordY);
                    g.ScaleTransform(wordScale, wordScale);

                    ColorBlend blend = new ColorBlend
                    {
                        Colors = new[] { Color.FromArgb(106, 155, 255), Color.FromArgb(47, 107, 255), Color.FromArgb(27, 78, 214) },
                        Positions = new[] { 0f, 0.48f, 1f }
                    };

                    if (wordBlur > 0.08f)
                    {
                        using (Bitmap blurred = BlurPath(wordPath, localB, wordBlur, blend, wordOp))
                        {
                            float dx = localB.X - ((int)Math.Ceiling(4.5f * 2.2f) + 4);
                            float dy = localB.Y - ((int)Math.Ceiling(4.5f * 2.2f) + 4);
                            // BlurPath 中按实际半径留边，这里按相同公式重算偏移
                            int pad = (int)Math.Ceiling(wordBlur * 2.2f) + 4;
                            dx = localB.X - pad;
                            dy = localB.Y - pad;
                            // 阴影跟随柔焦字标
                            using (GraphicsPath sh = (GraphicsPath)wordPath.Clone())
                            {
                                sh.Transform(new Matrix(1, 0, 0, 1, 0, 2f));
                                using (SolidBrush sb = new SolidBrush(Color.FromArgb((int)(56 * wordOp), 23, 58, 150)))
                                    g.FillPath(sb, sh);
                            }
                            g.DrawImage(blurred, dx, dy, blurred.Width, blurred.Height);
                        }
                    }
                    else
                    {
                        using (GraphicsPath sh = (GraphicsPath)wordPath.Clone())
                        {
                            sh.Transform(new Matrix(1, 0, 0, 1, 0, 2f));
                            using (SolidBrush sb = new SolidBrush(Color.FromArgb((int)(56 * wordOp), 23, 58, 150)))
                                g.FillPath(sb, sh);
                        }
                        using (LinearGradientBrush lb = new LinearGradientBrush(
                            new PointF(0, localB.Top), new PointF(0, localB.Bottom), Color.Black, Color.Black))
                        {
                            lb.InterpolationColors = new ColorBlend
                            {
                                Colors = new[]
                                {
                                    Color.FromArgb((int)(255 * wordOp), blend.Colors[0]),
                                    Color.FromArgb((int)(255 * wordOp), blend.Colors[1]),
                                    Color.FromArgb((int)(255 * wordOp), blend.Colors[2])
                                },
                                Positions = new[] { 0f, 0.48f, 1f }
                            };
                            g.FillPath(lb, wordPath);
                        }
                    }
                    g.Restore(stWord);
                }
                finally
                {
                    if (wordPath != null) wordPath.Dispose();
                }
            }

            // 动画结束后若后端还没就绪：只在底部显示一枚很淡的脉冲小点，不增加任何文案
            if (_waiting)
            {
                float pulse = 0.35f + 0.35f * (float)(Math.Sin(_elapsed / 520.0) * 0.5 + 0.5);
                float pw = 64f, ph = 4f;
                RectangleF pr = new RectangleF(w / 2f - pw / 2f, h - 46f, pw, ph);
                using (GraphicsPath pp = RoundRect(pr, 2f))
                using (SolidBrush sb = new SolidBrush(Color.FromArgb((int)(255 * pulse * 0.55f), 47, 107, 255)))
                    g.FillPath(sb, pp);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (_icon != null) _icon.Dispose();
                if (_iconShadow != null) _iconShadow.Dispose();
                if (_bg != null) _bg.Dispose();
                _pfc.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}