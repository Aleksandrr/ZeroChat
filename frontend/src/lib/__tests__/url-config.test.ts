/**
 * URL configuration module tests (lib/config/urls).
 *
 * Verifies the resolution rules restored from the 63086b5 release:
 * dev defaults when env is unset, absolute URLs passed through, and
 * same-origin paths expanded against the current page location
 * (localhost / LAN IP / HTTPS-aware WebSocket upgrade).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { API_BASE_URL, BASE_PATH, resolveWsUrl, WS_URL } from '@/lib/config/urls';

describe('BASE_PATH normalization', () => {
  it("defaults to '/' when VITE_BASE_PATH is unset", () => {
    expect(BASE_PATH).toBe('/');
  });
});

describe('dev defaults (no build-time env)', () => {
  it('API_BASE_URL falls back to the absolute dev backend', () => {
    expect(API_BASE_URL).toBe('http://localhost:3001/api');
  });

  it('WS_URL falls back to the absolute dev WebSocket', () => {
    expect(WS_URL).toBe('ws://localhost:3001/ws');
  });
});

describe('resolveWsUrl — runtime expansion of same-origin paths', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('expands "/ws" to ws://<current host>/ws over http', () => {
    vi.stubGlobal('window', { location: { protocol: 'http:', host: '192.168.1.50:8090' } });
    expect(resolveWsUrl('/ws')).toBe('ws://192.168.1.50:8090/ws');
  });

  it('upgrades "/ws" to wss:// on https pages', () => {
    vi.stubGlobal('window', { location: { protocol: 'https:', host: 'chat.example.com' } });
    expect(resolveWsUrl('/ws')).toBe('wss://chat.example.com/ws');
  });

  it('keeps base-path prefixes (/zerochat/ws)', () => {
    vi.stubGlobal('window', { location: { protocol: 'https:', host: 'example.com' } });
    expect(resolveWsUrl('/zerochat/ws')).toBe('wss://example.com/zerochat/ws');
  });

  it('passes absolute ws:// URLs through unchanged', () => {
    expect(resolveWsUrl('ws://localhost:3001/ws')).toBe('ws://localhost:3001/ws');
    expect(resolveWsUrl('wss://api.example.com/ws')).toBe('wss://api.example.com/ws');
  });
});
