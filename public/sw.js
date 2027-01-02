// ============================================================================
// SERVICE WORKER SEDERHANA — PACKBUKTI PWA
// Menyimpan cache aset statis agar aplikasi dapat dipasang ("Tambahkan ke Layar Utama")
// dan bekerja dalam mode fullscreen/standalone dengan kunci orientasi otomatis.
// Request ke Google Apps Script (script.google.com) selalu diteruskan langsung ke jaringan.
// ============================================================================

const CACHE_NAME = 'packbukti-pwa-v4';
const APP_SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/wasm/zxing_reader.wasm',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(APP_SHELL_ASSETS).catch(() => {
        // Abaikan jika ada aset opsional yang belum tersedia saat dev
      });
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return Promise.resolve();
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // 1. Jangan pernah meng-cache request non-GET, endpoint /api/*, atau panggilan ke Google Apps Script / Google Drive
  if (
    req.method !== 'GET' ||
    url.pathname.startsWith('/api/') ||
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('script.googleusercontent.com') ||
    url.hostname.includes('googleapis.com')
  ) {
    return;
  }

  // 2. Strategi Network-First dengan fallback ke Cache agar update kode selalu langsung aktif
  //    namun aplikasi tetap bisa dibuka saat sinyal lemah / offline
  event.respondWith(
    fetch(req)
      .then((networkRes) => {
        if (
          networkRes &&
          networkRes.status === 200 &&
          (networkRes.type === 'basic' || networkRes.type === 'cors')
        ) {
          const resClone = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(req, resClone).catch(() => {});
          });
        }
        return networkRes;
      })
      .catch(() => {
        return caches.match(req).then((cachedRes) => {
          if (cachedRes) return cachedRes;
          if (req.mode === 'navigate') {
            return caches.match('/index.html');
          }
          return new Response('', { status: 504, statusText: 'Offline' });
        });
      })
  );
});
