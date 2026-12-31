const CACHE = 'cubetv-v2';
const ASSETS = ['/CubeTV/', '/CubeTV/index.html', '/CubeTV/style.css?v=2', '/CubeTV/app.js?v=2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  if (e.request.url.includes('/api/') || e.request.url.includes('/hls/')) return;
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(resp => { if (resp.ok) { const c = resp.clone(); caches.open(CACHE).then(ca => ca.put(e.request, c)); } return resp; }).catch(() => caches.match('/CubeTV/index.html'))));
});
