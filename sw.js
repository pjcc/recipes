// App-shell cache. Bump VERSION on every deploy that changes a shell file.
// Firestore keeps its own offline copy of the recipes in IndexedDB, so this
// only has to make the app itself open without a network.
const VERSION = 'v6';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'config.js', 'lib.js', 'ingredients.js', 'synonyms.js', 'units.js', 'worker/src/parse.js', 'worker/src/photo.js',
  'manifest.webmanifest', 'icons/sprite.svg', 'icons/icon.svg', 'icons/chevron.svg', 'fonts/young-serif-latin.woff2',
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

  // Own files: network first, so a fix reaches everyone on the next load and
  // files never mix versions; the cache is only the offline fallback
  e.respondWith(fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
