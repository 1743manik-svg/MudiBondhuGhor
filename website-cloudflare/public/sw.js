// মুদি বন্ধু ঘর service worker — app shell cache only.
// /api/, /media/ আর banner ভিডিও কখনো cache হয় না: দাম/অর্ডার সবসময় fresh।
const CACHE = 'mbg-shell-v5';
const SHELL = ['/', '/index.html', '/panel.html', '/admin', '/styles.css', '/app.js', '/manifest.webmanifest',
  '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png', '/offline.html'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // দাম, অর্ডার, ছবি/ভিডিও — সবসময় network থেকে fresh
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/') ||
      url.pathname.startsWith('/banner')) return;
  // app shell: stale-while-revalidate
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(cached => {
      const network = fetch(e.request).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      }).catch(() => cached || (e.request.mode === 'navigate'
        ? caches.match('/offline.html') : Response.error()));
      return cached || network;
    })
  );
});
