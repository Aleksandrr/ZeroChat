/**
 * Test helper: spawn a REAL backend server as a child process against an
 * isolated PostgreSQL database, wait until it is healthy, and tear it down.
 *
 * Used by the system / acceptance / smoke suites.
 */
import { spawn, execSync } from 'node:child_process';
import * as net from 'node:net';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
// Identity PoP (2026-12-23): /keys/pqxdh/publish now verifies the
// XEdDSA proof-of-possession signature server-side, so test fixtures must
// publish a REAL signed bundle. We generate it with the very same
// @getmaapp/signal-wasm build the browser client uses.
import {
  initSync as wasmInitSync,
  WasmPrivateKey,
  WasmIdentityKeyPair,
  WasmInMemSignedPreKeyStore,
  WasmInMemKyberPreKeyStore,
  WasmInMemPreKeyStore,
  generateSignedPreKey,
  generateKyberPreKey,
  generatePreKeys,
  signWithIdentityKey,
} from '@getmaapp/signal-wasm';

export interface SpawnedServer {
  port: number;
  baseUrl: string;
  wsUrl: string;
  kill: () => Promise<void>;
}

const REPO_ROOT = resolve(__dirname, '../..');
const PG_HOST = process.env['PG_HOST'] || '127.0.0.1';
const PG_PORT = process.env['PG_PORT'] || '5432';
const PG_USER = process.env['PG_USER'] || 'postgres';

/**
 * (Re)create a fresh database and apply all Prisma migrations.
 */
export function resetDatabase(dbName: string): void {
  const adminUrl = `postgresql://${PG_USER}@${PG_HOST}:${PG_PORT}/postgres`;
  const dbUrl = `postgresql://${PG_USER}@${PG_HOST}:${PG_PORT}/${dbName}`;
  // DROP ... WITH (FORCE) drops even if connections exist.
  execSync(
    `node -e "const {Client}=require('${REPO_ROOT}/node_modules/pg');(async()=>{const c=new Client('${adminUrl}');await c.connect();await c.query('DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)');await c.query('CREATE DATABASE ${dbName}');await c.end();})().catch(e=>{console.error(e.message);process.exit(1)})"`,
    { stdio: 'pipe' },
  );
  execSync(`npx prisma migrate deploy`, {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: 'pipe',
  });
}

export interface SpawnOptions {
  dbName: string;
  port: number;
  /** Extra env for the child process. */
  env?: Record<string, string>;
  /** Drop & re-migrate the database before starting. Default: true. */
  fresh?: boolean;
}

export async function spawnServer(options: SpawnOptions): Promise<SpawnedServer> {
  const { dbName, port } = options;
  const dbUrl = `postgresql://${PG_USER}@${PG_HOST}:${PG_PORT}/${dbName}`;

  if (options.fresh !== false) {
    resetDatabase(dbName);
  }

  // Free the port from any orphaned server left by an interrupted run
  // (a killed vitest process does not always run afterAll cleanup).
  // NOTE: the spawned cmdline is `node .../tsx/dist/loader.mjs src/server.ts`,
  // so the match pattern must be `src/server.ts`, not `tsx src/server.ts`.
  // SIGTERM alone is not enough — the graceful shutdown waits for open
  // WebSocket connections, so escalate to SIGKILL.
  try {
    execSync(`pkill -f 'src/server[.]ts' 2>/dev/null || true`, { stdio: 'pipe' });
    await new Promise((r) => setTimeout(r, 1000));
    execSync(`pkill -9 -f 'src/server[.]ts' 2>/dev/null || true`, { stdio: 'pipe' });
  } catch {
    /* best-effort */
  }
  // Wait until the port is actually free (SIGKILL takes a moment).
  for (let i = 0; i < 20; i++) {
    const free = await new Promise<boolean>((resolvePort) => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => {
        s.destroy();
        resolvePort(false);
      });
      s.on('error', () => resolvePort(true));
    });
    if (free) break;
    if (i === 19) {
      throw new Error(`Port ${port} is still occupied by an orphaned process`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  // Strip VITEST from the child env — server.ts skips auto-start when it
  // detects the test runner, and the spawned process must auto-start.
  const childEnv = { ...process.env };
  delete childEnv['VITEST'];

  const child = spawn('npx', ['tsx', 'src/server.ts'], {
    cwd: REPO_ROOT,
    // detached: отдельная группа процессов — kill() бьёт по ДЕРЕВУ
    // (npx → node → сервер), иначе после SIGKILL обёртки настоящий
    // сервер оставался сиротой и копил соединения PG между прогонами.
    detached: true,
    env: {
      ...childEnv,
      NODE_ENV: 'test',
      DATABASE_URL: dbUrl,
      PORT: String(port),
      HOST: '127.0.0.1',
      // Test knobs: skip device verification + raise rate limits (all
      // traffic originates from 127.0.0.1 and shares one bucket).
      // Registration mode is OPEN for spawned-server suites — invite
      // semantics have their own dedicated test file.
      SKIP_DEVICE_VERIFICATION: 'true',
      SKIP_LOGIN_NOTIFICATION: 'true',
      REGISTRATION_MODE: 'open',
      RATE_LIMIT_MAX: '100000',
      RATE_LIMIT_WINDOW_MS: '60000',
      AUTH_RATE_LIMIT_MAX: '100000',
      LOGIN_RATE_LIMIT_MAX: '100000',
      AUTH_RATE_LIMIT_WINDOW_MS: '60000',
      LOG_LEVEL: 'warn',
      ...options.env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const serverLog: string[] = [];
  child.stdout!.on('data', (d) => serverLog.push(`[out] ${d}`));
  child.stderr!.on('data', (d) => serverLog.push(`[err] ${d}`));

  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  // Wait for readiness: GET /api/health must answer.
  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Server exited prematurely (code ${child.exitCode}). Log:\n${serverLog.join('')}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) {
    child.kill('SIGKILL');
    throw new Error(`Server did not become healthy in 30s. Log:\n${serverLog.join('')}`);
  }

  return {
    port,
    baseUrl,
    wsUrl,
    kill: async () => {
      if (child.exitCode !== null) return;
      // Дерево целиком: SIGTERM только обёртке не помогает — tsx
      // переживает и его, и последующий SIGKILL по child.pid.
      const killTree = (sig: NodeJS.Signals) => {
        try {
          if (child.pid) process.kill(-child.pid, sig);
        } catch {
          // группа уже мертва
        }
        try {
          child.kill(sig);
        } catch {
          // обёртка уже мертва
        }
      };
      killTree('SIGTERM');
      await new Promise<void>((resolveKill) => {
        const t = setTimeout(() => {
          killTree('SIGKILL');
          resolveKill();
        }, 5000);
        child.on('exit', () => {
          clearTimeout(t);
          resolveKill();
        });
      });
    },
  };
}

/** Register a user via HTTP and return login-ready credentials. */
export async function registerUser(
  baseUrl: string,
  username: string,
  password = 'Sup3rSecret!',
): Promise<{ userId: string; accessToken: string; refreshToken: string; deviceId: string }> {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, displayName: username }),
  });
  if (!res.ok) {
    throw new Error(`register failed: ${res.status} ${await res.text()}`);
  }
  // Register response: { user, data: { accessToken, deviceId } }; the
  // refresh token is only set as an httpOnly cookie.
  const body = (await res.json()) as {
    user: { id: string };
    accessToken?: string;
    data?: { accessToken?: string; deviceId?: string };
    deviceId?: string;
  };
  const cookie = [res.headers.get('set-cookie') ?? ''].flat().join(';');
  return {
    userId: body.user.id,
    accessToken: body.accessToken ?? body.data?.accessToken ?? '',
    refreshToken: /refreshToken=([^;]+)/.exec(cookie)?.[1] ?? '',
    deviceId: body.deviceId ?? body.data?.deviceId ?? '',
  };
}

/** Login an existing user (deviceId reuse keeps the device verified). */
export async function loginUser(
  baseUrl: string,
  username: string,
  password = 'Sup3rSecret!',
  deviceId?: string,
): Promise<{ userId: string; accessToken: string; refreshToken: string; deviceId: string }> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, deviceId }),
  });
  if (!res.ok) {
    throw new Error(`login failed: ${res.status} ${await res.text()}`);
  }
  const body = (await res.json()) as {
    user: { id: string };
    accessToken: string;
    refreshToken: string;
    deviceId: string;
  };
  return {
    userId: body.user.id,
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    deviceId: body.deviceId,
  };
}

/** JSON helper with auth header. */
export async function api(
  method: string,
  url: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const res = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let parsed: any;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

/**
 * Publish a REAL, PoP-signed prekey bundle for the user's device so the
 * device gets a signalDeviceId and may open a WebSocket connection (WS auth
 * rejects devices without published keys with close code 4003).
 *
 * Since the Identity PoP gate (2026-12-23) the bundle must carry:
 *   - popSignature over zc-pop-v1|userId|deviceId|identityKeyPub|spk.pub
 *   - genuine libsignal signatures on the SPK and Kyber prekeys
 * All keys are generated on the fly with @getmaapp/signal-wasm — the same
 * build the frontend signs with. Transport-level tests never decrypt with
 * them; real E2EE flows live in the acceptance suite (their own keys).
 */
export async function publishDummyKeys(
  baseUrl: string,
  token: string,
  signalDeviceId = 1,
): Promise<void> {
  // Lazy one-time wasm bootstrap (same pattern as services/identity-pop.ts).
  if (!(globalThis as Record<string, unknown>)['__zcSignalWasmReady']) {
    const require = createRequire(import.meta.url);
    const jsPath = require.resolve('@getmaapp/signal-wasm/signal_wasm.js');
    const wasmPath = join(dirname(jsPath), 'signal_wasm_bg.wasm');
    wasmInitSync({ module: new WebAssembly.Module(readFileSync(wasmPath)) });
    (globalThis as Record<string, unknown>)['__zcSignalWasmReady'] = true;
  }

  // userId is inside the JWT — decode it for the canonical PoP challenge.
  const jwtPayload = JSON.parse(
    Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8'),
  ) as { userId?: string; sub?: string };
  const userId = jwtPayload.userId ?? jwtPayload.sub ?? '';

  const priv = WasmPrivateKey.generate();
  const pub = priv.getPublicKey();
  const ikp = new WasmIdentityKeyPair(pub, priv);
  const spkStore = new WasmInMemSignedPreKeyStore();
  const spk = await generateSignedPreKey(1, ikp, spkStore);
  const kyberStore = new WasmInMemKyberPreKeyStore();
  const kpk = await generateKyberPreKey(1, ikp, kyberStore);
  const preKeyStore = new WasmInMemPreKeyStore();
  const ecKeys = await generatePreKeys(1, 1, preKeyStore);
  const pqOneTime = await generateKyberPreKey(2, ikp, kyberStore);

  const b64 = (u8: Uint8Array): string => Buffer.from(u8).toString('base64');
  const identityKeyPub = b64(pub.serialize());
  const spkPub = b64(spk.public_key);

  // Canonical PoP challenge — byte-identical to the frontend's builder and
  // backend's checkPublishPoP: zc-pop-v1|userId|deviceId|idPub|spkPub (UTF-8).
  const challenge = new TextEncoder().encode(
    ['zc-pop-v1', userId, String(signalDeviceId), identityKeyPub, spkPub].join('|'),
  );
  const popSignature = b64(signWithIdentityKey(priv, challenge));

  const res = await fetch(`${baseUrl}/api/keys/pqxdh/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      deviceId: signalDeviceId,
      registrationId: 1234,
      identityKeyPub,
      signedPreKey: { id: spk.id, pub: spkPub, sig: b64(spk.signature) },
      ecOneTimePreKeys: [{ id: ecKeys[0]!.id, pub: b64(ecKeys[0]!.public_key) }],
      pqLastResortPreKey: { id: kpk.id, pub: b64(kpk.public_key), sig: b64(kpk.signature) },
      pqOneTimePreKeys: [{ id: pqOneTime.id, pub: b64(pqOneTime.public_key), sig: b64(pqOneTime.signature) }],
      popSignature,
    }),
  });
  if (!res.ok) {
    throw new Error(`publish keys failed: ${res.status} ${await res.text()}`);
  }
}
