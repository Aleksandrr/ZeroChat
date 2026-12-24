/**
 * Allowed-origin resolution shared by CORS, the CSRF origin check and the
 * health endpoint.
 *
 * FRONTEND_URL may list SEVERAL origins, comma-separated:
 *
 *   FRONTEND_URL=http://localhost:8080,https://chat.example.com
 *
 * Why more than one? A single deployment is often reachable through
 * several URLs: `http://localhost:8090` from the host itself and
 * `http://192.168.1.20:8090` from the LAN. The browser sends whichever
 * Origin it was opened with; if only one is allowlisted, the others get
 * CORS blocks and 403 "CSRF origin mismatch" on every state-changing
 * request. `deploy.sh` fills this list automatically (localhost + every
 * detected LAN IP) — see its `--set-origin` / origin auto-detection.
 *
 * The health endpoint reports the parsed list as `cors.origins` so
 * scripts and operators can verify what the server currently allows
 * ("опрос сервера") without triggering a 403.
 */

/** Default when FRONTEND_URL is unset — the Vite dev server origin. */
const DEFAULT_ORIGINS = ['http://localhost:5173'];

/**
 * Parse FRONTEND_URL into a list of allowed origins.
 * Splits on commas, trims whitespace, drops empty entries. Returns the
 * dev default when nothing usable remains.
 */
export function resolveAllowedOrigins(): string[] {
  const raw = process.env['FRONTEND_URL'] ?? '';
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : DEFAULT_ORIGINS;
}

/**
 * True when `origin` is explicitly allowlisted OR is same-origin with the
 * request (Origin host:port equals the Host header — covers proxies that
 * rewrite the URL but keep the host).
 */
export function isOriginAllowed(
  origin: string,
  allowedOrigins: string[],
  requestHost: string | undefined,
): boolean {
  if (allowedOrigins.includes(origin)) return true;
  // Same-origin request: Origin without scheme must equal Host.
  const originHost = origin.replace(/^https?:\/\//, '');
  return !!requestHost && originHost === requestHost;
}
