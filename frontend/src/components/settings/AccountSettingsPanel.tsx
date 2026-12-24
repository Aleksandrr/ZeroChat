/**
 * Account settings panel (RULES.md §1.11: extracted from SettingsDialog,
 * итерация #56).
 *
 * Профиль + «опасная зона»: удаление аккаунта (аудит приватности P0-1,
 * GDPR Art. 17 / 152-ФЗ ст. 9). Подтверждение паролем в AlertDialog,
 * после серверного каскада — локальный полный логаут.
 */

import { Loader2, Trash2, User } from 'lucide-react';
import { useState } from 'react';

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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import { t } from '@/i18n';
import { requestAccountDeletion } from '@/services/account';

export interface AccountSettingsPanelProps {
  /** Локальный полный логаут (Signal-состояние, токены, кросс-табы). */
  onFullLogout: () => Promise<void>;
}

export function AccountSettingsPanel({ onFullLogout }: AccountSettingsPanelProps) {
  const { user } = useAuth();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [password, setPassword] = useState('');

  /**
   * Серверный каскад (профиль, устройства, ключи, приватные чаты,
   * медиа, сессии) + локальный полный логаут. Локальные E2EE-копии
   * сообщений остаются в IndexedDB — при желании пользователь чистит
   * их в Хранилище ДО удаления.
   */
  const handleDeleteAccount = async () => {
    if (!password) return;
    setIsDeleting(true);
    try {
      await requestAccountDeletion(password);
      setShowDeleteConfirm(false);
      await onFullLogout();
      toast.success(t('settings.account.deleted'));
    } catch (err) {
      console.error('[AccountSettingsPanel] delete account failed:', err);
      toast.error(t('settings.account.deleteFailed'), err instanceof Error ? err.message : undefined);
    } finally {
      setIsDeleting(false);
      setPassword('');
    }
  };

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold">{t('settings.account.title')}</h3>
      <div className="p-3 rounded-md border border-border">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-full bg-secondary flex items-center justify-center shrink-0"><User className="w-6 h-6 text-secondary-foreground" /></div>
          <div className="flex-1 min-w-0">
            <h3 className="font-medium text-sm">{t('settings.account.yourProfile')}</h3>
            <p className="text-xs text-muted-foreground truncate">{user?.username ?? ""}</p>
          </div>
        </div>
      </div>

      {/* Опасная зона: удаление аккаунта (privacy P0-1) */}
      <div className="flex items-center justify-between p-3 rounded-md border border-destructive/30 bg-destructive/5">
        <div className="flex items-center gap-3 flex-1 min-w-0 pr-4">
          <div className="w-8 h-8 rounded-full bg-destructive/10 flex items-center justify-center shrink-0"><Trash2 className="w-4 h-4 text-destructive" /></div>
          <div className="min-w-0">
            <h4 className="text-sm font-medium">{t('settings.account.deleteTitle')}</h4>
            <p className="text-xs text-muted-foreground">{t('settings.account.deleteDescription')}</p>
          </div>
        </div>
        <Button
          variant="destructive"
          size="sm"
          className="shrink-0"
          onClick={() => setShowDeleteConfirm(true)}
        >
          {t('settings.account.deleteButton')}
        </Button>
      </div>

      {/* Подтверждение паролем */}
      <AlertDialog
        open={showDeleteConfirm}
        onOpenChange={(open) => {
          setShowDeleteConfirm(open);
          if (!open) setPassword('');
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>{t('settings.account.deleteConfirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('settings.account.deleteConfirmDescription')}
          </AlertDialogDescription>
          <div className="space-y-2 mt-3">
            <Label htmlFor="delete-account-password">{t('settings.account.deleteConfirmPassword')}</Label>
            <Input
              id="delete-account-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={isDeleting}
              placeholder="••••••••"
            />
          </div>
          <AlertDialogFooter className="mt-4">
            <AlertDialogCancel disabled={isDeleting}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (password) void handleDeleteAccount();
              }}
              disabled={isDeleting || password.length === 0}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeleting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {t('settings.account.deleteConfirmButton')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
