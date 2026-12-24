// frontend/src/components/settings/NotificationsSettingsPanel.tsx
import { BellOff, BellRing, Check as CheckIcon, Loader2, MoonStar, ShieldCheck, Volume2, VolumeX } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/toast';
import { useChat } from '@/contexts';
import { useNow } from '@/hooks/use-chat-mute';
import type { StringKey } from '@/i18n';
import { t } from '@/i18n';
import {
  getNotificationPermission,
  isChatEffectivelyMuted,
  type PermissionState,
  requestNotificationPermission,
} from '@/services/notifications';
import { NOTIFICATION_SOUNDS, playNotificationSound } from '@/services/notifications';
import { type NotificationSoundName,useNotificationSettingsStore } from '@/stores/notification-settings-store';
import type { UserSettings } from '@/types';

/**
 * Панель «Уведомления» — глобальные настройки поведения уведомлений.
 * Источник правды — notification-settings-store; легаси
 * UserSettings.notifications/sound зеркалируются для обратной совместимости.
 */

interface NotificationsSettingsPanelProps {
  /** Легаси-настройки (ui-store) — зеркалим master/sound */
  settings: UserSettings;
  onSettingsChange: (settings: UserSettings) => void;
}

// ==================== Toggle-примитив (в стиле SettingsDialog) ====================

function ToggleSwitch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  const trackClass = checked ? 'bg-primary' : 'bg-muted';
  const knobClass = checked ? 'left-5 bg-primary-foreground' : 'left-0.5 bg-muted-foreground';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`w-10 h-5.5 rounded-full transition-colors relative shrink-0 ${trackClass}`}
    >
      <span className={`absolute top-0.5 w-4.5 h-4.5 rounded-full shadow transition-transform ${knobClass}`} />
    </button>
  );
}

function SettingsRow({
  icon,
  title,
  description,
  checked,
  onChange,
  disabled = false,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className={`flex items-center justify-between p-3 rounded-md border border-border ${disabled ? 'opacity-50' : ''}`}>
      <div className="flex items-center gap-3 flex-1 min-w-0 pr-4">
        <div className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center shrink-0 text-secondary-foreground">
          {icon}
        </div>
        <div className="min-w-0">
          <Label className="text-sm font-medium block cursor-pointer">{title}</Label>
          <p className="text-xs text-muted-foreground truncate">{description}</p>
        </div>
      </div>
      <ToggleSwitch checked={checked} onChange={onChange} label={title} />
    </div>
  );
}

// ==================== Разрешение браузера ====================

function PermissionCard() {
  const [permission, setPermission] = useState<PermissionState>(() => getNotificationPermission());
  const [requesting, setRequesting] = useState(false);

  const handleRequest = async () => {
    setRequesting(true);
    try {
      const result = await requestNotificationPermission();
      setPermission(result);
      if (result === 'granted') {
        toast.success(t('notifSettings.grantedToast'));
      } else if (result === 'denied') {
        toast.error(t('notifSettings.deniedToast'));
      }
    } finally {
      setRequesting(false);
    }
  };

  const cardClass = permission === 'granted'
    ? 'border-success/30 bg-success/10'
    : permission === 'denied'
      ? 'border-destructive/30 bg-destructive/5'
      : 'border-border';

  return (
    <div className={`flex items-center justify-between gap-3 p-3 rounded-md border ${cardClass}`}>
      <div className="flex items-center gap-3 flex-1 min-w-0">
        <div className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
          permission === 'granted' ? 'bg-success/10 text-success' : 'bg-secondary text-secondary-foreground'
        }`}>
          {permission === 'granted' ? <ShieldCheck className="w-4 h-4" /> : <BellRing className="w-4 h-4" />}
        </div>
        <div className="min-w-0">
          <h4 className="text-sm font-medium">{t('notifSettings.permission.title')}</h4>
          <p className="text-xs text-muted-foreground">
            {permission === 'granted' && t('notifSettings.permission.granted')}
            {permission === 'denied' && t('notifSettings.permission.denied')}
            {permission === 'default' && t('notifSettings.permission.default')}
            {permission === 'unsupported' && t('notifSettings.permission.unsupported')}
          </p>
        </div>
      </div>
      {permission === 'default' && (
        <Button variant="outline" size="sm" className="shrink-0" onClick={() => void handleRequest()} disabled={requesting}>
          {requesting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          {t('notifSettings.permission.allow')}
        </Button>
      )}
    </div>
  );
}

// ==================== «Не беспокоить» ====================

// Опции DND: словарные ключи (§6.4; паттерн file-send-modes батча 5).
const DND_OPTIONS: { value: 'off' | '1h' | '8h' | 'morning'; labelKey: StringKey }[] = [
  { value: 'off', labelKey: 'mute.option.off' },
  { value: '1h', labelKey: 'mute.option.hour' },
  { value: '8h', labelKey: 'mute.option.hours8' },
  { value: 'morning', labelKey: 'mute.option.morning' },
];

function nextMorningTimestamp(now: number): number {
  const d = new Date(now);
  const morning = new Date(d);
  morning.setHours(8, 0, 0, 0);
  if (morning.getTime() <= now) {
    morning.setDate(morning.getDate() + 1);
  }
  return morning.getTime();
}

function DndSection() {
  const global = useNotificationSettingsStore((s) => s.global);
  const updateGlobal = useNotificationSettingsStore((s) => s.updateGlobal);
  const now = useNow(30_000);

  const active = global.dndUntil !== null && global.dndUntil > now;

  const setDnd = (value: 'off' | '1h' | '8h' | 'morning') => {
    const until = value === 'off'
      ? null
      : value === '1h'
        ? now + 3600_000
        : value === '8h'
          ? now + 8 * 3600_000
          : nextMorningTimestamp(now);
    updateGlobal({ dndUntil: until });
  };

  const remainingMs = active ? global.dndUntil! - now : 0;
  // Остаток времени — словарные форматы mute.remaining (§6.2: единый
  // формат длительностей с остальным приложением).
  const remainingLabel = active
    ? remainingMs > 3600_000
      ? t('mute.remaining.hours', { count: Math.round(remainingMs / 3600_000) })
      : t('mute.remaining.minutes', { count: Math.max(1, Math.round(remainingMs / 60000)) })
    : null;

  return (
    <div className="p-3 rounded-md border border-border">
      <div className="flex items-center gap-3 mb-3">
        <div className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center shrink-0 text-secondary-foreground">
          <MoonStar className="w-4 h-4" />
        </div>
        <div className="flex-1 min-w-0">
          <h4 className="text-sm font-medium">{t('notifSettings.dnd.title')}</h4>
          <p className="text-xs text-muted-foreground">
            {active
              ? t('notifSettings.dnd.active', { time: remainingLabel ?? '' })
              : t('notifSettings.dnd.inactive')}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {DND_OPTIONS.map((opt) => {
          // Активная кнопка: когда DND включён — любая длительность;
          // когда выключен — кнопка «Выкл»
          const isActive = active
            ? opt.value !== 'off'
            : opt.value === 'off';
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => setDnd(opt.value)}
              className={`min-h-11 lg:min-h-10 px-3 text-xs rounded-md border transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
                isActive ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-muted/50 text-muted-foreground'
              }`}
            >
              {t(opt.labelKey)}
            </button>
          );
        })}
        {active && (
          <button
            type="button"
            onClick={() => setDnd('off')}
            className="min-h-11 lg:min-h-10 px-3 text-xs rounded-md border border-border hover:bg-muted/50 text-muted-foreground transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {t('notifSettings.dnd.offNow')}
          </button>
        )}
      </div>
    </div>
  );
}

// ==================== Замученные чаты ====================

function MutedChatsSection() {
  const { chats, unmuteChat } = useChat();
  const now = useNow(30_000);
  const muted = chats.filter(c => isChatEffectivelyMuted(c, now));

  if (muted.length === 0) return null;

  return (
    <div className="p-3 rounded-md border border-border">
      <div className="flex items-center gap-3 mb-2">
        <div className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center shrink-0 text-secondary-foreground">
          <BellOff className="w-4 h-4" />
        </div>
        <div className="min-w-0">
          <h4 className="text-sm font-medium">{t('notifSettings.mutedChats.title', { count: muted.length })}</h4>
          <p className="text-xs text-muted-foreground">{t('notifSettings.mutedChats.description')}</p>
        </div>
      </div>
      <div className="space-y-1">
        {muted.slice(0, 10).map((chat) => {
          const untilMs = chat.mutedUntil
            ? new Date(chat.mutedUntil).getTime()
            : null;
          const forever = untilMs === null || Number.isNaN(untilMs);
          const remaining = !forever && untilMs - now > 0 ? untilMs - now : 0;
          const label = forever
            ? t('notifSettings.mutedChats.forever')
            : remaining > 3600_000
              ? t('notifSettings.mutedChats.remaining', { time: t('mute.remaining.hours', { count: Math.round(remaining / 3600_000) }) })
              : t('notifSettings.mutedChats.remaining', { time: t('mute.remaining.minutes', { count: Math.max(1, Math.round(remaining / 60000)) }) });
          const chatName = chat.type === 'group' || chat.isGroup
            ? chat.name
            : chat.participants.find(p => p.id !== chat.createdById)?.displayName ?? chat.name ?? t('notifSettings.mutedChats.fallbackName');
          return (
            <div key={chat.id} className="flex items-center justify-between gap-2 py-1.5 px-2 rounded-md hover:bg-muted/30">
              <div className="min-w-0 flex-1">
                <p className="text-sm truncate">{chatName}</p>
                <p className="text-xs text-muted-foreground">{label}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0 text-primary"
                onClick={() => {
                  void unmuteChat(chat.id).catch(() => toast.error(t('notifSettings.mutedChats.enableFailed')));
                }}
              >
                {t('chatNotifications.enable')}
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ==================== Главная панель ====================

export function NotificationsSettingsPanel({ settings, onSettingsChange }: NotificationsSettingsPanelProps) {
  const global = useNotificationSettingsStore((s) => s.global);
  const updateGlobal = useNotificationSettingsStore((s) => s.updateGlobal);

  // Зеркалим master/sound в легаси UserSettings (обратная совместимость)
  const setMaster = (v: boolean) => {
    updateGlobal({ master: v });
    onSettingsChange({ ...settings, notifications: v });
  };
  const setSound = (v: boolean) => {
    updateGlobal({ sound: v });
    onSettingsChange({ ...settings, sound: v });
  };

  const handleTest = () => {
    playNotificationSound(global.soundName);
    void import('@/services/notifications').then((m) => {
      m.showTestNotification(global.soundName);
    });
  };

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold">{t('notifSettings.title')}</h3>
      <div className="space-y-2">
        {/* Мастер-выключатель */}
        <SettingsRow
          icon={<BellRing className="w-4 h-4" />}
          title={t('notifSettings.title')}
          description={t('notifSettings.master.description')}
          checked={global.master}
          onChange={setMaster}
        />

        {global.master && (
          <>
            <PermissionCard />

            <SettingsRow
              icon={<Volume2 className="w-4 h-4" />}
              title={t('notifSettings.sound.title')}
              description={t('notifSettings.sound.description')}
              checked={global.sound}
              onChange={setSound}
            />

            {/* Выбор звука */}
            {global.sound && (
              <div className="p-3 rounded-md border border-border">
                <div className="flex items-center justify-between mb-2">
                  <div className="min-w-0">
                    <h4 className="text-sm font-medium">{t('notifSettings.melody.title')}</h4>
                    <p className="text-xs text-muted-foreground">{t('notifSettings.melody.description')}</p>
                  </div>
                  <Button variant="outline" size="sm" className="shrink-0" onClick={handleTest}>
                    <Volume2 className="w-4 h-4" />
                    {t('notifSettings.melody.test')}
                  </Button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {(Object.keys(NOTIFICATION_SOUNDS) as NotificationSoundName[]).map((name) => {
                    const isSelected = global.soundName === name;
                    return (
                      <button
                        key={name}
                        type="button"
                        onClick={() => {
                          updateGlobal({ soundName: name });
                          playNotificationSound(name);
                        }}
                        className={`flex items-center justify-center gap-1.5 min-h-11 lg:min-h-10 px-2 text-xs rounded-md border transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
                          isSelected ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border hover:bg-muted/50 text-muted-foreground'
                        }`}
                      >
                        {isSelected && <CheckIcon className="w-3.5 h-3.5" />}
                        {NOTIFICATION_SOUNDS[name].label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <SettingsRow
              icon={<VolumeX className="w-4 h-4" />}
              title={t('notifSettings.previews.title')}
              description={t('notifSettings.previews.description')}
              checked={global.previews}
              onChange={(v) => updateGlobal({ previews: v })}
            />

            <SettingsRow
              icon={<BellRing className="w-4 h-4" />}
              title={t('notifSettings.dm.title')}
              description={t('notifSettings.dm.description')}
              checked={global.dm}
              onChange={(v) => updateGlobal({ dm: v })}
            />

            <SettingsRow
              icon={<BellRing className="w-4 h-4" />}
              title={t('notifSettings.groups.title')}
              description={t('notifSettings.groups.description')}
              checked={global.groups}
              onChange={(v) => updateGlobal({ groups: v })}
            />

            <SettingsRow
              icon={<VolumeX className="w-4 h-4" />}
              title={t('notifSettings.vibration.title')}
              description={t('notifSettings.vibration.description')}
              checked={global.vibration}
              onChange={(v) => updateGlobal({ vibration: v })}
            />

            <DndSection />
            <MutedChatsSection />
          </>
        )}
      </div>
    </div>
  );
}
