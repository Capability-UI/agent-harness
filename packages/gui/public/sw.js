// Minimal network-first PWA service worker for Grantbound Studio.
// Never caches /api/* or /mcp responses so live Grantbound policies & tokens stay authoritative.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || req.mode === 'navigate') {
    return;
  }
  const url = new URL(req.url);
  if (url.pathname.startsWith('/api/') || url.pathname === '/mcp') {
    return;
  }
});
