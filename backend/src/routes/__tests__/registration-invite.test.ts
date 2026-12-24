/**
 * INVITE-BASED REGISTRATION — dedicated integration tests.
 *
 * Default mode is INVITE (fail-closed): without REGISTRATION_INVITE_CODE
 * nobody can register. Mode and code are read per-request, so this suite
 * flips process.env between requests against a single app instance to
 * verify rotation semantics (as a container env change + restart would).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../..');
const DB_NAME = 'zerochat_invite';

process.env['NODE_ENV'] = 'test';
process.env['RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_MAX'] = '100000';
process.env['LOGIN_RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_WINDOW_MS'] = '60000';
// NOTE: REGISTRATION_MODE deliberately UNSET here — invite is the default.

let app: Awaited<ReturnType<typeof import('../../server.js').buildServer>>;

beforeAll(async () => {
  execSync(
    `node -e "const {Client}=require('${REPO_ROOT}/node_modules/pg');(async()=>{const c=new Client('postgresql://postgres@127.0.0.1:5432/postgres');await c.connect();await c.query('DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)');await c.query('CREATE DATABASE ${DB_NAME}');await c.end();})().catch(e=>{console.error(e.message);process.exit(1)})"`,
    { stdio: 'pipe' },
  );
  execSync('npx prisma migrate deploy', {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: `postgresql://postgres@127.0.0.1:5432/${DB_NAME}` },
    stdio: 'pipe',
  });
  process.env['DATABASE_URL'] = `postgresql://postgres@127.0.0.1:5432/${DB_NAME}`;

  const { buildServer } = await import('../../server.js');
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  delete process.env['REGISTRATION_MODE'];
  delete process.env['REGISTRATION_INVITE_CODE'];
});

const PASSWORD = 'Sup3rSecret!';

function register(username: string, inviteCode?: unknown) {
  const payload: Record<string, unknown> = { username, password: PASSWORD };
  if (inviteCode !== undefined) payload['inviteCode'] = inviteCode;
  return app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload,
  });
}

describe('Registration status endpoint', () => {
  it('reports invite mode by default (no REGISTRATION_MODE set)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/registration-status' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, mode: 'invite' });
  });

  it('reports open mode when REGISTRATION_MODE=open', async () => {
    process.env['REGISTRATION_MODE'] = 'open';
    try {
      const res = await app.inject({ method: 'GET', url: '/api/auth/registration-status' });
      expect(res.json()).toEqual({ success: true, mode: 'open' });
    } finally {
      delete process.env['REGISTRATION_MODE'];
    }
  });
});

describe('Invite mode — fail closed', () => {
  it('rejects registration when no invite code is configured at all', async () => {
    delete process.env['REGISTRATION_INVITE_CODE'];
    const res = await register('invite_nocode');
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'INVITE_REQUIRED' });
  });

  it('rejects registration without a code', async () => {
    process.env['REGISTRATION_INVITE_CODE'] = 'INVITE-CODE-1234';
    const res = await register('invite_nocode_field');
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'INVITE_REQUIRED' });
  });

  it('rejects registration with a WRONG code (timing-safe path)', async () => {
    process.env['REGISTRATION_INVITE_CODE'] = 'INVITE-CODE-1234';
    const res = await register('invite_wrongcode', 'INVITE-CODE-9999');
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'INVITE_REQUIRED' });
  });

  it('rejects non-string codes (DAST-style junk payload)', async () => {
    process.env['REGISTRATION_INVITE_CODE'] = 'INVITE-CODE-1234';
    const res = await register('invite_junk', { hack: 1 });
    expect(res.statusCode).toBe(403);
  });

  it('rejects BEFORE validation: probe cannot learn username validity', async () => {
    process.env['REGISTRATION_INVITE_CODE'] = 'INVITE-CODE-1234';
    // username 'system' is reserved — validation would 400. Invite gate
    // must 403 FIRST, so probes get no signal about username rules.
    const res = await register('system');
    expect(res.statusCode).toBe(403);
  });
});

describe('Invite mode — valid code', () => {
  it('registers with the correct code', async () => {
    process.env['REGISTRATION_INVITE_CODE'] = 'INVITE-CODE-1234';
    const res = await register('invite_ok', 'INVITE-CODE-1234');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.user.username).toBe('invite_ok');
  });

  it('code rotation invalidates the old code immediately (per-request read)', async () => {
    process.env['REGISTRATION_INVITE_CODE'] = 'ROTATE-AFTER-THIS';
    const old = await register('rotate_old', 'ROTATE-AFTER-THIS');
    expect(old.statusCode).toBe(200);

    process.env['REGISTRATION_INVITE_CODE'] = 'ROTATE-NEW-CODE-42';
    const withOld = await register('rotate_probe', 'ROTATE-AFTER-THIS');
    expect(withOld.statusCode).toBe(403);

    const withNew = await register('rotate_new', 'ROTATE-NEW-CODE-42');
    expect(withNew.statusCode).toBe(200);
  });
});

describe('Open mode', () => {
  it('registers without any code when REGISTRATION_MODE=open', async () => {
    process.env['REGISTRATION_MODE'] = 'open';
    try {
      const res = await register('open_reg');
      expect(res.statusCode).toBe(200);
      expect(res.json().user.username).toBe('open_reg');
    } finally {
      delete process.env['REGISTRATION_MODE'];
    }
  });

  it('an (ignored) invite field does not break open-mode registration', async () => {
    process.env['REGISTRATION_MODE'] = 'open';
    try {
      const res = await register('open_reg_with_field', 'whatever');
      expect(res.statusCode).toBe(200);
    } finally {
      delete process.env['REGISTRATION_MODE'];
    }
  });
});
