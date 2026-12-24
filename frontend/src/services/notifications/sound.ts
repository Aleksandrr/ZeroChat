/**
 * Звук уведомления (feature: notifications/mutes).
 *
 * Синтез через WebAudio вместо аудиофайлов:
 *  - ноль сетевых запросов и бинарных ассетов (работает офлайн, не ломает
 *    CSP asset-src);
 *  - несколько мелодий на выбор (NOTIFICATION_SOUNDS) — двух-/трёхтоновые
 *    «дзиньки» по ~0.35с;
 *  - AudioContext создаётся лениво и переиспользуется; политика автовоспроизведения
 *    может держать его в 'suspended' до первого жеста пользователя —
 *    playNotificationSound сам пытается резюмить контекст (мягко, без
 *    необработанных промисов), поэтому звук гарантированно появляется после
 *    первого взаимодействия, а до этого молча пропускается.
 */

import { t } from '@/i18n';

/** Имя мелодии уведомления (ключ реестра NOTIFICATION_SOUNDS). */
export type NotificationSoundName = keyof typeof NOTIFICATION_SOUNDS;

interface SoundDefinition {
  /** Человекочитаемая метка для UI. */
  label: string;
  /** Тоны [частота, Гц]: играются последовательно с небольшим перекрытием. */
  tones: number[];
}

/**
 * Реестр мелодий. Порядок ключей = порядок в UI-сетке настроек.
 */
export const NOTIFICATION_SOUNDS = {
  classic: { label: t('notifications.sound.classic'), tones: [880, 1174.66] },
  soft: { label: t('notifications.sound.soft'), tones: [587.33, 880] },
  rising: { label: t('notifications.sound.rising'), tones: [523.25, 659.25, 783.99] },
} as const satisfies Record<string, SoundDefinition>;

let audioContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext;
  if (typeof Ctor !== 'function') return null;
  if (!audioContext) {
    try {
      audioContext = new Ctor();
    } catch {
      return null;
    }
  }
  return audioContext;
}

/** Разблокировать звук после пользовательского жеста (клик по тумблеру). */
export function unlockNotificationSound(): void {
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }
}

function playTone(ctx: AudioContext, frequency: number, startAt: number, duration: number): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = frequency;

  // Плавная атака/затухание, чтобы не было щелчка
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(0.12, startAt + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.05);
}

/**
 * Проиграть звук уведомления. Полностью безопасен в любом окружении:
 * все ошибки (нет WebAudio, suspended-контекст) молча проглатываются.
 *
 * @param name мелодия из NOTIFICATION_SOUNDS (по умолчанию — classic)
 */
export function playNotificationSound(name: NotificationSoundName = 'classic'): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      // Автоплей-политика: пробуем разбудить — если жест уже был, звук
      // сыграет сразу; если нет — этот вызов тихо пропускается.
      void ctx.resume().then(() => playNotificationSound(name)).catch(() => undefined);
      return;
    }
    if (ctx.state !== 'running') return;

    const tones = NOTIFICATION_SOUNDS[name]?.tones ?? NOTIFICATION_SOUNDS.classic.tones;
    const t = ctx.currentTime;
    tones.forEach((frequency, index) => {
      playTone(ctx, frequency, t + index * 0.18, 0.15);
    });
  } catch {
    // Звук — чистый UX-декоратор: никогда не должен ломать обработку сообщения
  }
}

/** Тестовый хук: сбросить закешированный AudioContext. */
export function resetNotificationSoundContext(): void {
  audioContext = null;
}
