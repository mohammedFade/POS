const CACHE_NAME = 'fadi-pos-v12';
const CORE_ASSETS = [
  './', './index.html', './manifest.json', './css/style.css', './css/enhancements.css', './css/print.css', './assets/fonts/cairo-arabic.ttf',
  './js/app.js', './js/modules/db.js', './js/modules/state.js', './js/modules/currency.js',
  './js/modules/products.js', './js/modules/pos.js', './js/modules/reports.js',
  './js/modules/expenses.js', './js/modules/users.js', './js/modules/settings.js',
  './js/modules/audit.js', './js/modules/backup.js', './js/modules/ui.js',
  './libs/chart.min.js', './assets/icons/icon.svg', './assets/icons/icon-192.svg', './assets/icons/icon-512.svg'
];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(caches.match(event.request, { ignoreSearch: true }).then(cached => cached || fetch(event.request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
    }
    return response;
  }).catch(() => caches.match('./index.html'))));
});
