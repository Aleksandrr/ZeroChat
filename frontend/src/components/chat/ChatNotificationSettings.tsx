// frontend/src/components/chat/ChatNotificationSettings.tsx
import { BellOff, BellRing, Volume2, VolumeX } from 'lucide-react';

import { Label } from '@/components/ui/label';
import { type MuteDuration,useChatNotificationControls } from '@/hooks/chat/useChatNotificationControls';
import type { StringKey } from '@/i18n';
import { t } from '@/i18n';
import { type Chat } from '@/types';

/**
 * Секция «Уведомления» в информации о чате (GroupChatInfo / карточка чата).
 * Полный mute — серверный (per-user); «без звука» — локальный per-device.
 */

// Опции мьюта: словарные ключи вместо сырых строк (§6.4; паттерн
// file-send-modes из батча 5 — типизированный Record без кастов).
const MUTE_OPTIONS: { value: MuteDuration; labelKey: StringKey }[] = [
  { value: '1h', labelKey: 'mute.option.hour' },
  { value: '8h', labelKey: 'mute.option.hours8' },
  { value: '2d', labelKey: 'mute.option.days2' },
  { value: 'forever', labelKey: 'mute.option.forever' },
];

export function ChatNotificationSettings({ chat }: { chat: Chat }) {
  const {
    isMuted,
    mutedForever,
    remainingLabel,
    soundOverride,
    soundEnabled,
    mute,
    unmute,
    setSoundOverride,
  } = useChatNotificationControls(chat);

  return (
    <div className="space-y-3">
      {/* Статус */}
      <div className="flex items-center gap-3">
        <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
          isMuted ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary'
        }`}>
          {isMuted ? <BellOff className="w-4.5 h-4.5" /> : <BellRing className="w-4.5 h-4.5" />}
        </div>
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {isMuted ? t('chatNotifications.disabled') : t('chatNotifications.enabled')}
          </p>
          <p className="text-xs text-muted-foreground">
            {isMuted
              ? mutedForever
                ? t('chatNotifications.mutedForever')
                : t('chatNotifications.remaining', { time: remainingLabel ?? '—' })
              : soundEnabled
                ? t('chatNotifications.withSound')
                : t('chatNotifications.noSound')}
          </p>
        </div>
      </div>

      {/* Включить/выключить */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!isMuted}
          onClick={() => void unmute()}
          className={`flex-1 min-w-35 min-h-11 lg:min-h-10 px-3 py-2 text-sm rounded-md border transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
            !isMuted
              ? 'border-primary bg-primary/10 text-primary font-medium'
              : 'border-border hover:bg-muted/50 text-muted-foreground'
          } disabled:cursor-default`}
        >
          <BellRing className="w-4 h-4 inline mr-1.5 -mt-0.5" />
          {t('chatNotifications.enable')}
        </button>
        {MUTE_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => void mute(opt.value)}
            className="flex-1 min-w-20 min-h-11 lg:min-h-10 px-3 py-2 text-sm rounded-md border border-border hover:bg-muted/50 text-muted-foreground transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {t(opt.labelKey)}
          </button>
        ))}
      </div>

      {/* Звук для этого чата: на мобайле чипы переносятся под текст —
          подзаголовок «Как в общих настройках» не теснится и не усекается
          (находка VLM #49; D4: стилевая адаптивность — CSS, не JS) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-3 rounded-md border border-border">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center shrink-0 text-secondary-foreground">
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </div>
          <div className="min-w-0">
            <Label className="text-sm font-medium block">{t('chatNotifications.soundTitle')}</Label>
            <p className="text-xs text-muted-foreground">
              {soundOverride === null
                ? t('chatNotifications.soundInherit')
                : soundOverride
                  ? t('chatNotifications.soundAlways')
                  : t('chatNotifications.soundNever')}
            </p>
          </div>
        </div>
        <div className="flex gap-2 lg:shrink-0">
          <button
            type="button"
            onClick={() => setSoundOverride(soundOverride === null ? true : null)}
            className={`flex-1 lg:flex-none min-h-11 lg:min-h-10 px-2.5 text-xs rounded-md border transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
              soundOverride === true ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-muted/50 text-muted-foreground'
            }`}
          >
            {t('chatNotifications.soundOn')}
          </button>
          <button
            type="button"
            onClick={() => setSoundOverride(soundOverride === false ? null : false)}
            className={`flex-1 lg:flex-none min-h-11 lg:min-h-10 px-2.5 text-xs rounded-md border transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
              soundOverride === false ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-muted/50 text-muted-foreground'
            }`}
          >
            {t('chatNotifications.noSound')}
          </button>
        </div>
      </div>
    </div>
  );
}
