// Offline support: serve the app shell from cache, refresh it in the background.
const CACHE = 'tippage-v12';
const SHELL = ['./', 'index.html', 'js/app.js', 'js/calc.js', 'js/store.js', 'js/scan.js', 'js/receipt-parse.js', 'js/paystub-parse.js', 'js/import.js', 'js/payroll.js', 'js/backup.js', 'js/lock.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-64.png', 'icons/logo.jpg', 'fonts/instrument-sans.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => cached);
    return cached || fresh;
  }));
});
