// Minimal network-first PWA service worker for Grantbound Studio.
// Never caches /api/* or /mcp responses so live Grantbound policies & tokens stay authoritative.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/') || url.pathname === '/mcp') {
    return;
  }
  event.respondWith(fetch(event.request));
});
