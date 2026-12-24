/**
 * GroupEditDialog — modern messenger-style dialog for editing a group's
 * name, avatar URL, and description. Mirrors the UX patterns from
 * Signal (compact centered dialog), WhatsApp (inline avatar + name +
 * description with character counters), and Telegram (clean footer with
 * Cancel/Save).
 *
 * Dispatches `chat.update` via the command bus. The receiver side
 * (`useChatWebSocket` `case 'chat.update'`) already handles the
 * broadcast event — this component only needs to fire the command and
 * apply an optimistic update to local state.
 *
 * Mobile-aware: on phones it goes fullscreen (`inset-0`), on desktop
 * it's a centered modal (`sm:max-w-md`).
 */

import { Check, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { AvatarField } from '@/components/profile/AvatarField';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { useChat } from '@/contexts/ChatContext';
import { useWebSocketContext } from '@/contexts/WebSocketContext';
import { useIsMobile } from '@/hooks/use-mobile';
import { t } from '@/i18n';
import type { GroupInfo } from '@/types';

interface GroupEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chatId: string;
  groupInfo: GroupInfo;
  onSaved?: () => void;
}

const NAME_MAX = 100;
const DESCRIPTION_MAX = 500;

export function GroupEditDialog({
  open,
  onOpenChange,
  chatId,
  groupInfo,
  onSaved,
}: GroupEditDialogProps) {
  const isMobile = useIsMobile();
  const { commandBus } = useWebSocketContext();
  const { updateChat } = useChat();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  // Avatar system: local draft — null = cleared, string = new data-URI,
  // undefined = untouched.
  const [avatar, setAvatar] = useState<string | null | undefined>(undefined);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync local state from groupInfo every time the dialog opens.
  useEffect(() => {
    if (open) {
      setName(groupInfo.name || '');
      setDescription(groupInfo.description || '');
      setAvatar(undefined);
      setError(null);
    }
  }, [open, groupInfo]);

  const trimmedName = name.trim();
  const trimmedDescription = description.trim();
  const effectiveAvatar = avatar !== undefined ? avatar : (groupInfo.avatar || null);

  const nameChanged = trimmedName !== (groupInfo.name || '');
  const descriptionChanged = trimmedDescription !== (groupInfo.description || '');
  const avatarChanged = avatar !== undefined && avatar !== (groupInfo.avatar || null);

  const hasChanges = nameChanged || descriptionChanged || avatarChanged;
  const canSave = hasChanges && trimmedName.length > 0 && !isSaving;

  const handleSave = async () => {
    if (!commandBus) {
      setError(t('dialogs.groupEdit.noConnection'));
      return;
    }
    if (!trimmedName) {
      setError(t('dialogs.groupEdit.nameRequired'));
      return;
    }

    setIsSaving(true);
    setError(null);
    try {
      const updates: Record<string, string> = {};
      if (nameChanged) updates.name = trimmedName;
      if (descriptionChanged) updates.description = trimmedDescription;
      // Avatar system: '' clears the group avatar server-side.
      if (avatarChanged) updates.avatar = avatar ?? '';

      if (Object.keys(updates).length > 0) {
        await commandBus.sendCommand(
          'chat.update',
          { chatId, updates },
          { encrypt: false },
        );

        // Optimistic update of the sidebar Chat list (name/avatar only —
        // description lives in ChatMetadata and is updated separately by
        // the chat.update event handler in useChatWebSocket).
        updateChat(chatId, {
          ...(nameChanged && { name: trimmedName }),
          ...(avatarChanged && { avatar: avatar ?? undefined }),
        });
      }

      toast.success(t('dialogs.groupEdit.updated'));
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      console.error('[GroupEditDialog] Failed to save group:', err);
      const message = err instanceof Error ? err.message : t('dialogs.groupEdit.saveFailed');
      setError(message);
      toast.error(t('dialogs.groupEdit.updateFailed'), message);
    } finally {
      setIsSaving(false);
    }
  };

  const handleClose = () => {
    if (isSaving) return;
    onOpenChange(false);
  };

  const avatarInitial = (name || groupInfo.name || '?').charAt(0).toUpperCase() || '?';

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      {/* План 005 D2/D4: форма → lg:max-w-md; мобильный полноэкранный
          паттерн — CSS (max-md:); showCloseButton — структурное решение JS */}
      <DialogContent
        className="max-lg:inset-0 max-lg:h-full max-lg:max-w-none max-lg:translate-x-0 max-lg:translate-y-0 max-lg:rounded-none lg:max-w-md"
        showCloseButton={!isMobile}
      >
        <DialogHeader>
          <DialogTitle>{t('dialogs.groupEdit.title')}</DialogTitle>
          <DialogDescription>
            {t('dialogs.groupEdit.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {/* Avatar upload (avatar system) */}
          <AvatarField
            value={effectiveAvatar}
            fallback={
              <span className="bg-primary/10 text-primary text-2xl font-semibold flex h-full w-full items-center justify-center">
                {avatarInitial}
              </span>
            }
            alt={trimmedName || groupInfo.name || 'Group avatar'}
            onChange={setAvatar}
            disabled={isSaving}
            className="h-20 w-20 ring-2 ring-border"
          />

          {/* Group name */}
          <FormField
            htmlFor="group-name"
            label={
              <>
                {t('dialogs.groupEdit.nameLabel')}
                <span className="text-destructive ml-0.5" aria-hidden="true">*</span>
              </>
            }
            hint={
              <div className="flex justify-between">
                <span>{t('dialogs.groupEdit.required')}</span>
                <span>
                  {name.length} / {NAME_MAX}
                </span>
              </div>
            }
          >
            <Input
              id="group-name"
              value={name}
              onChange={(e) => setName(e.target.value.slice(0, NAME_MAX))}
              placeholder={t('dialogs.groupEdit.namePlaceholder')}
              maxLength={NAME_MAX}
              disabled={isSaving}
              aria-required="true"
              // eslint-disable-next-line jsx-a11y/no-autofocus -- диалог правки: фокус на поле названия при открытии (модальное окно перехватывает фокус)
              autoFocus
            />
          </FormField>

          {/* Description */}
          <FormField
            htmlFor="group-description"
            label={t('dialogs.groupEdit.descriptionLabel')}
            hint={
              <div className="flex justify-end">
                <span>
                  {description.length} / {DESCRIPTION_MAX}
                </span>
              </div>
            }
          >
            <Textarea
              id="group-description"
              value={description}
              onChange={(e) => setDescription(e.target.value.slice(0, DESCRIPTION_MAX))}
              placeholder={t('dialogs.groupEdit.descriptionPlaceholder')}
              rows={3}
              maxLength={DESCRIPTION_MAX}
              disabled={isSaving}
              className="resize-none"
            />
          </FormField>

          {/* Error */}
          {error && (
            <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-md">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={handleClose}
            disabled={isSaving}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={!canSave}
          >
            {isSaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {isSaving ? t('dialogs.groupEdit.saving') : (
              <>
                <Check className="h-4 w-4" aria-hidden="true" />
                {t('common.save')}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
