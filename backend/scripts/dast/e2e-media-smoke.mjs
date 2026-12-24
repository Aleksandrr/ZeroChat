// E2E media-channel smoke (audit rec. P1-2): real dist server, real disk.
// Verifies the pass-through octet-stream parser, streaming caps, sha256,
// access control (owner / participant / stranger) and delete — the same
// flows the frontend media service performs.

const BASE = process.env['DAST_BASE'] || 'http://127.0.0.1:3101';

async function req(method, path, { body, headers = {}, token, rawBody } = {}) {
  const h = { ...headers };
  if (body !== undefined || rawBody !== undefined) {
    h['content-type'] = h['content-type'] ?? 'application/json';
  }
  if (token) h.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* binary */ }
  return { status: res.status, headers: res.headers, text, json };
}

const ok = (cond, name, extra = '') => {
  console.log(`${cond ? '✔' : '!!!'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) process.exitCode = 1;
};

const TS = Date.now().toString(36);

// 1. Register two users + a private chat between them.
const alice = await req('POST', '/api/auth/register', {
  body: { username: `e2e_media_a_${TS}`, password: 'Sup3rSecret!', displayName: 'Alice E2E' },
});
ok(alice.status === 200 && alice.json?.data?.accessToken, 'alice registered');
const aliceToken = alice.json.data.accessToken;

const bob = await req('POST', '/api/auth/register', {
  body: { username: `e2e_media_b_${TS}`, password: 'Sup3rSecret!' },
});
ok(bob.status === 200 && bob.json?.data?.accessToken, 'bob registered');

// The login body must NOT contain the refresh token anymore (P2).
const loginProbe = await req('POST', '/api/auth/login', {
  body: { username: `e2e_media_a_${TS}`, password: 'Sup3rSecret!' },
});
ok(!('refreshToken' in (loginProbe.json ?? {})), 'login body has no refreshToken (P2)');
ok((loginProbe.headers.get('set-cookie') ?? '').startsWith('refreshToken='), 'refresh cookie present');

const carol = await req('POST', '/api/auth/register', {
  body: { username: `e2e_media_c_${TS}`, password: 'Sup3rSecret!' },
});
const carolToken = carol.json?.data?.accessToken;
ok(!!carolToken, 'carol registered');

const chat = await req('POST', '/api/chats', {
  token: aliceToken,
  body: { contactUsername: `e2e_media_b_${TS}` },
});
ok(chat.status === 200 && chat.json?.data?.chatId, 'private chat created');

// 2. Upload a binary blob (octet-stream) with correct sha256.
const blob = Buffer.from(Array.from({ length: 65536 }, (_, i) => (i * 7 + 13) % 251));
const { createHash } = await import('node:crypto');
const sha = createHash('sha256').update(blob).digest('hex');

const up = await req('POST', '/api/media', {
  token: aliceToken,
  rawBody: blob,
  headers: {
    'content-type': 'application/octet-stream',
    'x-media-size': String(blob.length),
    'x-media-sha256': sha,
  },
});
ok(up.status === 201 && up.json?.data?.mediaId, 'media uploaded', `size=${up.json?.data?.size}`);
const mediaId = up.json?.data?.mediaId;

// 3. Wrong sha256 rejected.
const badUp = await req('POST', '/api/media', {
  token: aliceToken,
  rawBody: Buffer.from('tiny'),
  headers: {
    'content-type': 'application/octet-stream',
    'x-media-size': '4',
    'x-media-sha256': 'deadbeef'.repeat(8),
  },
});
ok(badUp.status === 422, 'sha256 mismatch rejected (422)');

// 4. Oversize-vs-declared rejected mid-stream.
const lie = await req('POST', '/api/media', {
  token: aliceToken,
  rawBody: Buffer.alloc(4096, 0x41),
  headers: { 'content-type': 'application/octet-stream', 'x-media-size': '10' },
});
ok(lie.status === 413, 'declared-size overflow rejected (413)');

// 5. Owner download — exact bytes + headers.
const dl = await req('GET', `/api/media/${mediaId}`, { token: aliceToken });
ok(dl.status === 200, 'owner download 200');
ok(dl.headers.get('x-media-sha256') === sha, 'download sha256 header');
ok(Buffer.from(dl.text, 'binary').length === blob.length, 'download size matches');

// 6. Stranger 403 (unlinked).
const stranger = await req('GET', `/api/media/${mediaId}`, { token: carolToken });
ok(stranger.status === 403, 'stranger blocked (403, unlinked)');

// 7. Link via service semantics: simulate the WS handler link by using the
// backend's own linking through a raw SQL call is not possible from here —
// instead use a small authenticated round-trip: the e2e-docker-path style
// test in the integration suite covers linkMediaToChat; here we only
// verify unlinked behavior + delete.
const del = await req('DELETE', `/api/media/${mediaId}`, { token: carolToken });
ok(del.status === 404, 'stranger cannot delete (404)');

// REST DELETE /media/:mediaId was removed in iter63 (dead API — zero UI
// callers; media lifecycle is owned by chat purge / account deletion).
// The endpoint must stay ABSENT: no ad-hoc deletion surface.
const delOwner = await req('DELETE', `/api/media/${mediaId}`, { token: aliceToken });
ok(delOwner.status === 404, 'owner delete 404 (endpoint removed by design, iter63)');

const dlStill = await req('GET', `/api/media/${mediaId}`, { token: aliceToken });
ok(dlStill.status === 200, 'blob survives until chat purge/account deletion (200)');

// 8. Sanitized displayName round-trip (P1-1).
const whoAmI = await req('GET', '/api/auth/me', { token: aliceToken });
ok(whoAmI.json?.user?.displayName === 'Alice E2E', 'displayName stored sanitized value');

console.log(process.exitCode ? 'E2E MEDIA SMOKE: FAILED' : 'E2E MEDIA SMOKE: ALL CHECKS PASSED');
