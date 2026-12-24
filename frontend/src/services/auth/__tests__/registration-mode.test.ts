/**
 * getRegistrationMode() service tests — the public registration-status
 * endpoint lets the auth page render the invite-code field only when the
 * server requires it (invite mode is the deployment default).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getRegistrationMode } from '@/services/auth/api';

function mockFetch(body: unknown, ok = true) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok,
      status: ok ? 200 : 500,
      json: async () => body,
    })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('getRegistrationMode', () => {
  it("returns 'invite' when the server reports invite mode", async () => {
    mockFetch({ success: true, mode: 'invite' });
    await expect(getRegistrationMode()).resolves.toBe('invite');
  });

  it("returns 'open' when the server reports open mode", async () => {
    mockFetch({ success: true, mode: 'open' });
    await expect(getRegistrationMode()).resolves.toBe('open');
  });

  it("returns 'open' on a non-OK response (legacy backend)", async () => {
    mockFetch({ error: 'Not Found' }, false);
    await expect(getRegistrationMode()).resolves.toBe('open');
  });

  it("returns 'open' when the server is unreachable", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    await expect(getRegistrationMode()).resolves.toBe('open');
  });

  it('probes the /auth/registration-status endpoint on the API base', async () => {
    mockFetch({ mode: 'invite' });
    await getRegistrationMode();
    const url = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(String(url)).toContain('/auth/registration-status');
  });
});
