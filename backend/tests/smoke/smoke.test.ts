/**
 * SMOKE TESTING — the fast post-deploy sanity suite (target: < 15 seconds
 * total). Verifies only the critical path: the process boots, the database
 * answers, auth works, and a WebSocket handshake completes. Any failure
 * here means the deployment is fundamentally broken — run this after every
 * deploy before routing traffic.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { spawnServer, registerUser, publishDummyKeys, type SpawnedServer } from '../helpers/server';

let server: SpawnedServer;

beforeAll(async () => {
  server = await spawnServer({ dbName: 'zerochat_smoke', port: 3103 });
});

afterAll(async () => {
  await server.kill();
});

describe('Smoke: critical path', () => {
  it('health endpoint answers 200/ok immediately', async () => {
    const res = await fetch(`${server.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
    expect(body.services.database).toBe('healthy');
  });

  it('a user can register and get an access token', async () => {
    const user = await registerUser(server.baseUrl, `smoke_${Date.now()}`);
    expect(user.accessToken.split('.').length).toBe(3); // JWT shape
    expect(user.deviceId).toBeTruthy();
  });

  it('authenticated request succeeds (GET /api/auth/me)', async () => {
    const user = await registerUser(server.baseUrl, `smoke_me_${Date.now()}`);
    const res = await fetch(`${server.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${user.accessToken}` },
    });
    expect(res.status).toBe(200);
  });

  it('WebSocket handshake completes after key publication', async () => {
    const user = await registerUser(server.baseUrl, `smoke_ws_${Date.now()}`);
    await publishDummyKeys(server.baseUrl, user.accessToken);

    const ws = new WebSocket(`${server.wsUrl}?token=${encodeURIComponent(user.accessToken)}`);
    const ack = await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('handshake_ack timeout')), 8000);
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'handshake_ack') {
            clearTimeout(timer);
            resolve(msg);
          }
        } catch { /* ignore */ }
      });
      ws.on('error', reject);
    });
    expect(ack.payload.deviceId).toBe(user.deviceId);
    ws.close();
  });

  it('a private chat can be created', async () => {
    const stamp = Date.now();
    await registerUser(server.baseUrl, `smoke_b_${stamp}`);
    const a = await registerUser(server.baseUrl, `smoke_a_${stamp}`);
    const res = await fetch(`${server.baseUrl}/api/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.accessToken}` },
      body: JSON.stringify({ contactUsername: `smoke_b_${stamp}` }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.chatId).toBeTruthy();
  });
});
