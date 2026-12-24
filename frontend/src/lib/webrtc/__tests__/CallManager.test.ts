/**
 * UNIT-тесты CallManager (LiveKit-транспорт).
 *
 * livekit-client замокирован (фейковая Room с ручным emit событий),
 * getUserMedia и MediaStream — стабы jsdom. Проверяется «телефонная»
 * логика (дозвон/вход в комнату/конец/каскад-гарды), а не сам WebRTC.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ==================== livekit-client mock ====================
// vi.hoisted: класс доступен внутри поднятого vi.mock-фабрики.

const { FakeRoom, FakeE2EEKeyProvider } = vi.hoisted(() => {
  class FakeRoom {
    /** Последние опции, с которыми кто-то created Room (default-путь без roomFactory). */
    static lastOptions: unknown = null;
    /** Все созданные инстансы (для emit из тестов default-пути). */
    static instances: FakeRoom[] = [];
    handlers = new Map<string, Set<(...args: unknown[]) => void>>();
    remoteParticipants = new Map<string, {
      trackPublications: Map<string, { track: { mediaStreamTrack: unknown } }>;
    }>();
    localParticipant = {
      getTrackPublication: vi.fn(() => undefined),
      publishTrack: vi.fn(async (track: unknown) => ({ track })),
      unpublishTrack: vi.fn(async () => undefined),
    };
    connect = vi.fn(async () => { /* connected */ });
    disconnect = vi.fn(() => { this.emit('disconnected'); });
    on = vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      if (!this.handlers.has(event)) this.handlers.set(event, new Set());
      this.handlers.get(event)!.add(cb);
      return this;
    });
    emit(event: string, ...args: unknown[]) {
      this.handlers.get(event)?.forEach((cb) => cb(...args));
    }
    constructor(options?: unknown) {
      FakeRoom.lastOptions = options ?? null;
      FakeRoom.instances.push(this);
    }
  }
  class FakeE2EEKeyProvider {
    /** Все ключи, которыми кого-то вооружали (для ассертов). */
    static setKeyCalls: ArrayBuffer[] = [];
    async setKey(key: ArrayBuffer): Promise<void> {
      FakeE2EEKeyProvider.setKeyCalls.push(key);
    }
  }
  return { FakeRoom, FakeE2EEKeyProvider };
});

vi.mock('livekit-client', () => ({
  Room: FakeRoom,
  ExternalE2EEKeyProvider: FakeE2EEKeyProvider,
  RoomEvent: {
    Connected: 'connected',
    Reconnecting: 'reconnecting',
    Reconnected: 'reconnected',
    Disconnected: 'disconnected',
    ParticipantConnected: 'participantConnected',
    ParticipantDisconnected: 'participantDisconnected',
    TrackSubscribed: 'trackSubscribed',
    TrackUnsubscribed: 'trackUnsubscribed',
    EncryptionError: 'encryptionError',
  },
  Track: {
    Source: {
      Camera: 'camera',
      Microphone: 'microphone',
      ScreenShare: 'screen_share',
      ScreenShareAudio: 'screen_share_audio',
      Unknown: 'unknown',
    },
  },
}));

import { CallManager, type CallState, type CallTokenGrant } from '../CallManager';

type FakeRoomInstance = InstanceType<typeof FakeRoom>;

// ==================== jsdom стабы ====================

class FakeMediaStream {
  tracks: unknown[];
  constructor(tracks: unknown[] = []) {
    this.tracks = tracks;
  }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((t) => (t as { kind: string }).kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter((t) => (t as { kind: string }).kind === 'video'); }
  removeTrack(t: unknown) {
    this.tracks = this.tracks.filter((x) => x !== t);
  }
  addTrack(t: unknown) {
    this.tracks.push(t);
  }
}

function makeTrack(kind: 'audio' | 'video') {
  return {
    kind,
    enabled: true,
    stop: vi.fn(),
    getSettings: vi.fn(() => ({})),
  };
}

const createdStreams: FakeMediaStream[] = [];
const getUserMedia = vi.fn(async () => {
  const stream = new FakeMediaStream([makeTrack('audio'), makeTrack('video')]);
  createdStreams.push(stream);
  return stream;
});

vi.stubGlobal('MediaStream', FakeMediaStream);
Object.defineProperty(navigator, 'mediaDevices', {
  configurable: true,
  value: { getUserMedia },
});

// ==================== helpers ====================

const TOKEN_GRANT: CallTokenGrant = {
  token: 'lk-jwt-test',
  url: 'ws://127.0.0.1:7880',
  roomName: 'call_test',
};

interface CallbackLog {
  offers: { callId: string; remoteUserId: string; callType: string; chatId?: string | undefined; e2ee?: boolean | undefined }[];
  answers: { callId: string; remoteUserId: string }[];
  ends: { callId: string; remoteUserId: string; reason: string }[];
  rejects: { callId: string; remoteUserId: string }[];
  busy: { callId: string; remoteUserId: string }[];
  states: CallState[];
  remoteStreams: FakeMediaStream[];
  durations: number[];
  tokenRequests: string[];
  tokenError: Error | null;
  /** iter58: журнал onE2EEChanged (true/false/null). */
  e2eeChanges: (boolean | null)[];
  e2eeErrors: Error[];
}

function makeManager(isMobile = false): { manager: CallManager; log: CallbackLog; rooms: FakeRoomInstance[] } {
  const log: CallbackLog = {
    offers: [], answers: [], ends: [], rejects: [], busy: [],
    states: [], remoteStreams: [], durations: [], tokenRequests: [], tokenError: null,
    e2eeChanges: [], e2eeErrors: [],
  };
  const rooms: FakeRoomInstance[] = [];
  const manager = new CallManager({
    onSendOffer: (callId, remoteUserId, callType, chatId, e2ee) =>
      log.offers.push({ callId, remoteUserId, callType, chatId, e2ee }),
    onSendAnswer: (callId, remoteUserId) => log.answers.push({ callId, remoteUserId }),
    onSendEnd: (callId, remoteUserId, reason) => log.ends.push({ callId, remoteUserId, reason }),
    onSendReject: (callId, remoteUserId) => log.rejects.push({ callId, remoteUserId }),
    onSendBusy: (callId, remoteUserId) => log.busy.push({ callId, remoteUserId }),
    onStateChange: (state) => log.states.push(state),
    onRemoteStream: (stream) => log.remoteStreams.push(stream as unknown as FakeMediaStream),
    onCallDuration: (seconds) => log.durations.push(seconds),
    fetchCallToken: async (callId) => {
      log.tokenRequests.push(callId);
      if (log.tokenError) throw log.tokenError;
      return TOKEN_GRANT;
    },
    onE2EEChanged: (enabled) => log.e2eeChanges.push(enabled),
    onE2EEError: (error) => log.e2eeErrors.push(error),
  }, isMobile, { roomFactory: () => {
    const room = new FakeRoom();
    rooms.push(room);
    return room as never;
  } });
  return { manager, log, rooms };
}

/** Добавить «удалённого участника» с треками и эмитнуть подписку. */
function remoteJoins(room: FakeRoomInstance, withTracks = true) {
  const remoteTrack = makeTrack('audio');
  room.remoteParticipants.set('remote-identity', {
    trackPublications: new Map(withTracks
      ? [['pub-1', { track: { mediaStreamTrack: remoteTrack } }]]
      : []),
  });
  room.emit('participantConnected');
  if (withTracks) room.emit('trackSubscribed');
  return remoteTrack;
}

beforeEach(() => {
  vi.clearAllMocks();
  createdStreams.length = 0;
  FakeRoom.lastOptions = null;
  FakeRoom.instances = [];
  FakeE2EEKeyProvider.setKeyCalls = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CallManager (LiveKit) — исходящий звонок', () => {
  it('startCall: медиа → дозвон → connecting; комнату НЕ входит до answer', async () => {
    const { manager, log, rooms } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio', 'chat-9');

    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
    expect(log.offers).toEqual([{ callId: 'call-1', remoteUserId: 'user-b', callType: 'audio', chatId: 'chat-9', e2ee: false }]);
    // Раннее подключение к комнате исключено (гонка токена с регистрацией звонка)
    expect(rooms).toHaveLength(0);
    expect(log.tokenRequests).toEqual([]);
    expect(log.states).toContain('connecting');
    expect(manager.isInCall).toBe(true);
  });

  it('startCall повторно → Already in a call', async () => {
    const { manager } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio');
    await expect(manager.startCall('call-2', 'user-c', 'Carol', 'audio'))
      .rejects.toThrow('Already in a call');
  });

  it('handleAnswer: звонящий входит в комнату — токен + connect + публикация треков', async () => {
    const { manager, log, rooms } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'video');
    await manager.handleAnswer();

    expect(log.tokenRequests).toEqual(['call-1']);
    expect(rooms).toHaveLength(1);
    expect(rooms[0]!.connect).toHaveBeenCalledWith(TOKEN_GRANT.url, TOKEN_GRANT.token);
    // Аудио → microphone, видео → camera
    const publishSources = rooms[0]!.localParticipant.publishTrack.mock.calls
      .map((c: unknown[]) => (c[1] as { source: string }).source);
    expect(publishSources).toEqual(expect.arrayContaining(['microphone', 'camera']));
  });

  it('handleAnswer дважды — без повторного connect (идемпотентность)', async () => {
    const { manager, rooms } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio');
    await manager.handleAnswer();
    await manager.handleAnswer();
    expect(rooms[0]!.connect).toHaveBeenCalledTimes(1);
  });

  it('ring timeout 60с: никто не взял трубку → call_end(failed)', async () => {
    vi.useFakeTimers();
    const { manager, log } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio');
    log.ends.length = 0;

    vi.advanceTimersByTime(60_100);
    expect(log.ends).toEqual([{ callId: 'call-1', remoteUserId: 'user-b', reason: 'failed' }]);
    // Менеджер завершает звонок: state 'ended' (reason «failed» — в call_end)
    expect(log.states).toContain('ended');
  });
});

describe('CallManager (LiveKit) — входящий звонок', () => {
  it('acceptCall: медиа → answer → вход в комнату', async () => {
    const { manager, log, rooms } = makeManager();
    await manager.acceptCall('call-1', 'user-a', 'Alice', 'audio');

    expect(log.answers).toEqual([{ callId: 'call-1', remoteUserId: 'user-a' }]);
    expect(log.tokenRequests).toEqual(['call-1']);
    expect(rooms[0]!.connect).toHaveBeenCalledWith(TOKEN_GRANT.url, TOKEN_GRANT.token);
    expect(log.states).toContain('connecting');
  });

  it('acceptCall при сбое join: сообщаем звонящему call_end(failed)', async () => {
    const { manager, log } = makeManager();
    log.tokenError = new Error('token 404');
    await expect(manager.acceptCall('call-1', 'user-a', 'Alice', 'audio'))
      .rejects.toThrow('token 404');
    // answer отправлен, затем честный call_end — звонящий не зависает
    expect(log.answers.length).toBe(1);
    expect(log.ends).toEqual([{ callId: 'call-1', remoteUserId: 'user-a', reason: 'failed' }]);
  });
});

describe('CallManager (LiveKit) — активный звонок', () => {
  it('подписка на треки: remoteStream с треком, state active, таймер длительности', async () => {
    vi.useFakeTimers();
    const { manager, log, rooms } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio');
    await manager.handleAnswer();

    const remoteTrack = remoteJoins(rooms[0]!);

    expect(log.states).toContain('active');
    expect(log.remoteStreams.length).toBeGreaterThan(0);
    const last = log.remoteStreams[log.remoteStreams.length - 1]!;
    expect(last.tracks).toContain(remoteTrack);

    vi.advanceTimersByTime(2_100);
    expect(log.durations).toEqual(expect.arrayContaining([1, 2]));
  });

  it('mute: трек не опубликован (fallback) → enabled=false, повтор — true', async () => {
    const { manager, rooms } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio');
    await manager.handleAnswer();

    // getTrackPublication возвращает undefined → fallback на raw-трек
    const nowMuted = manager.toggleMute();
    expect(nowMuted).toBe(true);
    const audioTrack = createdStreams[0]!.getAudioTracks()[0] as { enabled: boolean };
    expect(audioTrack.enabled).toBe(false);
    expect(manager.toggleMute()).toBe(false);
    expect(audioTrack.enabled).toBe(true);
    void rooms;
  });

  it('flipCamera без видеодорожки — тихий no-op', async () => {
    const { manager } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio');
    await expect(manager.flipCamera()).resolves.toBeUndefined();
  });
});

describe('CallManager (LiveKit) — завершение', () => {
  it('endCall: call_end один раз, disconnect, треки остановлены, состояние доезжает до UI', async () => {
    const { manager, log, rooms } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'video');
    await manager.handleAnswer();
    remoteJoins(rooms[0]!);
    const localTracks = createdStreams[0]!.getTracks() as { stop: ReturnType<typeof vi.fn> }[];

    manager.endCall('ended');

    expect(log.ends).toEqual([{ callId: 'call-1', remoteUserId: 'user-b', reason: 'ended' }]);
    expect(rooms[0]!.disconnect).toHaveBeenCalled();
    localTracks.forEach((t) => expect(t.stop).toHaveBeenCalled());
    // FIX (баг P2P-эпохи): «ended» обязан проброситься в onStateChange
    expect(log.states).toContain('ended');
    expect(manager.currentSession).toBeNull();
  });

  it('handleRemoteEnd: НЕ отправляет ответный call_end (каскад-гард)', async () => {
    const { manager, log } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio');
    await manager.handleAnswer();
    log.ends.length = 0;

    manager.handleRemoteEnd();
    expect(log.ends).toHaveLength(0);
    expect(log.states).toContain('ended');
  });

  it('удалённая сторона покинула комнату → локальное завершение без эхо', async () => {
    const { manager, log, rooms } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio');
    await manager.handleAnswer();
    remoteJoins(rooms[0]!);
    log.ends.length = 0;

    rooms[0]!.emit('participantDisconnected');

    expect(log.ends).toHaveLength(0);
    expect(log.states).toContain('ended');
  });

  it('Room Disconnected по сети → failed + call_end', async () => {
    const { manager, log, rooms } = makeManager();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio');
    await manager.handleAnswer();
    log.ends.length = 0;

    rooms[0]!.emit('disconnected');

    expect(log.states).toContain('failed');
    expect(log.ends).toEqual([{ callId: 'call-1', remoteUserId: 'user-b', reason: 'failed' }]);
  });

  it('rejectCall до создания сессии — явные id (звонящий не звенит вечно)', () => {
    const { manager, log } = makeManager();
    manager.rejectCall('call-1', 'user-a');
    expect(log.rejects).toEqual([{ callId: 'call-1', remoteUserId: 'user-a' }]);
    expect(log.states).toContain('ended');
  });
});

// ==================== E2EE (iter58) ====================

describe('CallManager (LiveKit) — E2EE (iter58)', () => {
  /** Ставит RTCRtpSender/Receiver с createEncodedStreams в prototype (как в реальном браузере) и Worker-стаб. */
  function stubE2eeSupport(): { workers: { terminated: boolean; terminate: () => void }[] } {
    const g = globalThis as Record<string, unknown>;
    class FakeRtpSender {}
    (FakeRtpSender.prototype as unknown as Record<string, unknown>).createEncodedStreams = () => ({});
    class FakeRtpReceiver {}
    (FakeRtpReceiver.prototype as unknown as Record<string, unknown>).createEncodedStreams = () => ({});
    const workers: { terminated: boolean; terminate: () => void }[] = [];
    class FakeWorker {
      terminated = false;
      constructor() {
        workers.push(this as unknown as { terminated: boolean; terminate: () => void });
      }
      terminate() { this.terminated = true; }
      postMessage() { /* no-op */ }
    }
    g.RTCRtpSender = FakeRtpSender;
    g.RTCRtpReceiver = FakeRtpReceiver;
    g.Worker = FakeWorker;
    return { workers };
  }

  /** Менеджер БЕЗ roomFactory — default-путь new lk.Room(options). */
  function makeManagerDefault() {
    const log: CallbackLog = {
      offers: [], answers: [], ends: [], rejects: [], busy: [],
      states: [], remoteStreams: [], durations: [], tokenRequests: [], tokenError: null,
      e2eeChanges: [], e2eeErrors: [],
    };
    const manager = new CallManager({
      onSendOffer: (callId, remoteUserId, callType, chatId, e2ee) =>
        log.offers.push({ callId, remoteUserId, callType, chatId, e2ee }),
      onSendAnswer: (callId, remoteUserId) => log.answers.push({ callId, remoteUserId }),
      onSendEnd: (callId, remoteUserId, reason) => log.ends.push({ callId, remoteUserId, reason }),
      onSendReject: (callId, remoteUserId) => log.rejects.push({ callId, remoteUserId }),
      onSendBusy: (callId, remoteUserId) => log.busy.push({ callId, remoteUserId }),
      onStateChange: (state) => log.states.push(state),
      onRemoteStream: () => { /* e2ee-arming spec: media flow not under test */ },
      onCallDuration: () => { /* no duration assertions here */ },
      fetchCallToken: async () => TOKEN_GRANT,
      onE2EEChanged: (enabled) => log.e2eeChanges.push(enabled),
      onE2EEError: (error) => log.e2eeErrors.push(error),
    });
    return { manager, log };
  }

  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    delete g.RTCRtpSender;
    delete g.RTCRtpReceiver;
    delete g.Worker;
  });

  it('без ключа: offer без e2ee, onE2EEChanged(false), Room без e2ee-опций', async () => {
    const { manager, log } = makeManagerDefault();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio', 'chat-9');
    await manager.handleAnswer();

    expect(log.offers[0]).toMatchObject({ callId: 'call-1', e2ee: false });
    expect(log.e2eeChanges).toEqual([false]);
    expect(FakeE2EEKeyProvider.setKeyCalls).toHaveLength(0);
    // Без ключа опции не передаются вообще — как до iter58
    expect(FakeRoom.lastOptions).toBeNull();
    manager.endCall('ended');
  });

  it('ключ + браузер без insertable streams → грациозная деградация onE2EEChanged(null), звонок жив', async () => {
    // jsdom по умолчанию: нет RTCRtpSender/Receiver → проба false
    const key = new ArrayBuffer(32);
    const { manager, log } = makeManagerDefault();
    await manager.startCall('call-1', 'user-b', 'Bob', 'audio', 'chat-9', key);
    await manager.handleAnswer();

    expect(log.e2eeChanges).toEqual([null]);
    // Комната всё равно создаётся и живёт (звонок не падает)
    expect(FakeRoom.instances).toHaveLength(1);
    FakeRoom.instances[0]!.emit('participantConnected');
    expect(log.states).toContain('active');
    expect(FakeE2EEKeyProvider.setKeyCalls).toHaveLength(0);
    manager.endCall('ended');
  });

  it('ключ + поддержка браузера → setKey с ключом, e2ee-опции в Room, worker terminate после endCall', async () => {
    const { workers } = stubE2eeSupport();
    const key = new ArrayBuffer(32);
    const { manager, log } = makeManagerDefault();
    await manager.startCall('call-1', 'user-b', 'Bob', 'video', 'chat-9', key);
    await manager.handleAnswer();

    // Offer сообщает принимающему, что ключ доставлен
    expect(log.offers[0]).toMatchObject({ callId: 'call-1', e2ee: true });
    // Ключ вооружён до любого трека
    expect(FakeE2EEKeyProvider.setKeyCalls).toEqual([key]);
    expect(log.e2eeChanges).toEqual([true]);
    // e2ee-опции доставлены в конструктор Room
    const opts = FakeRoom.lastOptions as { e2ee?: { keyProvider: unknown; worker: unknown } };
    expect(opts?.e2ee).toBeDefined();
    expect(opts.e2ee?.keyProvider).toBeInstanceOf(FakeE2EEKeyProvider);
    expect(workers).toHaveLength(1);
    expect(workers[0]!.terminated).toBe(false);

    manager.endCall('ended');
    // Воркер звонка убит — без этого каждый 1:1 через SFrame через воркер-лик
    expect(workers[0]!.terminated).toBe(true);
    // Повторный звонок вооружается заново свежим воркером
    await manager.startCall('call-2', 'user-c', 'Carol', 'audio', 'chat-9', key);
    await manager.handleAnswer();
    expect(workers).toHaveLength(2);
    expect(FakeE2EEKeyProvider.setKeyCalls).toHaveLength(2);
    manager.endCall('ended');
  });

  it('acceptCall с ключом → вооружение до публикации треко؛ EncryptionError → onE2EEError', async () => {
    const { workers } = stubE2eeSupport();
    const key = new ArrayBuffer(32);
    const { manager, log, rooms } = makeManager();
    await manager.acceptCall('call-1', 'user-a', 'Alice', 'video', key);

    expect(FakeE2EEKeyProvider.setKeyCalls).toEqual([key]);
    expect(log.e2eeChanges).toEqual([true]);

    // SFrame-сбой внутри звонка должен доехать до контекста (тост)
    rooms[0]!.emit('encryptionError', new Error('sframe failure'));
    expect(log.e2eeErrors).toHaveLength(1);
    expect(log.e2eeErrors[0]).toBeInstanceOf(Error);
    expect(workers).toHaveLength(1);
    manager.endCall('ended');
    expect(workers[0]!.terminated).toBe(true);
  });
});
