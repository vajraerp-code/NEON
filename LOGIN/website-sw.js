// Lightweight pass-through Service Worker (v2) — never caches HTML/products so updates appear immediately
self.addEventListener('install', () => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', () => {
  // Always let browser fetch live showroom page, products & images directly from network
});
