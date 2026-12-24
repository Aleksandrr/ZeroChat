import { zodResolver } from '@hookform/resolvers/zod';
import {
  Check as CheckIcon,
  Loader2,
  LogOut,
  Shield as ShieldIcon
} from 'lucide-react';
import { useTheme as useNextTheme } from 'next-themes';
import { useEffect,useState } from 'react';
import { useForm } from 'react-hook-form';

import { DeviceList } from '@/components/devices';
import { BackupCodesPanel } from '@/components/settings/BackupCodesPanel';
import { FolderManagementDialog } from '@/components/settings/FolderManagementDialog';
import { SafetyNumbersPanel } from '@/components/settings/SafetyNumbersPanel';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { toast } from '@/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import { useDevices } from '@/hooks/use-devices';
import { t } from '@/i18n';
import { API_BASE_URL } from '@/lib/config/urls';
import * as signal from '@/lib/signal';
import { type SettingsInput,settingsSchema } from '@/lib/validation';
import { getAccessToken } from '@/services/auth';
import { requestNotificationPermission, unlockNotificationSound } from '@/services/notifications';
import { userService } from '@/services/user';
import { useNotificationSettingsStore } from '@/stores/notification-settings-store';
import type { ThemeMode, UserSettings } from '@/types';

import { AccountSettingsPanel } from './AccountSettingsPanel';
import { NotificationsSettingsPanel } from './NotificationsSettingsPanel';
import { PrivacyPolicyDialog } from './PrivacyPolicyDialog';
import { SessionsPanel } from './SessionsPanel';
import { CustomDialog } from './SettingsCustomDialog';
import { navItems, themeOptions } from './SettingsNav';
import { StorageSettingsPanel } from './StorageSettingsPanel';

// API base URL — mirrors services/auth/api.ts (already includes /api prefix)

export type SettingsTab = 'appearance' | 'notifications' | 'storage' | 'privacy' | 'account' | 'security' | 'devices' | 'folders';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: UserSettings;
  onSettingsChange: (settings: UserSettings) => void;
  onDeviceDelete?: () => void;
  /** С какой вкладки открыть диалог (например, 'storage' из плашки). */
  initialTab?: SettingsTab;
}

export function SettingsDialog({
  open,
  onOpenChange,
  settings,
  onSettingsChange,
  onDeviceDelete,
  initialTab = 'appearance'
}: SettingsDialogProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const { resolvedTheme, setTheme: setNextTheme } = useNextTheme();
  const { handleFullLogout, updateUser } = useAuth();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [showLogoutAllConfirm, setShowLogoutAllConfirm] = useState(false);

   // Form setup with React Hook Form
   const {
     watch,
     setValue,
     reset,
   } = useForm<SettingsInput>({
    resolver: zodResolver(settingsSchema),
    defaultValues: {
      theme: settings.theme,
      notifications: settings.notifications,
      sound: settings.sound,
      showOnlineStatus: settings.showOnlineStatus,
      readReceipts: settings.readReceipts,
      autoSaveMedia: settings.autoSaveMedia,
    },
  });

   // Watch form values
   const formTheme = watch('theme');
   const formShowOnlineStatus = watch('showOnlineStatus');
   const formReadReceipts = watch('readReceipts');

  // Sync form with props when dialog opens
  useEffect(() => {
    if (open) {
      reset({
        theme: settings.theme,
        notifications: settings.notifications,
        sound: settings.sound,
        showOnlineStatus: settings.showOnlineStatus,
        readReceipts: settings.readReceipts,
        autoSaveMedia: settings.autoSaveMedia,
      });
      // Notifications/mutes feature: держим рантайм-стор уведомлений в sync
      // с легаси UserSettings при открытии диалога.
      useNotificationSettingsStore.getState().syncFromUserSettings(settings);
    }
  }, [open, settings, reset]);

  // Handle settings change with form
  const updateSettings = (key: keyof SettingsInput, value: unknown) => {
    setValue(key, value as SettingsInput[keyof SettingsInput], { shouldDirty: true });
    onSettingsChange({
      ...settings,
      [key]: value,
    });

    // Sync theme with next-themes when theme changes
    if (key === 'theme') {
      setNextTheme(value as ThemeMode);
    }

    // Notifications/mutes feature: клик по тумблеру — это пользовательский
    // жест, поэтому ЗДЕСЬ (и только здесь) легитимно запрашивать разрешение
    // ОС и резюмить AudioContext (иначе звук в моб. браузерах молчит).
    if (key === 'notifications' && value === true) {
      void requestNotificationPermission();
    }
    if (key === 'sound' && value === true) {
      unlockNotificationSound();
    }

    // Privacy (feature: privacy): the two server-enforced flags persist
    // via PATCH /users/me — optimistic local update, revert + toast on
    // failure. Without this the toggles only ever wrote localStorage,
    // so the server-side enforcement never saw the user's choice.
    if (key === 'showOnlineStatus' || key === 'readReceipts') {
      const previous = settings[key];
      void userService
        .updateProfile({ [key]: value as boolean })
        .then((updated) => {
          // Keep the auth-context user in sync (hydration, other tabs).
          updateUser({ [key]: updated[key] });
        })
        .catch(() => {
          setValue(key, previous, { shouldDirty: true });
          onSettingsChange({ ...settings, [key]: previous });
          toast.error(t('settings.privacy.updateFailed'));
        });
    }
  };

  // Use the devices hook for device management
  const {
    devices,
    currentDeviceId,
    isLoading: devicesLoading,
    loadDevices,
    removeDeviceById,
    renameDevice,
  } = useDevices({ autoLoad: false });

  // Reset to the requested tab when dialog opens
  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    }
  }, [open, initialTab]);

   // Load devices when opening devices tab
   useEffect(() => {
     if (activeTab === 'devices' && open) {
       void loadDevices();
     }
   }, [activeTab, open, loadDevices]);

  const handleDeleteDevice = async (deviceId: string) => {
    try {
      await removeDeviceById(deviceId);

      // Clear local Signal data associated with the removed device
      if (signal.isSignalInitialized()) {
        const deviceIdNum = parseInt(deviceId, 10);
        if (!isNaN(deviceIdNum)) {
          await signal.unlinkDevice(deviceIdNum);
        }
      }

      if (onDeviceDelete) {
        onDeviceDelete();
      }
    } catch (error) {
      console.error('Failed to delete device:', error);
      toast.error(t('settings.devices.deleteFailed'));
    }
  };

  const handleRenameDevice = async (deviceId: string, newName: string) => {
    try {
      await renameDevice(deviceId, newName);
    } catch (error) {
      console.error('Failed to rename device:', error);
      throw error;
    }
  };

  /**
   * Выйти из всех устройств: DELETE /api/auth/sessions (revoke all refresh
   * tokens for this user) followed by local handleFullLogout (clears Signal
   * state, access tokens, and broadcasts logout to other tabs).
   */
  const handleLogoutAllDevices = async () => {
    setShowLogoutAllConfirm(false);
    setIsLoggingOut(true);
    try {
      const token = getAccessToken();
      const response = await fetch(`${API_BASE_URL}/auth/sessions`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: 'include',
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error((err as { message?: string })?.message || `HTTP ${response.status}`);
      }
      await handleFullLogout();
      toast.success(t('settings.logoutAll.success'));
    } catch (err) {
      console.error('[SettingsDialog] logoutAllDevices failed:', err);
      toast.error(t('settings.logoutAll.failed'), err instanceof Error ? err.message : undefined);
    } finally {
      setIsLoggingOut(false);
    }
  };

  // Toggle button styles
  const getToggleClass = (enabled: boolean) => {
    if (enabled) {
      return 'bg-primary';
    }
    return 'bg-muted';
  };

  const getToggleKnobClass = (enabled: boolean) => {
    if (enabled) {
      return 'left-5 bg-primary-foreground';
    }
    return 'left-0.5 bg-muted-foreground';
  };

      const isDark = resolvedTheme === 'dark';
  const iconBgLight = 'bg-muted';
  const iconBgSelected = isDark ? 'bg-primary/20' : 'bg-primary/10';
  const iconTextSelected = 'text-primary';
  const iconTextDefault = 'text-muted-foreground';
  const itemSelectedBg = isDark ? 'bg-primary/20' : 'bg-primary/10';

  const renderContent = () => {
    switch (activeTab) {
      case 'appearance':
        return (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold">{t('settings.appearance.title')}</h3>
            <RadioGroup value={formTheme} onValueChange={(v) => updateSettings('theme', v as ThemeMode)} className="space-y-2">
              {themeOptions.map((opt) => {
                const isSelected = formTheme === opt.value;

                return (
                  <label
                    key={opt.value}
                    htmlFor={`t-${opt.value}`}
                    className={`flex items-center gap-3 p-3 rounded-md border cursor-pointer transition-colors has-[:focus-visible]:outline-none has-[:focus-visible]:border-ring has-[:focus-visible]:ring-ring/50 has-[:focus-visible]:ring-[3px] ${isSelected ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted/50'}`}
                  >
                    <RadioGroupItem value={opt.value} id={`t-${opt.value}`} className="sr-only" />
                    <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${isSelected ? iconBgSelected : iconBgLight}`}>
                      <span className={isSelected ? iconTextSelected : iconTextDefault}>{opt.icon}</span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className="cursor-pointer text-sm font-medium block">{opt.label}</span>
                      <p className="text-xs text-muted-foreground truncate">{opt.description}</p>
                    </div>
                    {isSelected && <CheckIcon className={`w-4 h-4 ${iconTextSelected} shrink-0`} />}
                  </label>
                );
              })}
            </RadioGroup>
          </div>
        );
      case 'notifications':
        return (
          <NotificationsSettingsPanel settings={settings} onSettingsChange={onSettingsChange} />
        );
      case 'storage':
        return <StorageSettingsPanel />;
      case 'privacy':
        return (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold">{t('settings.privacy.title')}</h3>
            <div className="space-y-2">
              <div className="flex items-center justify-between p-3 rounded-md border border-border">
                <div className="flex-1 min-w-0 pr-4">
                  <Label className="text-sm font-medium block">{t('settings.privacy.onlineStatus')}</Label>
                  <p className="text-xs text-muted-foreground truncate">{t('settings.privacy.onlineStatusDescription')}</p>
                </div>
                <button onClick={() => updateSettings('showOnlineStatus', !formShowOnlineStatus)} className={`w-10 h-5.5 rounded-full transition-colors relative shrink-0 ${getToggleClass(formShowOnlineStatus)}`}>
                  <span className={`absolute top-0.5 w-4.5 h-4.5 rounded-full shadow transition-transform ${getToggleKnobClass(formShowOnlineStatus)}`} />
                </button>
              </div>
              <div className="flex items-center justify-between p-3 rounded-md border border-border">
                <div className="flex-1 min-w-0 pr-4">
                  <Label className="text-sm font-medium block">{t('settings.privacy.readReceipts')}</Label>
                  <p className="text-xs text-muted-foreground truncate">{t('settings.privacy.readReceiptsDescription')}</p>
                </div>
                <button onClick={() => updateSettings('readReceipts', !formReadReceipts)} className={`w-10 h-5.5 rounded-full transition-colors relative shrink-0 ${getToggleClass(formReadReceipts)}`}>
                  <span className={`absolute top-0.5 w-4.5 h-4.5 rounded-full shadow transition-transform ${getToggleKnobClass(formReadReceipts)}`} />
                </button>
              </div>

              {/* P0-3: политика конфиденциальности в продукте (аудит §2.4) */}
              <PrivacyPolicyDialog />
            </div>
          </div>
        );
      case 'account':
        return <AccountSettingsPanel onFullLogout={handleFullLogout} />;
      case 'security':
        return (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold">{t('settings.security.title')}</h3>
            <div className="space-y-2">
              {/* P0-1: одноразовые резервные коды — вместо заглушки «2FA (скоро)» */}
              <BackupCodesPanel />
              {/* P1-4: панель активных сессий — вместо заглушки opacity-50
                  (бэкенд GET/DELETE /auth/sessions был готов раньше UI) */}
              <SessionsPanel />
              <div className="flex items-center justify-between p-3 rounded-md border border-success/30 bg-success/10">
                <div className="flex items-center gap-3 flex-1 min-w-0 pr-4">
                  <div className="w-8 h-8 rounded-full bg-success/15 flex items-center justify-center shrink-0"><ShieldIcon className="w-4 h-4 text-success" /></div>
                  <div className="min-w-0"><h4 className="text-sm font-medium">E2E {t('settings.security.encryption')}</h4><p className="text-xs text-muted-foreground truncate">{t('settings.security.e2eDescription')}</p></div>
                </div>
                <span className="text-sm text-success font-medium shrink-0">{t('settings.security.enabled')}</span>
              </div>

              {/* Safety Numbers — contact verification (Signal-style safety number per contact) */}
              <div className="p-3 rounded-md border border-border">
                <div className="mb-3">
                  <h4 className="text-sm font-medium">{t('settings.security.contactsVerification')}</h4>
                  <p className="text-xs text-muted-foreground">
                    {t('settings.security.contactsVerificationDescription')}
                  </p>
                </div>
                <SafetyNumbersPanel />
              </div>
              {/* Выйти из всех устройств — security: revokes ALL refresh tokens (incl. current session) */}
              <div className="flex items-center justify-between p-3 rounded-md border border-destructive/30 bg-destructive/5">
                <div className="flex items-center gap-3 flex-1 min-w-0 pr-4">
                  <div className="w-8 h-8 rounded-full bg-destructive/10 flex items-center justify-center shrink-0"><LogOut className="w-4 h-4 text-destructive" /></div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-medium">{t('settings.security.logoutAll')}</h4>
                    <p className="text-xs text-muted-foreground truncate">{t('settings.security.logoutAllDescription')}</p>
                  </div>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  className="shrink-0"
                  onClick={() => setShowLogoutAllConfirm(true)}
                  disabled={isLoggingOut}
                >
                  {isLoggingOut ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
                  {t('settings.security.logout')}
                </Button>
              </div>
            </div>
          </div>
        );
       case 'devices':
         return (
           <div className="space-y-4">
             <DeviceList
               devices={devices}
               currentDeviceId={currentDeviceId || ''}
               onRemoveDevice={handleDeleteDevice}
               onRenameDevice={handleRenameDevice}
               onRefresh={loadDevices}
               isLoading={devicesLoading}
             />
           </div>
         );
       case 'folders':
         return (
           <div className="space-y-4">
             <FolderManagementDialog
               open={activeTab === 'folders'}
               onOpenChange={(open) => {
                 if (!open) setActiveTab('appearance');
               }}
             />
           </div>
         );
    }
  };

  return (
    <CustomDialog open={open} onOpenChange={onOpenChange}>
      <div className="flex flex-col h-full">
        <div className="px-5 py-3 border-b shrink-0">
          <h2 className="text-lg font-semibold">{t('settings.title')}</h2>
          <p className="text-sm text-muted-foreground mt-0.5">{t('settings.subtitle')}</p>
        </div>

        {/* План 005 D4: адаптивность навигации — CSS (lg: = 768, согласован с useIsMobile),
            подписи: <640 скрыты (иконки), ≥640 видны */}
        <div className="flex flex-col lg:flex-row flex-1 overflow-hidden">
          <div className="flex w-full gap-1 overflow-x-auto border-b p-4 pb-2 lg:block lg:w-60 lg:shrink-0 lg:gap-0 lg:space-y-1 lg:overflow-visible lg:border-r lg:border-b-0 lg:pb-4">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`flex shrink-0 items-center gap-2 px-3 py-2.5 lg:w-full lg:justify-start text-sm rounded-md transition-colors ${activeTab === item.id ? itemSelectedBg : 'hover:bg-muted/30 text-muted-foreground/80'}`}
              >
                <item.icon className={`w-4 h-4 ${activeTab === item.id ? iconTextSelected : iconTextDefault}`} />
                <span className={`truncate hidden sm:inline ${activeTab === item.id ? 'font-medium' : ''}`}>{item.label}</span>
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto min-w-0 px-4 py-3 lg:px-6 lg:py-4">
            {renderContent()}
          </div>
        </div>
      </div>

      {/* Выйти из всех устройств — подтверждение */}
      <AlertDialog open={showLogoutAllConfirm} onOpenChange={setShowLogoutAllConfirm}>
        <AlertDialogContent>
          <AlertDialogTitle>{t('settings.logoutAllConfirm.title')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('settings.logoutAllConfirm.description')}
          </AlertDialogDescription>
          <AlertDialogFooter className="mt-4">
            <AlertDialogCancel disabled={isLoggingOut}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault(); // keep dialog open until handler closes it
                void handleLogoutAllDevices();
              }}
              disabled={isLoggingOut}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isLoggingOut && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {t('settings.logoutAllConfirm.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </CustomDialog>
  );
}
