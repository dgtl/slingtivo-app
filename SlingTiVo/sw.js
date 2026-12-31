const CACHE = 'slingtivo-v10';
const ASSETS = ['/SlingTiVo/', '/SlingTiVo/index.html', '/SlingTiVo/style.css?v=10', '/SlingTiVo/app.js?v=10'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  if (e.request.url.includes('/api/') || e.request.url.includes('/hls/')) return;
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(resp => { if (resp.ok) { const c = resp.clone(); caches.open(CACHE).then(ca => ca.put(e.request, c)); } return resp; }).catch(() => caches.match('/SlingTiVo/index.html'))));
});
