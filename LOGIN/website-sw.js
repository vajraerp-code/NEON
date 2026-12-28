// Lightweight pass-through Service Worker enabling 1-tap PWA "Install VAJRA App" on mobile
self.addEventListener('install', () => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener('fetch', () => {
  // Always let browser fetch live showroom products & images directly from network
});
