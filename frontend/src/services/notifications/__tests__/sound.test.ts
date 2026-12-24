/**
 * Тесты звука уведомления: реальный модуль sound.ts с заглушенным
 * AudioContext (Web Audio API в jsdom отсутствует).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { playNotificationSound, resetNotificationSoundContext } from '../sound';

interface OscillatorStub {
  frequency: { value: number };
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

function createMockAudioContext() {
  const oscillators: OscillatorStub[] = [];

  const mockCtx = {
    state: 'running',
    currentTime: 0,
    resume: vi.fn(async () => undefined),
    destination: {},
    createOscillator: vi.fn((): OscillatorStub => {
      const osc: OscillatorStub = {
        frequency: { value: 0 },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc);
      return osc;
    }),
    createGain: vi.fn(() => ({
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    })),
  };

  return { mockCtx, oscillators };
}

/** Конструктор, возвращающий заданный контекст (new + return object). */
function ctorReturning(ctx: unknown, counter?: { value: number }): typeof AudioContext {
  return function (this: unknown) {
    if (counter) counter.value++;
    return ctx;
  } as unknown as typeof AudioContext;
}

beforeEach(() => {
  resetNotificationSoundContext();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetNotificationSoundContext();
});

describe('playNotificationSound', () => {
  it('plays a two-tone chime when AudioContext is available', () => {
    const { mockCtx, oscillators } = createMockAudioContext();
    vi.stubGlobal('AudioContext', ctorReturning(mockCtx));

    expect(() => playNotificationSound()).not.toThrow();

    expect(mockCtx.createOscillator).toHaveBeenCalledTimes(2);
    expect(oscillators[0]?.frequency.value).toBe(880);
    expect(oscillators[1]?.frequency.value).toBe(1174.66);
    // Оба тона запущены и остановлены
    for (const osc of oscillators) {
      expect(osc.start).toHaveBeenCalled();
      expect(osc.stop).toHaveBeenCalled();
    }
    // Осцилляторы подключены к гейнам
    expect(oscillators[0]?.connect).toHaveBeenCalled();
  });

  it('resumes a suspended AudioContext (autoplay policy)', () => {
    const { mockCtx } = createMockAudioContext();
    mockCtx.state = 'suspended';
    vi.stubGlobal('AudioContext', ctorReturning(mockCtx));

    playNotificationSound();

    expect(mockCtx.resume).toHaveBeenCalled();
  });

  it('reuses a single AudioContext across calls', () => {
    const { mockCtx } = createMockAudioContext();
    const counter = { value: 0 };
    vi.stubGlobal('AudioContext', ctorReturning(mockCtx, counter));

    playNotificationSound();
    playNotificationSound();

    expect(counter.value).toBe(1);
  });

  it('silently does nothing when AudioContext is unavailable', () => {
    vi.stubGlobal('AudioContext', undefined);
    expect(() => playNotificationSound()).not.toThrow();
  });

  it('swallows AudioContext construction errors', () => {
    const Ctor = function () {
      throw new Error('context limit');
    } as unknown as typeof AudioContext;
    vi.stubGlobal('AudioContext', Ctor);
    expect(() => playNotificationSound()).not.toThrow();
  });
});
