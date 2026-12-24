/**
 * Shared harness for the split API integration suites: per-file fresh
 * database + app bootstrap and user fixtures.
 * Extracted from api.integration.test.ts (RULES.md §1.11).
 */
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

export const REPO_ROOT = resolve(__dirname, '../../..');

/** Raise rate limits BEFORE importing the app (options are read at import). */
export function setTestEnv(): void {
  process.env['NODE_ENV'] = 'test';
  process.env['RATE_LIMIT_MAX'] = '100000';
  process.env['AUTH_RATE_LIMIT_MAX'] = '100000';
  process.env['LOGIN_RATE_LIMIT_MAX'] = '100000';
  process.env['AUTH_RATE_LIMIT_WINDOW_MS'] = '60000';
  // Identity-PoP suites publish many bundles per file; the default
  // 10/min keys limiter would 429 the later tests.
  process.env['KEYS_PUBLISH_RATE_LIMIT_MAX'] = '1000';
  // Open registration for the general auth flows — invite semantics
  // (403 gate, timing-safe compare, rotation) live in
  // registration-invite.test.ts.
  process.env['REGISTRATION_MODE'] = 'open';
}

export type TestApp = Awaited<ReturnType<typeof import('../../server.js').buildServer>>;

/** Fresh database + migrations + built app. */
export async function buildTestApp(dbName: string): Promise<TestApp> {
  execSync(
    `node -e "const {Client}=require('${REPO_ROOT}/node_modules/pg');(async()=>{const c=new Client('postgresql://postgres@127.0.0.1:5432/postgres');await c.connect();await c.query('DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)');await c.query('CREATE DATABASE ${dbName}');await c.end();})().catch(e=>{console.error(e.message);process.exit(1)})"`,
    { stdio: 'pipe' },
  );
  execSync('npx prisma migrate deploy', {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: `postgresql://postgres@127.0.0.1:5432/${dbName}` },
    stdio: 'pipe',
  });
  process.env['DATABASE_URL'] = `postgresql://postgres@127.0.0.1:5432/${dbName}`;
  const { buildServer } = await import('../../server.js');
  const app = await buildServer();
  await app.ready();
  return app;
}

/** Fresh 33-byte X25519-shaped public key (server checks length only). */
export function fakePubKey(): string {
  const bytes = new Uint8Array(33);
  bytes[0] = 0x05; // libsignal DJB prefix
  crypto.getRandomValues(bytes.subarray(1));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export interface TestUser {
  token: string;
  userId: string;
  deviceId: string;
}

/** Register a user; the register response already carries the first
 *  device's tokens (deviceId=1 — required for /keys device binding). */
export async function registerUser(app: TestApp, username: string): Promise<TestUser> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, password: 'Sup3rSecret!' },
  });
  const body = res.json();
  return {
    token: body.data.accessToken as string,
    userId: body.user.id as string,
    deviceId: body.data.deviceId as string,
  };
}

/** Register + login (fresh device) a user against the given app instance. */
export async function registerAndLogin(app: TestApp, username: string): Promise<TestUser> {
  await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, password: 'Sup3rSecret!' },
  });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password: 'Sup3rSecret!' },
  });
  const body = res.json();
  return {
    token: body.accessToken as string,
    userId: body.user.id as string,
    deviceId: body.data?.deviceId as string,
  };
}

// ===========================================================================
// Identity PoP (2026-12-23): /keys/pqxdh/publish now verifies an XEdDSA
// proof-of-possession signature server-side. These helpers generate REAL
// libsignal key material (via the same @getmaapp/signal-wasm build the
// browser client signs with) so positive-path tests publish valid bundles.
// ===========================================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
  initSync as wasmInitSync,
  WasmPrivateKey,
  WasmIdentityKeyPair,
  WasmInMemSignedPreKeyStore,
  WasmInMemKyberPreKeyStore,
  generateSignedPreKey,
  generateKyberPreKey,
  signWithIdentityKey,
} from '@getmaapp/signal-wasm';

function ensureWasmForTests(): void {
  if (!(globalThis as Record<string, unknown>)['__zcSignalWasmReady']) {
    const require = createRequire(import.meta.url);
    const jsPath = require.resolve('@getmaapp/signal-wasm/signal_wasm.js');
    const wasmPath = join(dirname(jsPath), 'signal_wasm_bg.wasm');
    wasmInitSync({ module: new WebAssembly.Module(readFileSync(wasmPath)) });
    (globalThis as Record<string, unknown>)['__zcSignalWasmReady'] = true;
  }
}

export interface SignedKeyMaterial {
  identityKeyPub: string;
  signedPreKey: { id: number; pub: string; sig: string };
  pqLastResortPreKey: { id: number; pub: string; sig: string };
  /** PoP signature over zc-pop-v1|userId|deviceId|identityKeyPub|spk.pub */
  popSignature: string;
}

/**
 * Generate a fresh identity + SPK + Kyber last-resort prekey, signed with
 * real libsignal primitives, and the canonical PoP signature binding them
 * to (userId, deviceId). `deviceId` must be the exact value the test will
 * send in the publish payload (number or null).
 */
export async function signedKeyMaterial(
  userId: string,
  deviceId: number | null,
): Promise<SignedKeyMaterial> {
  ensureWasmForTests();
  const priv = WasmPrivateKey.generate();
  const pub = priv.getPublicKey();
  const ikp = new WasmIdentityKeyPair(pub, priv);
  const spk = await generateSignedPreKey(1, ikp, new WasmInMemSignedPreKeyStore());
  const kpk = await generateKyberPreKey(1, ikp, new WasmInMemKyberPreKeyStore());
  const b64 = (u8: Uint8Array): string => Buffer.from(u8).toString('base64');
  const identityKeyPub = b64(pub.serialize());
  const spkPub = b64(spk.public_key);
  const challenge = new TextEncoder().encode(
    ['zc-pop-v1', userId, deviceId === null ? '' : String(deviceId), identityKeyPub, spkPub].join('|'),
  );
  const popSignature = b64(signWithIdentityKey(priv, challenge));
  return {
    identityKeyPub,
    signedPreKey: { id: spk.id, pub: spkPub, sig: b64(spk.signature) },
    pqLastResortPreKey: { id: kpk.id, pub: b64(kpk.public_key), sig: b64(kpk.signature) },
    popSignature,
  };
}
