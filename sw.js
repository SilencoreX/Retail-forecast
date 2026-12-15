/* Stockcast – offline support. Network first, so a new upload shows at once; the saved copy is used only offline. */
const CACHE = 'stockcast-v2';
const FILES = ['./', 'style.css', 'forecast.js', 'sample.js', 'charts.js', 'three.min.js', 'scene.js', 'ui.js', 'report.js', 'xlsx.js', 'sitepdf.js', 'app.js', 'geist.woff2', 'manifest.webmanifest', 'favicon.svg', 'icon-192.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(fetch(req).then(function (res) {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
    return res;
  }).catch(function () {
    return caches.match(req, { ignoreSearch: true }).then(function (hit) { return hit || Response.error(); });
  }));
});
