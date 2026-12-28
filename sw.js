/* Caches the app's own files so it opens offline. Never caches mail or sign-in traffic. */
const CACHE = 'appointments-v2';
const FILES = ['./', 'index.html', 'styles.css', 'config.js', 'parser.js', 'store.js', 'auth.js', 'sync.js', 'app.js', 'manifest.json', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return; // Microsoft traffic goes straight to the network
  if (url.search.includes('code=')) return;
  // Network first so updates arrive; cache as offline fallback.
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
