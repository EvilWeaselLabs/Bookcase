'use strict';

// Offline cache for the app files; books live in IndexedDB, not here.
// Change this with every release so the whole app is downloaded fresh and swapped in at once.
const CACHE = 'bookcase-2.12';
const FILES = [
  './', 'index.html', 'manifest.webmanifest',
  'css/app.css', 'css/themes.css',
  'js/util.js', 'js/zip.js', 'js/epub.js', 'js/comic.js', 'js/db.js', 'js/server.js', 'js/files.js', 'js/scan.js', 'js/themes.js', 'js/library.js', 'js/reader.js', 'js/app.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Serves the cached release; files not in the cache come from the network.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(req.mode === 'navigate' ? 'index.html' : req, { ignoreSearch: true });
    if (cached) return cached;
    try { return await fetch(req); } catch (err) { return new Response('Offline', { status: 503 }); }
  }));
});
