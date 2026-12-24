/**
 * UUID v4 with graceful degradation.
 *
 * `crypto.randomUUID()` is only available in SECURE contexts (HTTPS or
 * localhost). Deployments served over plain HTTP by IP (docker, LAN)
 * make it undefined — and every unguarded call site crashes at startup
 * ("crypto.randomUUID is not a function", DevOps report §2). This helper
 * degrades to getRandomValues-based v4 and finally to a Math.random
 * fallback, so IDs are always generated.
 */
export function uuid(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  if (typeof c?.getRandomValues === 'function') {
    const b = c.getRandomValues(new Uint8Array(16));
    b[6] = (b[6]! & 15) | 64; // version 4
    b[8] = (b[8]! & 63) | 128; // variant 10xx
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0'));
    const [
      c0, c1, c2, c3, c4, c5, c6, c7,
      c8, c9, c10, c11, c12, c13, c14, c15,
    ] = h;
    return `${c0}${c1}${c2}${c3}-${c4}${c5}-${c6}${c7}-${c8}${c9}-${c10}${c11}${c12}${c13}${c14}${c15}`;
  }
  // Last resort: no WebCrypto at all (ancient browsers, odd webviews).
  const r4 = () => Math.floor(Math.random() * 65536).toString(16).padStart(4, '0');
  const variant = (8 + Math.floor(Math.random() * 4)).toString(16);
  return `${r4()}${r4()}-${r4()}-4${r4().slice(1)}-${variant}${r4().slice(1)}-${r4()}${r4()}${r4()}`;
}
