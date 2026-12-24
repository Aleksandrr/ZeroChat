/**
 * Centralized URL configuration (API base, WebSocket path, base path).
 *
 * Build-time env (Vite bakes these into the bundle):
 *   VITE_API_URL   — absolute URL (http://host:3001/api) or a same-origin
 *                    path ("/api"). Docker builds set "/api" so the SPA
 *                    talks to nginx which proxies to the backend.
 *   VITE_WS_URL    — same rules for the WebSocket endpoint ("/ws").
 *   VITE_BASE_PATH — sub-path deployment prefix ("/zerochat/"); see
 *                    README-DEPLOY.md.
 *
 * Dev (vite dev server, no env): absolute localhost:3001 defaults, so the
 * app works without the dev proxy too.
 *
 * Same-origin relative values are expanded at RUNTIME against
 * window.location — the page can be served from any host:port (localhost,
 * LAN IP, domain, sub-path) and API/WS follow automatically. This is what
 * makes CSRF/CORS work with the multi-origin allowlist on the backend
 * (FRONTEND_URL, see deploy.sh origin auto-detection).
 */

/** Raw env values (trimmed). Empty string means "not set". */
const API_URL_RAW = (import.meta.env.VITE_API_URL ?? '').trim();
const WS_URL_RAW = (import.meta.env.VITE_WS_URL ?? '').trim();
const BASE_PATH_RAW = (import.meta.env.VITE_BASE_PATH ?? '/').trim();

/** True for full URLs — http(s)://host, ws(s)://host, or protocol-relative //host. */
function isAbsoluteUrl(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(url) || url.startsWith('//');
}

/** Normalized base path: '/' or '/something/' (leading + trailing slash). */
const BASE_PATH: string = (() => {
  if (!BASE_PATH_RAW || BASE_PATH_RAW === '/') return '/';
  const withLeading = BASE_PATH_RAW.startsWith('/') ? BASE_PATH_RAW : `/${BASE_PATH_RAW}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
})();

/** Join a same-origin path onto the base path: ('/api') -> '/zerochat/api'. */
function joinBasePath(path: string): string {
  const suffix = path.replace(/^\/+/, '');
  return `${BASE_PATH}${suffix}`;
}

/**
 * Resolve a URL-ish env value:
 *   absolute            -> used as-is
 *   '/path' (or 'path') -> joined onto BASE_PATH (same-origin, resolved
 *                          against window.location at use time)
 *   empty               -> dev default (absolute localhost URL)
 */
function resolveUrl(raw: string, devDefault: string): string {
  if (!raw) return devDefault;
  if (isAbsoluteUrl(raw)) return raw;
  return joinBasePath(raw.startsWith('/') ? raw : `/${raw}`);
}

/** API base URL. Same-origin path ('/api') in docker builds; absolute in dev. */
export const API_BASE_URL: string = resolveUrl(
  API_URL_RAW,
  'http://localhost:3001/api',
);

/**
 * WebSocket endpoint — either an absolute ws(s):// URL (dev default) or a
 * same-origin path ('/ws'). Paths are expanded to a full URL against the
 * current page location by {@link resolveWsUrl} right before connecting.
 */
export const WS_URL: string = resolveUrl(WS_URL_RAW, 'ws://localhost:3001/ws');

/**
 * Expand a WS endpoint into a full URL. Relative paths become
 * ws://host/path or wss://host/path depending on the page protocol, so
 * HTTPS deployments automatically get secure WebSockets.
 */
export function resolveWsUrl(wsPathOrUrl: string): string {
  if (wsPathOrUrl.startsWith('/')) {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}${wsPathOrUrl}`;
  }
  return wsPathOrUrl;
}

/** Exposed for router basepath and service-worker registration. */
export { BASE_PATH };
