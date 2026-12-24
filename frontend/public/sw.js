/* ZeroChat Service Worker — PWA installability + offline app shell.
 *
 * Threat model & policy (E2EE messenger — cache discipline matters):
 *   - /api/* responses are NEVER cached: they carry plaintext-enveloped
 *     private data and must always be fresh; offline = error, not stale.
 *   - Navigation (index.html): network-first with cache fallback, so
 *     users get updates on next online load but can still open the app
 *     offline (the shell boots, WS reconnects when the network returns).
 *   - Hashed build assets (/assets/**) and the vendored ffmpeg.wasm core
 *     (/ffmpeg/**): cache-first — immutable by construction; the 32MB
 *     wasm core is cached on first use instead of being precached.
 *   - PWA icons / manifest / favicon: cache-first, tiny and stable.
 *   - Everything else (opaque cross-origin, unknown paths): network only.
 *
 * Versioning: bump SW_VERSION to invalidate every cache (old caches are
 * deleted on activate). BASE_PATH is derived from the registration scope,
 * so the same worker serves root and sub-path (/zerochat/) deployments.
 */

const SW_VERSION = '1.0.0';
const SHELL_CACHE = `zerochat-shell-v${SW_VERSION}`;
const ASSET_CACHE = `zerochat-assets-v${SW_VERSION}`;
const MEDIA_CACHE = `zerochat-media-v${SW_VERSION}`;

/** Registration scope always ends with '/' (e.g. '/' or '/zerochat/'). */
const SCOPE = new URL(self.registration.scope).pathname;

/** Scope-aware absolute path for a root-relative asset. */
function scoped(path) {
  return `${SCOPE}${path.replace(/^\//, '')}`;
}

/** Files precached at install: the offline shell. Keep it small —
 *  hashed bundle assets and the wasm core are runtime-cached on demand. */
const PRECACHE_URLS = [
  scoped(''),
  scoped('index.html'),
  scoped('manifest.json'),
  scoped('favicon.svg'),
  scoped('icons/icon-192.png'),
  scoped('icons/icon-512.png'),
  scoped('icons/icon-512-maskable.png'),
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // addAll is all-or-nothing; a missing icon must not block install.
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            await cache.add(new Request(url, { cache: 'reload' }));
          } catch {
            /* non-fatal: shell still installs without this entry */
          }
        }),
      );
      // Take over as soon as the old worker is gone (next reload applies
      // the new version — no multi-tab split-brain across SW versions).
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Sweep every cache that does not belong to the current version.
      const keep = new Set([SHELL_CACHE, ASSET_CACHE, MEDIA_CACHE]);
      const names = await caches.keys();
      await Promise.all(
        names.map((name) => (keep.has(name) ? null : caches.delete(name))),
      );
      await self.clients.claim();
    })(),
  );
});

/** True for hashed build output and vendored wasm — safe to cache-first. */
function isImmutableAsset(url) {
  const p = url.pathname;
  return (
    p.startsWith(`${SCOPE}assets/`) ||
    p.startsWith(`${SCOPE}ffmpeg/`) ||
    /\.(?:js|css|wasm|png|svg|woff2?)$/.test(p)
  );
}

/** API traffic and anything non-GET must always hit the network. */
function isNeverCached(request, url) {
  if (request.method !== 'GET') return true;
  if (url.pathname.startsWith(`${SCOPE}api/`) || url.pathname === `${SCOPE}api`) return true;
  return false;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Only same-origin, http(s) GETs participate in caching policy.
  if (url.origin !== self.location.origin || isNeverCached(request, url)) return;

  // 1) Navigations: network-first (fresh app), cache fallback (offline).
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          const cache = await caches.open(SHELL_CACHE);
          cache.put(scoped('index.html'), fresh.clone());
          return fresh;
        } catch {
          const cached =
            (await caches.match(scoped('index.html'))) ||
            (await caches.match(scoped(''))) ||
            new Response('<h1>ZeroChat офлайн</h1><p>Проверьте соединение и перезагрузите страницу.</p>', {
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            });
          return cached;
        }
      })(),
    );
    return;
  }

  // 2) Immutable assets (hashed bundles, wasm core, icons): cache-first.
  if (isImmutableAsset(url)) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request, { ignoreVary: true });
        if (cached) return cached;
        try {
          const fresh = await fetch(request);
          if (fresh.ok) {
            const cache = await caches.open(ASSET_CACHE);
            cache.put(request, fresh.clone());
          }
          return fresh;
        } catch {
          return new Response('', { status: 504, statusText: 'Offline' });
        }
      })(),
    );
  }

  // Everything else: default browser behaviour (network).
});
