/**
 * Inline delete-confirmation card inside a message bubble.
 * Extracted from MessageBubble.tsx (RULES.md §1.11, iteration #56).
 *
 * Two modes:
 *  - own message: «Удалить сообщение?» + «удалить для всех» checkbox;
 *  - moderation (someone else's message): «Удалить сообщение участника?»,
 *    always for everyone (moderators cannot delete «just for me»).
 */

import { Button } from '@/components/ui/button';
import { t } from '@/i18n';

export interface MessageDeleteConfirmProps {
  isOwn: boolean;
  deleteForEveryone: boolean;
  setDeleteForEveryone: (v: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

export function MessageDeleteConfirm({
  isOwn,
  deleteForEveryone,
  setDeleteForEveryone,
  onCancel,
  onConfirm,
}: MessageDeleteConfirmProps) {
  return (
    <div className="mt-2 p-3 rounded-md border border-destructive/30 bg-destructive/10">
      <p className="text-sm font-medium mb-2">
        {isOwn ? t('message.deleteTitle') : t('message.deleteModerationTitle')}
      </p>
      {isOwn && (
        <label className="flex items-center gap-2 text-sm mb-2">
          <input
            type="checkbox"
            checked={deleteForEveryone}
            onChange={(e) => setDeleteForEveryone(e.target.checked)}
          />
          {t('message.deleteForEveryone')}
        </label>
      )}
      <div className="flex gap-2 justify-end">
        <Button variant="ghost" size="sm" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button variant="destructive" size="sm" onClick={onConfirm}>{t('common.delete')}</Button>
      </div>
    </div>
  );
}
