// মুদি বন্ধু ঘর service worker — PWA install + auto-update (v10).
// নতুন সংস্করণ এলে পুরনোটা নিজে থেকে সরে না: পেজ "আপডেট করুন" বাটন দেখায়,
// চাপ দিলে SKIP_WAITING বার্তা আসে, তখন নতুনটা চালু হয়ে পেজ reload হয়।
// /api/, /media/ আর banner ভিডিও কখনো cache হয় না: দাম/অর্ডার সবসময় fresh।
const CACHE = 'mbg-shell-v59';
const SHELL = ['/', '/index.html', '/panel.html', '/styles.css', '/app.js', '/manifest.webmanifest',
  '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png', '/offline.html'];

self.addEventListener('install', e => {
  // skipWaiting এখানে নয় — আপডেটের সিদ্ধান্ত পেজ নেয় (বাটন / auto-update)।
  // প্রথম ইনস্টলে আগের controller নেই বলে এমনিতেই সঙ্গে সঙ্গে চালু হয়।
  e.waitUntil(caches.open(CACHE).then(c =>
    Promise.all(SHELL.map(u => c.add(u).catch(() => {})))));
});
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function putInCache(req, res) {
  if (res && res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
  }
  return res;
}
// HTML/JS/CSS: আগে network (সবসময় সর্বশেষ), না পেলে cache
function networkFirst(e) {
  return fetch(e.request)
    .then(res => putInCache(e.request, res))
    .catch(() => caches.match(e.request, { ignoreSearch: true })
      .then(cached => cached || (e.request.mode === 'navigate'
        ? caches.match('/offline.html') : Response.error())));
}
// আইকন/ছবি: আগে cache (দ্রুত), না থাকলে network থেকে এনে cache
function cacheFirst(e) {
  return caches.match(e.request, { ignoreSearch: true }).then(cached =>
    cached || fetch(e.request).then(res => putInCache(e.request, res)));
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // দাম, অর্ডার, ছবি/ভিডিও — সবসময় network থেকে fresh, কখনো cache নয়
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/') ||
      url.pathname.startsWith('/banner') || url.pathname.endsWith('.apk')) return;
  if (/\.(png|jpe?g|gif|svg|webp|ico)$/i.test(url.pathname)) {
    e.respondWith(networkFirst(e)); // ছবি সবসময় fresh — পুরনো ভাঙা cache যেন না থাকে
  } else {
    // পেজ (HTML), app.js, styles.css, manifest — network-first
    e.respondWith(networkFirst(e));
  }
});
