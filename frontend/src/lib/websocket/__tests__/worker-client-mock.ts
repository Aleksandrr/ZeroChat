/**
 * SharedWorker / MessagePort mock harness for the WorkerWebSocketClient
 * tests. Decomposed from worker-client.test.ts (RULES.md §1.11).
 *
 * The mock lets the tests run in jsdom (which does not provide SharedWorker
 * natively) without spawning a real worker. The mock port delivers messages
 * to the client's `onmessage` handler exactly as a real SharedWorker would.
 */

import { vi } from 'vitest';

import type { WorkerServerMessage } from '@/workers/websocket.worker';

import { WorkerWebSocketClient } from '../worker-client';

/**
 * Minimal MessagePort mock. Calls to `postMessage` are captured; tests can
 * invoke `deliver()` to simulate the worker sending a message back to the
 * tab.
 */
export class MockMessagePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn((message: unknown): void => {
    // Captured for assertions; no-op.
    void message;
  });
  start = vi.fn((): void => {
    /* no-op */
  });
  close = vi.fn((): void => {
    /* no-op */
  });
  /** Test helper: deliver a worker-originated message to the client. */
  deliver(message: WorkerServerMessage): void {
    if (!this.onmessage) return;
    this.onmessage({ data: message } as MessageEvent);
  }
}

export class MockSharedWorker {
  port: MockMessagePort;
  constructor() {
    this.port = new MockMessagePort();
  }
}

/**
 * Install SharedWorker on globalThis so the client's `typeof SharedWorker`
 * check passes and `new SharedWorker(...)` succeeds. Returns a restore
 * function that reinstates the original value.
 */
export function installSharedWorkerMock(): () => void {
  const originalSharedWorker = (globalThis as { SharedWorker?: typeof SharedWorker })
    .SharedWorker;
  (globalThis as { SharedWorker?: typeof SharedWorker }).SharedWorker =
    MockSharedWorker as unknown as typeof SharedWorker;

  return () => {
    if (originalSharedWorker === undefined) {
      delete (globalThis as { SharedWorker?: typeof SharedWorker }).SharedWorker;
    } else {
      (globalThis as { SharedWorker?: typeof SharedWorker }).SharedWorker =
        originalSharedWorker;
    }
  };
}

/**
 * Create a client and start the connect handshake. Returns the client plus
 * the underlying MockMessagePort so tests can drive inbound messages.
 *
 * Handshake flow (mirrors the real worker):
 *   1. `connect(url, token)` calls `new SharedWorker(...)` and starts port.
 *   2. Worker immediately sends `{ type: 'connected', payload: { tabId } }`.
 *   3. Client responds (in its `onmessage` handler) with a `{ type:
 *      'connect', payload: { url, token } }` message to actually open the WS.
 */
export function setupConnectedClient() {
  const client = new WorkerWebSocketClient();
  client.connect('ws://localhost:3001/ws', 'jwt-token-1');

  // The constructor installs `port.onmessage` synchronously; the worker
  // delivers `connected` on the next tick in real life. Simulate it now.
  const worker = (client as unknown as { worker: MockSharedWorker }).worker;
  const port = worker.port;
  port.deliver({ type: 'connected', payload: { tabId: 'tab-1' } });

  return { client, port };
}
