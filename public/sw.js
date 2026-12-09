/**
 * Taskly Customer App — Progressive Web App Service Worker
 *
 * Conservative Caching & Automatic Update Strategy:
 * - Core Application Files (index.html, app.js, styles.css):
 *   Network-First with Offline Cache Fallback to ensure users always receive
 *   the fresh production deployment when online, without stale-cache delay.
 * - Static Assets (icons, images, sounds, fonts):
 *   Stale-While-Revalidate with search fallback for instant loading.
 * - Strictly NEVER caches:
 *   1. Authenticated API responses (/api/*)
 *   2. Supabase auth and database requests (*.supabase.co, /auth/v1/*, /rest/v1/*)
 *   3. OAuth callbacks and URLs containing code=, access_token=, refresh_token=, error=
 *   4. Personal user data, session tokens, or sensitive state
 *   5. Release manifests and downloadable APK binaries (/releases/*, *-manifest.json)
 * - Immediate activation via self.skipWaiting() and self.clients.claim().
 * - Actively purges obsolete cache versions on activate.
 * - Provides reliable offline fallback for the application shell.
 */

const CACHE_NAME = 'taskly-pwa-v2.12.1';

const PRECACHE_STATIC_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/styles.css?v=2.12.1',
  '/app.js',
  '/app.js?v=2.12.1',
  '/manifest.webmanifest',
  '/manifest.json',
  '/favicon.png',
  '/favicon.ico',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/logo.png',
  '/vendor/supabase.js',
  '/assets/pets/add_dog_peek.png',
  '/assets/pets/cal_cat_sleep.png',
  '/assets/pets/home_cat_peek.png',
  '/assets/pets/home_dog_qc.png',
  '/assets/pets/notif_cat_created.png',
  '/assets/pets/notif_cat_deleted.png',
  '/assets/pets/notif_cat_overdue.png',
  '/assets/pets/notif_cat_quicknote.png',
  '/assets/pets/notif_cat_reached.png',
  '/assets/pets/notif_cat_upcoming.png',
  '/assets/pets/notif_cat_updated.png',
  '/assets/pets/onboard_cat_2.png',
  '/assets/pets/onboard_cat_3.png',
  '/assets/pets/onboard_dog_1.png',
  '/assets/pets/profile_cat_sit.png',
  '/assets/pets/profile_dog_avatar.png',
  '/assets/pets/signin_dog_sleep.png',
  '/assets/pets/signup_cat_wave.png',
  '/assets/sounds/taskly_bubble.wav',
  '/assets/sounds/taskly_chime.wav',
  '/assets/sounds/taskly_classic.wav',
  '/assets/sounds/taskly_glass.wav',
  '/assets/sounds/taskly_marimba.wav',
  '/assets/sounds/taskly_melody.wav',
  '/assets/sounds/taskly_meow.wav',
  '/assets/sounds/taskly_pop.wav',
  '/assets/sounds/taskly_soft_bell.wav',
  '/assets/sounds/taskly_water_drop.wav',
  '/assets/welcome/scene-1-welcome.webp',
  '/assets/welcome/scene-2-organize.webp',
  '/assets/welcome/scene-3-focus.webp',
  '/assets/welcome/scene-4-complete.webp',
  '/assets/welcome/scene-5-ready.webp'
];

// ============================================================================
// Service Worker Lifecycle: Install (Precache & Immediate skipWaiting)
// ============================================================================
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      // Pre-cache core shell assets, catching individual errors so install succeeds
      return Promise.allSettled(
        PRECACHE_STATIC_ASSETS.map((assetUrl) =>
          cache.add(assetUrl).catch((err) => {
            console.warn('[Taskly PWA SW]: Precache warning for', assetUrl, err?.message || err);
          })
        )
      );
    }).then(() => self.skipWaiting())
  );
});

// ============================================================================
// Service Worker Lifecycle: Activate (Clean Up Obsolete Caches & Claim Clients)
// ============================================================================
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            console.log('[Taskly PWA SW]: Purging obsolete cache version:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// ============================================================================
// Direct Message Listener: Support explicit SKIP_WAITING
// ============================================================================
self.addEventListener('message', (event) => {
  if (event.data && (event.data.type === 'SKIP_WAITING' || event.data === 'skipWaiting')) {
    self.skipWaiting();
  }
});

// ============================================================================
// Fetch Interception: Strict Exclusion Filtering & Fresh Code Delivery
// ============================================================================
self.addEventListener('fetch', (event) => {
  const request = event.request;

  // 1. Only process HTTP(S) GET requests; bypass everything else directly
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);

  if (!url.protocol.startsWith('http')) {
    return;
  }

  // 2. Strict Bypass: Supabase Auth, REST, Storage, Realtime & Edge Functions (NEVER CACHE)
  if (
    url.hostname.includes('supabase.co') ||
    url.pathname.includes('/auth/v1/') ||
    url.pathname.includes('/rest/v1/') ||
    url.pathname.includes('/storage/v1/') ||
    url.pathname.includes('/realtime/v1/') ||
    url.pathname.includes('/functions/v1/')
  ) {
    return;
  }

  // 3. Strict Bypass: Backend API endpoints (NEVER CACHE USER DATA / TASKS)
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // 4. Strict Bypass: OAuth callbacks, recovery/verification tokens, authorization codes, errors
  if (
    url.search.includes('code=') ||
    url.search.includes('access_token=') ||
    url.search.includes('refresh_token=') ||
    url.search.includes('token_hash=') ||
    url.search.includes('token=') ||
    url.search.includes('type=') ||
    url.search.includes('state=') ||
    url.search.includes('error=') ||
    url.search.includes('error_description=') ||
    url.pathname.startsWith('/auth/') ||
    url.pathname.includes('/auth/callback')
  ) {
    return;
  }

  // 5. Strict Bypass: Release manifests, version history, service worker, SEO pages/files, and downloadable APK binaries
  if (
    url.pathname.startsWith('/releases/') ||
    url.pathname.includes('-manifest.json') ||
    url.pathname.endsWith('/release-history.json') ||
    url.pathname === '/sw.js' ||
    url.pathname === '/robots.txt' ||
    url.pathname === '/sitemap.xml' ||
    url.pathname.startsWith('/daily-planner') ||
    url.pathname.startsWith('/routine-tracker') ||
    url.pathname.startsWith('/todo-list') ||
    url.pathname.toLowerCase().endsWith('.apk')
  ) {
    return;
  }

  // 5b. Only intercept same-origin requests (avoid caching untrusted third-party responses)
  if (self.location && url.origin !== self.location.origin) {
    return;
  }

  // 6. Core Application Files (HTML, JS, CSS): Network-First with Offline Cache Fallback
  // Ensures index.html, app.js and styles.css are always served fresh when online,
  // while maintaining instant offline fallback if the network is disconnected.
  const isCoreAsset = (
    request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html' ||
    url.pathname === '/app.js' ||
    url.pathname === '/styles.css'
  );

  if (isCoreAsset) {
    const matchCoreCache = async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      const cachedIgnoreSearch = await caches.match(request, { ignoreSearch: true });
      if (cachedIgnoreSearch) return cachedIgnoreSearch;
      if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
        const cachedIndex = await caches.match('/index.html');
        if (cachedIndex) return cachedIndex;
      }
      return null;
    };

    event.respondWith(
      fetch(request)
        .then(async (networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const copy = networkResponse.clone();
            const cacheKey = (request.mode === 'navigate' || url.pathname === '/') ? '/index.html' : request;
            const putPromise = caches.open(CACHE_NAME)
              .then((cache) => cache.put(cacheKey, copy))
              .catch(() => {});
            if (typeof event.waitUntil === 'function') event.waitUntil(putPromise);
            return networkResponse;
          }
          // Protect users against failed or partial deployments (4xx/5xx): serve known-good cached shell if available
          if (!networkResponse || networkResponse.status >= 400) {
            const cachedFallback = await matchCoreCache();
            if (cachedFallback) return cachedFallback;
          }
          return networkResponse;
        })
        .catch(async () => {
          const cachedFallback = await matchCoreCache();
          if (cachedFallback) return cachedFallback;
          return new Response('Offline — Taskly requires an internet connection.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain' }
          });
        })
    );
    return;
  }

  // 7. Static Assets (Icons, Images, Sounds): Stale-While-Revalidate with safe offline fallback
  event.respondWith(
    caches.match(request).then(async (cachedResponse) => {
      const existingMatch = cachedResponse || (await caches.match(request, { ignoreSearch: true }));

      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (
            networkResponse &&
            networkResponse.status === 200 &&
            networkResponse.type === 'basic'
          ) {
            const copy = networkResponse.clone();
            const putPromise = caches.open(CACHE_NAME)
              .then((cache) => cache.put(request, copy))
              .catch(() => {});
            if (typeof event.waitUntil === 'function') event.waitUntil(putPromise);
          }
          return networkResponse;
        })
        .catch(() => existingMatch || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } }));

      return existingMatch || fetchPromise;
    })
  );
});
