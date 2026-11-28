const CACHE = 'mi-agenda-v27';
const PRECACHE = ['./index.html','./literatura.js','./manifest.json'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(PRECACHE.map(async path => {
      try {
        const request = new Request(path, {cache:'reload'});
        const response = await fetch(request);
        if (response && response.ok) await cache.put(path, response);
      } catch (error) {
        // Keep installation resilient when the network is temporarily unavailable.
      }
    }));
  })());
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith('mi-agenda-') && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isPage = request.mode === 'navigate' ||
    url.pathname.endsWith('/index.html') || url.pathname.endsWith('/');
  const cacheKey = isPage ? './index.html' : request;

  // Network-first: always try the published version; use the saved copy only offline.
  event.respondWith((async () => {
    try {
      const freshRequest = new Request(request, {cache:'no-store'});
      const response = await fetch(freshRequest);
      if (response && response.ok) {
        const copy = response.clone();
        const cache = await caches.open(CACHE);
        await cache.put(cacheKey, copy);
      }
      return response;
    } catch (error) {
      const cached = await caches.match(cacheKey);
      if (cached) return cached;
      throw error;
    }
  })());
});
