// DAST phase 3: rate limiting with production defaults
// (login 10/h, register 5/h, global 100/min per IP)
import { writeFileSync } from 'node:fs';
const BASE = 'http://127.0.0.1:3101';
const TS = Date.now().toString(36);
const results = [];
function report(category, name, status, details = '') {
  results.push({ category, name, status, details: String(details).slice(0, 300) });
  console.log(`${{ PASS: '✔', VULN: '!!!', INFO: '·' }[status] ?? '?'} [${status}] ${category} :: ${name} — ${details}`);
}
async function post(path, body) {
  const res = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const t = await res.text();
  return { status: res.status, text: t.slice(0, 90) };
}

async function main() {
  // login brute force: 12 attempts wrong password
  let c429 = 0, first429 = -1;
  for (let i = 0; i < 12; i++) {
    const r = await post('/api/auth/login', { username: 'nosuch' + TS, password: 'wrong-pass-xx' });
    if (r.status === 429 && first429 < 0) first429 = i + 1;
    if (r.status === 429) c429++;
  }
  report('RATELIMIT', 'login brute force (max 10/h)', c429 > 0 ? 'PASS' : 'VULN', `429=${c429}/12, first at attempt ${first429}`);

  // register flood: 8 attempts
  let r429 = 0, rFirst = -1;
  for (let i = 0; i < 8; i++) {
    const r = await post('/api/auth/register', { username: `flood${TS}x${i}`, password: 'Flood!Pass123' });
    if (r.status === 429 && rFirst < 0) rFirst = i + 1;
    if (r.status === 429) r429++;
  }
  report('RATELIMIT', 'register flood (max 5/h)', r429 > 0 ? 'PASS' : 'VULN', `429=${r429}/8, first at attempt ${rFirst}`);

  // global: 105 GET /api/health
  let g429 = 0, gFirst = -1;
  for (let i = 0; i < 105; i++) {
    const res = await fetch(BASE + '/api/health');
    if (res.status === 429 && gFirst < 0) gFirst = i + 1;
    if (res.status === 429) g429++;
  }
  report('RATELIMIT', 'global request flood (100/min per IP)', g429 > 0 ? 'PASS' : 'VULN', `429=${g429}/105, first at request ${gFirst}`);

  const counts = results.reduce((a, x) => { a[x.status] = (a[x.status] || 0) + 1; return a; }, {});
  console.log('\n=== DAST RATE-LIMIT SUMMARY ===', JSON.stringify(counts));
  writeFileSync(new URL('./dast-results-ratelimit.json', import.meta.url), JSON.stringify(results, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
