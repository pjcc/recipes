// App-shell cache. Bump VERSION on every deploy that changes a shell file.
// Firestore keeps its own offline copy of the recipes in IndexedDB, so this
// only has to make the app itself open without a network.
const VERSION = 'v1';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'config.js', 'lib.js', 'ingredients.js', 'synonyms.js', 'units.js', 'worker/src/parse.js',
  'manifest.webmanifest', 'icons/sprite.svg', 'icons/icon.svg', 'fonts/young-serif-latin.woff2',
];
const SDK = /^https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\//; // versioned URLs never change

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  if (SDK.test(req.url)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  if (!sameOrigin) return; // Firestore, auth, the Worker and recipe images go straight to the network

  // Pages: network first so a deploy shows up at once, cache when offline
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('index.html')));
    return;
  }
  // Shell files: cache first, refreshed in the background
  e.respondWith(caches.match(req).then((hit) => {
    const net = fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => hit);
    return hit || net;
  }));
});
