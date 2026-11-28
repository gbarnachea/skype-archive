/* Offline support: cache the app shell. Message data lives in IndexedDB, never in this cache. */
const VERSION = 'skype-archive-v2';
const FILES = ['index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'favicon.png'];
const DEV = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const BASE = new URL(self.registration.scope).pathname;   // e.g. "/skype-archive/"

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const file = req.mode === 'navigate' ? 'index.html' : url.pathname.slice(BASE.length);
  if (!FILES.includes(file)) return;   // not part of the app shell: let the network handle it
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(file);
    const net = fetch(req).then((res) => {
      if (res.ok) cache.put(file, res.clone());
      return res;
    });
    // Normally cache first (instant, works offline) and refresh in the background.
    // On a local dev server, prefer the network so edits show up immediately.
    if (DEV) return net.catch(() => hit);
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net;
  }));
});
