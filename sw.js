const CACHE_NAME = 'comptiva-shell-v5';
const FIREBASE_SDK_BASE = 'https://www.gstatic.com/firebase/10.14.1/';
const FIREBASE_SDK_FILES = [
  'firebase-app-compat.js',
  'firebase-auth-compat.js',
  'firebase-functions-compat.js',
  'firebase-firestore-compat.js'
];
const FIREBASE_SDK_URLS = FIREBASE_SDK_FILES.map(file => FIREBASE_SDK_BASE + file);
const APP_SHELL = [
  './',
  './index.html',
  './multi-store-model.js',
  './multi-store-app.js',
  './comptiva-financial-outbox.mjs',
  './comptiva-financial-outbox-bridge.js',
  './manifest.webmanifest',
  './comptiva-icon.svg',
  './comptiva-icon-180.png',
  './comptiva-icon-192.png',
  './comptiva-icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async cache => {
        await cache.addAll(APP_SHELL);
        // Précharger les SDK Firebase sans faire échouer l'installation si le CDN
        // est temporairement inaccessible. Ils seront aussi mis en cache à leur
        // première réponse réseau réussie.
        await Promise.allSettled(FIREBASE_SDK_URLS.map(async url => {
          const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
          if (response.ok && response.type !== 'opaque') await cache.put(url, response);
        }));
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key.startsWith('comptiva-shell-') && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const isFirebaseSdk = url.origin === 'https://www.gstatic.com' &&
    url.pathname.startsWith('/firebase/10.14.1/') &&
    FIREBASE_SDK_FILES.includes(url.pathname.split('/').pop());

  if (isFirebaseSdk) {
    event.respondWith(
      caches.match(request).then(async cached => {
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok && response.type !== 'opaque') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put('./index.html', copy));
          }
          return response;
        })
        .catch(async () => (await caches.match('./index.html')) || Response.error())
    );
    return;
  }

  const isAppAsset =
    url.pathname.endsWith('/multi-store-model.js') ||
    url.pathname.endsWith('/multi-store-app.js') ||
    url.pathname.endsWith('/comptiva-financial-outbox.mjs') ||
    url.pathname.endsWith('/comptiva-financial-outbox-bridge.js') ||
    url.pathname.endsWith('/manifest.webmanifest') ||
    url.pathname.endsWith('/comptiva-icon.svg') ||
    url.pathname.endsWith('/comptiva-icon-180.png') ||
    url.pathname.endsWith('/comptiva-icon-192.png') ||
    url.pathname.endsWith('/comptiva-icon-512.png');

  if (!isAppAsset) return;
  event.respondWith(
    caches.match(request).then(async cached => {
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
      }
      return response;
    })
  );
});
