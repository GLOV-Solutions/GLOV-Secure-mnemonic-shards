// Vite replaces these values with the version and hashes of this build.
const VERSION = '__GLOV_VERSION__';
const FILES = /* GLOV_FILES */ {};
const scope = self.registration.scope;
const prefix = 'glov-mnemonic:' + scope + ':';
const cacheName = prefix + VERSION + ':' + '__GLOV_HASH__';
const assets = new Map(Object.entries(FILES).map(([path, hash]) => [new URL(path, scope).href, hash]));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    // addAll is atomic. A partial deploy must not replace a working offline copy.
    const requests = Array.from(assets, ([url, integrity]) => new Request(url, { cache: 'reload', integrity }));
    await cache.addAll(requests);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'check-cache' || !event.ports[0]) return;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const cached = new Set((await cache.keys()).map(request => request.url));
    event.ports[0].postMessage(event.data.version === VERSION && [...assets.keys()].every(url => cached.has(url)));
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    event.respondWith(new Response('Forbidden', { status: 403 }));
    return;
  }
  if (request.method !== 'GET') return;
  url.search = '';
  if (url.href === scope) url.pathname += 'index.html';
  if (!assets.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(url.href) || fetch(request);
  })());
});
