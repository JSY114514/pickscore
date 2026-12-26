/* 谱刻 PICKSCORE · v0.71.0 手机 PWA Service Worker
   静态资源：先用缓存秒开，同时后台拉新；断网也能看谱 / 本地复音识别 / 真实音色试听 / 跟弹。
   后端接口与分享页一律不拦截（有后端时仍走实时接口）。 */
const CACHE_NAME = 'pickscore-pwa-v0.79.0';
const SCOPE = new URL('./', self.location.href).href;
const ASSETS = [
  SCOPE,
  SCOPE + 'index.html',
  SCOPE + 'style.css?v=0.79.0',
  SCOPE + 'hw.js?v=0.79.0',
  SCOPE + 'detect-worker.js',
  SCOPE + 'bp-worker.js',
  SCOPE + 'hft-worker.js',
  SCOPE + 'app.js?v=0.79.0',
  SCOPE + 'manifest.webmanifest?v=0.79.0',
  SCOPE + 'vendor/abcjs-basic-min.js?v=0.79.0',
  /* v0.68.2：verovio（7.4 MB）也预缓存，离线本地识别 / MIDI 都能直接看专业谱面 */
  SCOPE + 'vendor/verovio-toolkit-wasm.js',
  SCOPE + 'vendor/qrcode.min.js?v=0.79.0',
  /* v0.68.0：本地复音识别（onnxruntime-web WASM + Basic Pitch 模型）离线可用 */
  SCOPE + 'vendor/ort/ort.wasm.min.js?v=0.79.0',
  SCOPE + 'vendor/ort/ort-wasm-simd.wasm',
  SCOPE + 'vendor/bp/nmp.onnx',
  /* v0.68.2：本地高精度复音识别（Sony hFT-Transformer int4 + onnxruntime-web WebGPU） */
  SCOPE + 'vendor/hft/freq.onnx',
  SCOPE + 'vendor/hft/time.onnx',
  SCOPE + 'vendor/hft/mel_fb.bin',
  SCOPE + 'vendor/hft/hann.bin',
  SCOPE + 'vendor/ort-webgpu/ort.webgpu.min.mjs',
  SCOPE + 'vendor/ort-webgpu/ort-wasm-simd-threaded.asyncify.mjs',
  SCOPE + 'vendor/ort-webgpu/ort-wasm-simd-threaded.asyncify.wasm',
  SCOPE + 'icons/icon-192.png',
  SCOPE + 'icons/icon-512.png',
  SCOPE + 'icons/apple-touch-icon.png',
  /* v0.70.0：开屏字标字体（DM Serif Display Italic，OFL）随首屏离线可用 */
  SCOPE + 'fonts/DMSerifDisplay-Italic.ttf'
];
/* v0.77.0：离线真实音色样本（24 音色 × 30 锚点，MP3 共约 16.9 MB；8 种真实钢琴实录 + 16 种键盘 / 管弦 / 其他音色），装完即可断网试听 */
const SAMPLE_T = ['piano', 'epiano', 'strings', 'guzheng', 'musicbox',
  'steinway', 'kawai_grand', 'yamaha_grand', 'yamaha_hall', 'kawai', 'knight',
  'yamaha_upright', 'kawai_legacy', 'bright_grand', 'electric_grand', 'honkytonk',
  'harpsichord', 'church_organ', 'orchestral_harp', 'violin', 'cello', 'flute', 'clarinet', 'vibraphone'];
const SAMPLE_A = [21, 24, 27, 30, 33, 36, 39, 42, 45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84, 87, 90, 93, 96, 99, 102, 105, 108];
SAMPLE_T.forEach(function (t) {
  SAMPLE_A.forEach(function (a) { ASSETS.push(SCOPE + 'samples/' + t + '/' + a + '.mp3'); });
});

self.addEventListener('install', function (ev) {
  ev.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return Promise.all(ASSETS.map(function (url) {
        return fetch(new Request(url, { cache: 'reload' })).then(function (res) {
          if (res && res.ok) return cache.put(url, res);
        }).catch(function () { /* 单个资源失败不阻塞安装 */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (ev) {
  ev.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE_NAME; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (ev) {
  const req = ev.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') >= 0 ||
      url.pathname.indexOf('/s/') >= 0 ||
      url.pathname.indexOf('/pick/') >= 0) return;

  if (req.mode === 'navigate') {
    /* v0.65.0：桌面图标启动最多等网络 900ms；GitHub Pages 在手机上慢或断网时
       直接用缓存秒开，同时后台拉最新 index.html 更新缓存（下次打开即新版）。 */
    const hitP = caches.match(SCOPE + 'index.html');
    const netP = fetch(req).then(function (res) {
      if (res && res.ok) {
        const copy = res.clone();
        const copy2 = res.clone();
        caches.open(CACHE_NAME).then(function (c) {
          c.put(req, copy);
          c.put(SCOPE + 'index.html', copy2);
        });
      }
      return res;
    }).catch(function () { return null; });
    const slow = new Promise(function (r) { setTimeout(function () { r('__slow__'); }, 900); });
    ev.respondWith(Promise.race([netP, slow]).then(function (res) {
      if (res && res !== '__slow__') return res;
      return hitP.then(function (hit) {
        if (hit) return hit;
        return netP.then(function (r) { return r || caches.match(SCOPE); });
      });
    }));
    return;
  }

  ev.respondWith(
    caches.match(req).then(function (hit) {
      const net = fetch(req).then(function (res) {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || net;
    })
  );
});