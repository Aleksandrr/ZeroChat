// DAST follow-up: WS happy path (with published prekeys), group-info IDOR,
// WS frame abuse, publish rate limit.
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../package.json', import.meta.url));
const WebSocket = require('ws');
import { randomBytes } from 'node:crypto';

const BASE = 'http://127.0.0.1:3101';
const TS = Date.now().toString(36);
const results = [];

function report(category, name, status, details = '') {
  results.push({ category, name, status, details: String(details).slice(0, 300) });
  console.log(`${{ PASS: '✔', VULN: '!!!', INFO: '·', FAIL: '??:' }[status] ?? '?'} [${status}] ${category} :: ${name} ${details ? '— ' + String(details).slice(0, 200) : ''}`);
}

async function req(method, path, { body, token, headers = {} } = {}) {
  // Only declare JSON when a body is actually sent: Fastify rejects
  // "content-type: application/json" + empty body with 400 before the
  // route handler runs (FST_ERR_CTP_EMPTY_JSON_BODY), which would mask
  // the real authorization outcome of body-less DELETEs.
  const h = { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { }
  return { status: res.status, text, json };
}

const b64 = (n) => randomBytes(n).toString('base64');
// X25519 public keys carry the libsignal 0x05 prefix (33 bytes) — the
// server validates the wire format strictly (iter67 isPublicKey fix).
const b64x25519 = () => { const k = randomBytes(33); k[0] = 0x05; return k.toString('base64'); };

async function main() {
  // --- fresh users with keys published ---
  const U1 = `dw${TS}a`, U2 = `dw${TS}b`, U3 = `dw${TS}c`; // a: WS user, b: partner, c: outsider
  // '1' guarantees a digit: base-36 TS is all-letters ~7% of runs.
  const PW = `Dast!W1${TS}`;
  let r = await req('POST', '/api/auth/register', { body: { username: U1, password: PW } });
  const A = { token: r.json.data.accessToken, id: r.json.user.id, deviceId: r.json.data.deviceId };
  r = await req('POST', '/api/auth/register', { body: { username: U2, password: PW } });
  const B = { token: r.json.data.accessToken, id: r.json.user.id, deviceId: r.json.data.deviceId };
  r = await req('POST', '/api/auth/register', { body: { username: U3, password: PW } });
  const C = { token: r.json.data.accessToken, id: r.json.user.id, deviceId: r.json.data.deviceId };

  const bundle = {
    deviceId: 1, registrationId: 1234,
    identityKeyPub: b64x25519(),
    signedPreKey: { id: 1, pub: b64x25519(), sig: b64(64) },
    pqLastResortPreKey: { id: 1, pub: b64(1184), sig: b64(64) },
    ecOneTimePreKeys: [{ id: 2, pub: b64x25519() }],
    pqOneTimePreKeys: [{ id: 3, pub: b64(1184), sig: b64(64) }],
  };
  r = await req('POST', '/api/keys/pqxdh/publish', { body: bundle, token: A.token });
  report('KEYS', 'publish prekey bundle', r.status === 200 ? 'PASS' : 'FAIL', `status=${r.status} ${r.text.slice(0, 120)}`);

  // publish for B via its own token
  r = await req('POST', '/api/keys/pqxdh/publish', { body: { ...bundle, deviceId: 1 }, token: B.token });
  report('KEYS', 'partner publishes keys', r.status === 200 ? 'PASS' : 'FAIL', `status=${r.status}`);

  // ---- WS happy path ----
  const wsMsgs = [];
  const ws = new WebSocket(`ws://127.0.0.1:3101/ws?token=${encodeURIComponent(A.token)}`);
  await new Promise((res) => { ws.on('open', () => res()); ws.on('error', () => res()); setTimeout(res, 5000); });
  ws.on('message', (d) => wsMsgs.push(d.toString().slice(0, 200)));
  await new Promise((res) => setTimeout(res, 700));
  const hs = wsMsgs.find((m) => m.includes('handshake_ack'));
  report('WS', 'handshake_ack after key publish', hs ? 'PASS' : 'FAIL', (hs || JSON.stringify(wsMsgs)).slice(0, 150));

  // ping -> pong
  ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
  await new Promise((res) => setTimeout(res, 400));
  report('WS', 'ping/pong', wsMsgs.some((m) => m.includes('pong')) ? 'PASS' : 'INFO', wsMsgs.find((m) => m.includes('pong')) || 'no pong');

  // invalid JSON frame
  const before = wsMsgs.length;
  try { ws.send('not-json{{{'); } catch { }
  await new Promise((res) => setTimeout(res, 500));
  report('WS', 'invalid JSON frame → error, no crash', wsMsgs.length > before ? 'PASS' : 'INFO', 'server continues');

  // proto-pollution attempt via WS JSON
  try { ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now(), __proto__: { role: 'ADMIN' } })); } catch { }
  await new Promise((res) => setTimeout(res, 400));

  // 3MB frame (within 150MB maxPayload)
  const bigField = 'A'.repeat(3 * 1024 * 1024);
  try { ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now(), pad: bigField })); } catch { }
  await new Promise((res) => setTimeout(res, 1200));
  r = await req('GET', '/api/health');
  report('WS', '3MB frame + __proto__ — server alive', r.status === 200 ? 'PASS' : 'VULN', `health=${r.status}, frames recv=${wsMsgs.length}`);

  // ---- group chat for proper IDOR ----
  r = await req('POST', '/api/chats/group', { body: { name: `dast group ${TS}`, participants: [U2] }, token: A.token });
  const gid = r.json?.data?.chatId;
  report('SETUP', 'group chat created', gid ? 'PASS' : 'FAIL', gid || r.text.slice(0, 100));

  if (gid) {
    r = await req('GET', `/api/chats/${gid}/group-info`, { token: C.token });
    report('IDOR', 'outsider reads group-info', (r.status === 403 || r.status === 404) ? 'PASS' : 'VULN', `status=${r.status} ${r.text.slice(0, 80)}`);
    r = await req('GET', `/api/chats/${gid}`, { token: C.token });
    report('IDOR', 'outsider reads group chat', (r.status === 403 || r.status === 404) ? 'PASS' : 'VULN', `status=${r.status}`);
    r = await req('POST', `/api/chats/${gid}/invite-link`, { body: {}, token: C.token });
    report('IDOR', 'outsider creates invite-link', (r.status === 403 || r.status === 404) ? 'PASS' : 'VULN', `status=${r.status}`);
    r = await req('POST', `/api/chats/${gid}/participants`, { body: { username: U3 }, token: C.token });
    report('IDOR', 'outsider self-adds participant', (r.status === 403 || r.status === 404 || r.status === 400) ? 'PASS' : 'VULN', `status=${r.status} ${r.text.slice(0, 60)}`);
    r = await req('DELETE', `/api/chats/${gid}/participants/${C.id}`, { token: C.token });
    report('IDOR', 'outsider removes participant', (r.status === 403 || r.status === 404) ? 'PASS' : 'VULN', `status=${r.status}`);
    // member (non-admin) cannot add
    r = await req('POST', `/api/chats/${gid}/participants`, { body: { username: U3 }, token: B.token });
    report('IDOR', 'member (non-admin) adds participant', (r.status === 403 || r.status === 404) ? 'PASS' : 'INFO', `status=${r.status} ${r.text.slice(0, 60)}`);
  }

  // ---- prekey bundle fetch: atomic consumption ----
  r = await req('GET', `/api/keys/pqxdh/bundle/${A.id}/1`, { token: B.token });
  const first = r.json?.data;
  r = await req('GET', `/api/keys/pqxdh/bundle/${A.id}/1`, { token: B.token });
  const second = r.json?.data;
  const sameOtpk = first?.oneTimeEcPreKey?.pub && first.oneTimeEcPreKey.pub === second?.oneTimeEcPreKey?.pub;
  report('KEYS', 'one-time prekey single-use (atomic)', !sameOtpk ? 'PASS' : 'VULN', first?.oneTimeEcPreKey ? `1st id=${first.oneTimeEcPreKey.id}, 2nd ${second?.oneTimeEcPreKey ? 'id=' + second.oneTimeEcPreKey.id : 'absent (fallback last-resort)'}` : 'no otpk');

  // ---- publish rate limit (10/min) ----
  let rl429 = 0;
  for (let i = 0; i < 14; i++) {
    r = await req('POST', '/api/keys/pqxdh/publish', { body: { ...bundle, deviceId: 1 }, token: A.token });
    if (r.status === 429) rl429++;
  }
  report('RATELIMIT', 'keys publish (10/min)', rl429 > 0 ? 'PASS' : 'VULN', `429 count=${rl429}/14`);

  try { ws.close(); } catch { }

  const counts = results.reduce((acc, x) => { acc[x.status] = (acc[x.status] || 0) + 1; return acc; }, {});
  console.log('\n=== DAST FOLLOW-UP SUMMARY ===');
  console.log(JSON.stringify(counts));
  const vulns = results.filter((x) => x.status === 'VULN');
  if (vulns.length) { console.log('--- VULNS ---'); vulns.forEach((v) => console.log(`${v.category}: ${v.name} — ${v.details.slice(0, 150)}`)); }
  const fs = await import('node:fs');
  fs.writeFileSync(new URL('./dast-results-followup.json', import.meta.url), JSON.stringify(results, null, 2));
}

main().catch((e) => { console.error('crashed:', e); process.exit(1); });
