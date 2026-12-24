import { Loader2 } from 'lucide-react';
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
import { toast } from '@/components/ui/toast';
import { t } from '@/i18n';

interface DeleteChatDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chatId: string;
  isGroup: boolean;
  onDelete: (chatId: string, deleteMessages: boolean) => Promise<void>;
}

/**
 * DeleteChatDialog - модальное окно подтверждения удаления чата
 *
 * Используется в ChatLayout для удаления чата с подтверждением.
 * Централизует логику удаления и состояние загрузки.
 *
 * Директива 2026-09-23: удаление окончательное и двустороннее — чат,
 * вся история и вложения уходят у ВСЕХ участников (копия текста честно
 * об этом предупреждает). Ошибка удаления больше не проглатывается
 * молча (план 006, находка №4) — показываем тост и держим диалог
 * открытым, чтобы пользователь мог повторить попытку.
 */
export function DeleteChatDialog({ open, onOpenChange, chatId, isGroup, onDelete }: DeleteChatDialogProps) {
  const [isDeleting, setIsDeleting] = useState(false);

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      await onDelete(chatId, true); // deleteMessages = true
      onOpenChange(false);
    } catch (error) {
      console.error('Delete chat failed:', error);
      toast.error(
        t('dialogs.deleteChat.failed'),
        error instanceof Error ? error.message : undefined
      );
      // Диалог остаётся открытым — закрытие только по успеху, чтобы
      // неудачная попытка не выглядела успешным удалением.
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
          <AlertDialogTitle>{t('dialogs.deleteChat.title')}</AlertDialogTitle>
          <AlertDialogDescription>
            {isGroup
              ? t('dialogs.deleteChat.groupWarning')
              : t('dialogs.deleteChat.chatWarning')}
          </AlertDialogDescription>
          <AlertDialogFooter className="mt-4">
            <AlertDialogCancel disabled={isDeleting}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeleting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {isDeleting ? t('dialogs.deleting') : t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
    </AlertDialog>
  );
}
