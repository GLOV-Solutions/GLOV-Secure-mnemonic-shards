// Vite replaces these values with the version and hashes of this build.
const VERSION = '1.1.3';
const FILES = {"assets/glov-secure-logo.svg":"sha256-y4vrpOUOLJYNL5yAv5LuMyx1T5RxKqEjkpXNfcTc+fo=","assets/glovfond-secure.png":"sha256-dqO6Ct/2Z/gezmG+zAaNwRAEltguN2WdtivYiNLZw00=","assets/index-BtVviqZU.css":"sha256-6ynz3LQw0SmcWchr5T6URETtiE35vUFkTYbGzeQ3N7g=","assets/index-DoJcrkBy.js":"sha256-fA7fn0Po+PneluWdXqgCWvefVyobMGHDzSurNgiba2o=","favicon.ico":"sha256-V0co1ohEueGJVGH6uY6321JjHGJ4uVXocBgAVAySo9U=","index.html":"sha256-56W1AqfsGUHaPO3WlvvoX2xYUAYoxekVN4fR3F4v2KE="};
const scope = self.registration.scope;
const prefix = 'glov-mnemonic:' + scope + ':';
const cacheName = prefix + VERSION + ':' + 'd71341543d07849a4e1ead161a14d53bcf8e06ac5c0040baf89f71c39e956a4b';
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
