/**
 * Small shared parts of the chat header: the typing indicator and the
 * shared confirm-dialog instance. Extracted from ChatHeader.tsx
 * (RULES.md §1.11).
 */

import type { Dispatch, SetStateAction } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { t } from '@/i18n';

export interface ConfirmDialogState {
  open: boolean;
  title: string;
  description: string;
  onConfirm: () => void | Promise<void>;
}

export function TypingIndicator() {
  return (
    <span className="inline-flex items-center gap-1">
      <span className="relative overflow-hidden">
        <span className="inline">{t('chat.typing')}</span>
        <span 
          className="absolute inset-0 -translate-x-full animate-[shimmer_1.5s_infinite] bg-gradient-to-r from-transparent via-white/20 to-transparent"
          style={{ width: '100%' }}
        />
      </span>
      <span className="inline-flex gap-0.5">
        <span className="w-1 h-1 rounded-full bg-current animate-bounce" style={{ animationDelay: '0ms' }} />
        <span className="w-1 h-1 rounded-full bg-current animate-bounce" style={{ animationDelay: '150ms' }} />
        <span className="w-1 h-1 rounded-full bg-current animate-bounce" style={{ animationDelay: '300ms' }} />
      </span>
    </span>
  );
}


// Helper component that renders the shared AlertDialog instance. Rendered
// at the bottom of every ChatHeader return path (favorites / system / main)
// so the dialog can be triggered from any branch.
export function ConfirmAlertDialog({
  confirmDialog,
  setConfirmDialog,
}: {
  confirmDialog: { open: boolean; title: string; description: string; onConfirm: () => void | Promise<void> };
  setConfirmDialog: Dispatch<SetStateAction<{ open: boolean; title: string; description: string; onConfirm: () => void | Promise<void> }>>;
}) {
  return (
    <AlertDialog
      open={confirmDialog.open}
      onOpenChange={(open) => setConfirmDialog(prev => ({ ...prev, open }))}
    >
      <AlertDialogContent>
        <AlertDialogTitle>{confirmDialog.title}</AlertDialogTitle>
        <AlertDialogDescription>{confirmDialog.description}</AlertDialogDescription>
        <AlertDialogFooter className="mt-4">
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              const fn = confirmDialog.onConfirm;
              setConfirmDialog(prev => ({ ...prev, open: false }));
              void fn();
            }}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {t('common.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
