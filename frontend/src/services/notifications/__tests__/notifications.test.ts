/**
 * Тесты сервиса уведомлений (feature: notifications/mutes).
 *
 * Покрывают:
 *  - логику мьютов isChatMuted (навсегда / до времени / истёк / отсутствует);
 *  - каскад решений notifyForIncomingMessage: enabled → мьют → разрешение → дедуп;
 *  - приватность превью (showPreviews);
 *  - клик по уведомлению: focus + window-событие навигации на чат;
 *  - звук только при включённой настройке.
 *
 * Web Notification API в jsdom нет — заменяется стабом-классом.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---- Моки (hoisted, потому что vi.mock поднимается над импортами) ----

const soundMock = vi.hoisted(() => ({
  playNotificationSound: vi.fn(),
  unlockNotificationSound: vi.fn(),
  // Реестр мелодий нужен notification-settings-store (импортирует его из
  // sound.ts) — в мок попадает та же структура, что в реальном модуле.
  NOTIFICATION_SOUNDS: {
    classic: { label: 'Классика', tones: [880, 1174.66] },
    soft: { label: 'Мягкий', tones: [587.33, 880] },
    rising: { label: 'Нарастающий', tones: [523.25, 659.25, 783.99] },
  } as const,
}));
vi.mock('../sound', () => soundMock);

const permissionMock = vi.hoisted(() => ({
  isNotificationSupported: vi.fn(() => true),
  getNotificationPermission: vi.fn<() => string>(() => 'granted'),
  requestNotificationPermission: vi.fn(async () => 'granted' as const),
}));
vi.mock('../permission', () => permissionMock);

const dbMock = vi.hoisted(() => ({
  getChatMetadata: vi.fn<() => Promise<unknown>>(async () => undefined),
}));
vi.mock('@/lib/messages/db', () => dbMock);

import { useNotificationSettingsStore } from '@/stores/notification-settings-store';

import {
  __resetNotificationDedupForTests,
  isChatMuted,
  NOTIFICATION_OPEN_CHAT_EVENT,
  notifyForIncomingMessage,
} from '../notifications';

// ---- Стаб Web Notification API ----

class NotificationStub {
  static instances: NotificationStub[] = [];
  static permission = 'granted';

  title: string;
  options: Record<string, unknown>;
  closed = false;
  private listeners = new Map<string, ((event: Event) => void)[]>();

  constructor(title: string, options?: Record<string, unknown>) {
    this.title = title;
    this.options = options ?? {};
    NotificationStub.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  /** Тестовый триггер клика по системному уведомлению. */
  trigger(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new Event(type));
    }
  }

  close(): void {
    this.closed = true;
  }
}

const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => undefined);

const BASE_PARAMS = {
  chatId: 'chat-1',
  senderName: 'Алиса',
  preview: 'Привет, это тестовое сообщение',
  messageType: 'TEXT' as const,
};

function setSettings(overrides: { enabled?: boolean; sound?: boolean; showPreviews?: boolean }): void {
  const { global } = useNotificationSettingsStore.getState();
  useNotificationSettingsStore.setState({
    global: {
      ...global,
      master: overrides.enabled ?? true,
      sound: overrides.sound ?? false,
      previews: overrides.showPreviews ?? true,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  NotificationStub.instances = [];
  window.localStorage.clear();
  useNotificationSettingsStore.setState((state) => ({
    global: { ...state.global, master: true, sound: false, previews: true, dndUntil: null, dm: true, groups: true },
  }));
  __resetNotificationDedupForTests();
  dbMock.getChatMetadata.mockResolvedValue(undefined);
  permissionMock.getNotificationPermission.mockReturnValue('granted');
  vi.stubGlobal('Notification', NotificationStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('isChatMuted', () => {
  it('возвращает false без мьюта', () => {
    expect(isChatMuted(undefined)).toBe(false);
    expect(isChatMuted(null)).toBe(false);
    expect(isChatMuted({ isMuted: false, mutedUntil: null })).toBe(false);
  });

  it('мьют «навсегда» (mutedUntil = null) активен', () => {
    expect(isChatMuted({ isMuted: true, mutedUntil: null })).toBe(true);
  });

  it('мьют «до времени»: будущий активен, истёкший — нет', () => {
    const now = 1_000_000;
    expect(isChatMuted({ isMuted: true, mutedUntil: now + 60_000 }, now)).toBe(true);
    expect(isChatMuted({ isMuted: true, mutedUntil: now - 1 }, now)).toBe(false);
    expect(isChatMuted({ isMuted: true, mutedUntil: now }, now)).toBe(false); // ровно сейчас = истёк
  });
});

describe('notifyForIncomingMessage', () => {
  it('не показывает уведомление при выключенном master-тумблере', async () => {
    setSettings({ enabled: false });
    await notifyForIncomingMessage(BASE_PARAMS);
    expect(NotificationStub.instances).toHaveLength(0);
  });

  it('не показывает уведомление для активного чата', async () => {
    await notifyForIncomingMessage({ ...BASE_PARAMS, isInActiveChat: true });
    expect(NotificationStub.instances).toHaveLength(0);
  });

  it('не показывает уведомление для замьюченного «навсегда» чата', async () => {
    dbMock.getChatMetadata.mockResolvedValue({ isMuted: true, mutedUntil: null });
    await notifyForIncomingMessage(BASE_PARAMS);
    expect(NotificationStub.instances).toHaveLength(0);
  });

  it('не показывает уведомление, пока действует мьют «до времени»', async () => {
    dbMock.getChatMetadata.mockResolvedValue({ isMuted: true, mutedUntil: Date.now() + 3_600_000 });
    await notifyForIncomingMessage(BASE_PARAMS);
    expect(NotificationStub.instances).toHaveLength(0);
  });

  it('показывает уведомление после истечения мьюта', async () => {
    dbMock.getChatMetadata.mockResolvedValue({ isMuted: true, mutedUntil: Date.now() - 1_000 });
    await notifyForIncomingMessage(BASE_PARAMS);
    expect(NotificationStub.instances).toHaveLength(1);
  });

  it('не показывает уведомление без разрешения ОС', async () => {
    permissionMock.getNotificationPermission.mockReturnValue('denied');
    await notifyForIncomingMessage(BASE_PARAMS);
    expect(NotificationStub.instances).toHaveLength(0);
  });

  it('создаёт уведомление с корректными заголовком, телом и тегом', async () => {
    await notifyForIncomingMessage(BASE_PARAMS);
    expect(NotificationStub.instances).toHaveLength(1);
    const n = NotificationStub.instances[0]!;
    expect(n.title).toBe('Алиса');
    expect(n.options['body']).toBe('Привет, это тестовое сообщение');
    expect(n.options['tag']).toBe('zerochat-chat-chat-1');
    expect(n.options['silent']).toBe(true);
  });

  it('обрезает длинное превью', async () => {
    await notifyForIncomingMessage({ ...BASE_PARAMS, preview: 'а'.repeat(200) });
    const body = NotificationStub.instances[0]!.options['body'] as string;
    expect(body.length).toBeLessThanOrEqual(81); // 80 + «…»
    expect(body.endsWith('…')).toBe(true);
  });

  it('прячет текст при showPreviews = false (приватность)', async () => {
    setSettings({ showPreviews: false });
    await notifyForIncomingMessage(BASE_PARAMS);
    expect(NotificationStub.instances[0]!.options['body']).toBe('Новое сообщение');
  });

  it('показывает тип вложения, когда текста нет', async () => {
    await notifyForIncomingMessage({ ...BASE_PARAMS, preview: undefined, messageType: 'IMAGE' });
    expect(NotificationStub.instances[0]!.options['body']).toBe('📷 Фото');
  });

  it('дедуплицирует уведомления одного чата внутри тихого периода', async () => {
    await notifyForIncomingMessage(BASE_PARAMS);
    await notifyForIncomingMessage({ ...BASE_PARAMS, preview: 'второе сообщение' });
    expect(NotificationStub.instances).toHaveLength(1);
    // А вот другой чат — не дедуплицируется первым
    await notifyForIncomingMessage({ ...BASE_PARAMS, chatId: 'chat-2' });
    expect(NotificationStub.instances).toHaveLength(2);
  });

  it('клик: фокусирует окно, диспатчит событие навигации и закрывает уведомление', async () => {
    const seen: { chatId: string }[] = [];
    const handler = (e: Event) => {
      seen.push((e as CustomEvent<{ chatId: string }>).detail);
    };
    window.addEventListener(NOTIFICATION_OPEN_CHAT_EVENT, handler);
    try {
      await notifyForIncomingMessage(BASE_PARAMS);
      NotificationStub.instances[0]!.trigger('click');
    } finally {
      window.removeEventListener(NOTIFICATION_OPEN_CHAT_EVENT, handler);
    }

    expect(focusSpy).toHaveBeenCalled();
    expect(seen).toEqual([{ chatId: 'chat-1' }]);
    expect(NotificationStub.instances[0]!.closed).toBe(true);
  });

  it('играет звук только при включённой настройке звука', async () => {
    setSettings({ sound: true });
    await notifyForIncomingMessage(BASE_PARAMS);
    expect(soundMock.playNotificationSound).toHaveBeenCalledTimes(1);
  });

  it('не играет звук при выключенной настройке', async () => {
    setSettings({ sound: false });
    await notifyForIncomingMessage(BASE_PARAMS);
    expect(soundMock.playNotificationSound).not.toHaveBeenCalled();
  });

  it('переживает отказ IndexedDB при чтении мьют-состояния', async () => {
    dbMock.getChatMetadata.mockRejectedValue(new Error('IDB unavailable'));
    await expect(notifyForIncomingMessage(BASE_PARAMS)).resolves.toBeUndefined();
    expect(NotificationStub.instances).toHaveLength(1);
  });
});

describe('notification-settings-store', () => {
  it('дефолты: всё включено, превью включены', () => {
    useNotificationSettingsStore.getState().reset();
    const { global } = useNotificationSettingsStore.getState();
    expect(global.master).toBe(true);
    expect(global.sound).toBe(true);
    expect(global.previews).toBe(true);
    expect(global.dndUntil).toBeNull();
  });

  it('updateGlobal обновляет global-секцию точечно', () => {
    useNotificationSettingsStore.getState().reset();
    useNotificationSettingsStore.getState().updateGlobal({ master: false });
    useNotificationSettingsStore.getState().updateGlobal({ previews: false });
    const { global } = useNotificationSettingsStore.getState();
    expect(global.master).toBe(false);
    expect(global.sound).toBe(true); // не затронуто (reset вернул дефолт)
    expect(global.previews).toBe(false);
  });

  it('per-chat оверрайды: set/clear с изоляцией чатов', () => {
    useNotificationSettingsStore.getState().setPerChat('chat-a', { sound: false });
    useNotificationSettingsStore.getState().setPerChat('chat-b', { sound: true });
    let perChat = useNotificationSettingsStore.getState().perChat;
    expect(perChat['chat-a']).toEqual({ sound: false });
    expect(perChat['chat-b']).toEqual({ sound: true });

    useNotificationSettingsStore.getState().clearPerChat('chat-a');
    perChat = useNotificationSettingsStore.getState().perChat;
    expect(perChat['chat-a']).toBeUndefined();
    expect(perChat['chat-b']).toEqual({ sound: true });
  });

  it('syncFromUserSettings зеркалит UserSettings в master/sound, не трогая previews', () => {
    useNotificationSettingsStore.getState().updateGlobal({ previews: false });
    useNotificationSettingsStore.getState().syncFromUserSettings({ notifications: false, sound: true });
    const { global } = useNotificationSettingsStore.getState();
    expect(global.master).toBe(false);
    expect(global.sound).toBe(true);
    expect(global.previews).toBe(false);
  });
});
