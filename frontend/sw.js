// Service worker: guarda o app no aparelho para abrir sem internet.
const CACHE = 'comparador-v1';
const ARQUIVOS = [
  './', 'index.html', 'css/app.css', 'js/app.js', 'js/api.js', 'js/db.js', 'js/fala.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') return; // sempre na rede
  // Rede primeiro (para pegar atualizações); se falhar, usa o que está guardado.
  ev.respondWith(
    fetch(ev.request).then((resp) => {
      if (resp.ok) {
        const copia = resp.clone();
        caches.open(CACHE).then((c) => c.put(ev.request, copia));
      }
      return resp;
    }).catch(() => caches.match(ev.request, { ignoreSearch: true })
      .then((r) => r || caches.match('index.html'))),
  );
});
