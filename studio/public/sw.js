/**
 * Service Worker - keeps the app shell available offline
 *
 * Projects and media live in IndexedDB, so API requests always go to the
 * network. Only the app itself is cached:
 * - Static assets, workers and WASM: cache-first
 * - Navigation: network-first, falling back to the cached index.html
 */

const CACHE_VERSION = 'v22';
const STATIC_CACHE = `static-${CACHE_VERSION}`;

const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/favicon.png',
  '/rubberband.wasm',
  '/rubberband.umd.min.js',
  '/rubberband-worker.js'
];

const isStaticAsset = url => /\.(js|css|woff2|wasm|png|ico|svg)$/.test(url.pathname);

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then(async cache => {
        await cache.addAll(PRECACHE_ASSETS);

        // On the first visit JS/CSS may load before this worker takes control.
        // Vite's production manifest includes those files and their dependencies.
        const response = await fetch('/.vite/manifest.json', { cache: 'no-cache' });
        if (response.ok && response.headers.get('Content-Type')?.includes('application/json')) {
          const manifest = await response.json();
          const assets = Object.values(manifest).flatMap(entry => [
            entry.file,
            ...(entry.css || []),
            ...(entry.assets || [])
          ]);
          await cache.addAll([...new Set(assets)].map(asset => `/${asset}`));
        }
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(key => key !== STATIC_CACHE)
            .map(key => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
  } else if (isStaticAsset(url)) {
    event.respondWith(cacheFirst(request));
  }
});

/** Cache-first, keyed without the query string. */
async function cacheFirst(request) {
  const url = new URL(request.url);
  const cacheKey = url.origin + url.pathname;
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok && response.status === 200) {
      await cache.put(cacheKey, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    return new Response('Offline', { status: 503 });
  }
}

/** Network-first; offline, any route gets the cached index.html (SPA). */
async function handleNavigation(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(STATIC_CACHE);
      await Promise.all([
        cache.put('/', response.clone()),
        cache.put('/index.html', response.clone())
      ]).catch(() => {});
    }
    return response;
  } catch {
    const cached = (await caches.match('/index.html')) || (await caches.match('/'));
    if (cached) return cached;

    // A minimal page instead of the browser's "No Internet" page.
    return new Response(
      `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Loading...</title>
  <style>
    body{margin:0;background:#1a1b1f;display:flex;align-items:center;justify-content:center;height:100vh;flex-direction:column}
    .loader{width:60px;height:60px;border:3px solid transparent;border-top-color:#8b80ff;border-radius:50%;animation:spin 1s linear infinite}
    @keyframes spin{to{transform:rotate(360deg)}}
    .msg{color:#b0b6bf;margin-top:20px;text-align:center;font-family:system-ui}
  </style>
</head>
<body>
  <div class="loader"></div>
  <p class="msg">Waiting for connection...</p>
  <script>window.addEventListener('online',()=>location.reload())</script>
</body>
</html>`,
      { status: 200, headers: { 'Content-Type': 'text/html' } }
    );
  }
}
