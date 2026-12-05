// Offline shell only. Never stores a network response: the single precached file is /offline.html,
// and a 401 on navigation drops the saved snapshot (sign-in changed, so old numbers must go).
const OFFLINE_CACHE = 'wm-offline-v1';
const SNAPSHOT_CACHE = 'wm-snapshot-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(OFFLINE_CACHE).then((cache) => cache.addAll(['/offline.html'])).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== OFFLINE_CACHE && n !== SNAPSHOT_CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.mode !== 'navigate') return;
  event.respondWith(
    fetch(request).then(
      (response) => {
        if (response.status === 401) return caches.delete(SNAPSHOT_CACHE).then(() => response);
        return response;
      },
      () => caches.match('/offline.html'),
    ),
  );
});
