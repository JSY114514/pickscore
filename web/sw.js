/* 拾谱 PICKSCORE · v0.64.0 手机 PWA Service Worker
   静态资源：先用缓存秒开，同时后台拉新；断网也能看谱 / 试听 / 跟弹。
   后端接口与分享页一律不拦截（有后端时仍走实时接口）。 */
const CACHE_NAME = 'pickscore-pwa-v0.64.0';
const SCOPE = new URL('./', self.location.href).href;
const ASSETS = [
  SCOPE,
  SCOPE + 'index.html',
  SCOPE + 'style.css?v=0.64.0',
  SCOPE + 'hw.js?v=0.64.0',
  SCOPE + 'detect-worker.js',
  SCOPE + 'app.js?v=0.64.0',
  SCOPE + 'manifest.webmanifest',
  SCOPE + 'vendor/abcjs-basic-min.js?v=0.64.0',
  SCOPE + 'vendor/verovio-toolkit-wasm.js?v=0.64.0',
  SCOPE + 'vendor/qrcode.min.js?v=0.64.0',
  SCOPE + 'icons/icon-192.png',
  SCOPE + 'icons/icon-512.png',
  SCOPE + 'icons/apple-touch-icon.png'
];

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
    ev.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () {
        return caches.match(SCOPE + 'index.html').then(function (hit) {
          return hit || caches.match(SCOPE);
        });
      })
    );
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