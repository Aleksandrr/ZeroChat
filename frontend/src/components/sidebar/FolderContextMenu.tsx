/**
 * FolderContextMenu - Lightweight right-click context menu for a folder
 * button in FolderRail.
 *
 * Provides two actions:
 * - "Переименовать" (Rename) — opens a small inline dialog (input +
 *   Сохранить) right here, without the full FolderManagementDialog
 *   (plan 006 phase A, UX stub closure). Persists via useChat()
 *   `folder.update` (server + command_event echo → IndexedDB).
 * - "Удалить" (Delete) — calls `deleteFolderFromDb` to remove the folder
 *   locally; the parent (`FolderRail`) is responsible for any server
 *   sync via `useChat().deleteFolder` if needed.
 *
 * Closes on outside-click, Escape, or after an action is performed.
 * Position is clamped to the viewport.
 */
import { Pencil, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useChat } from '@/contexts/ChatContext';
import { t } from '@/i18n';
import type { StoredFolder } from '@/lib/messages/db';
import { deleteFolderFromDb } from '@/lib/messages/db';

const FOLDER_NAME_MAX = 50; // mirrors the folder.update zod schema

interface FolderContextMenuProps {
  folder: StoredFolder;
  x: number;
  y: number;
  onClose: () => void;
  onDeleted: () => void;
}

export function FolderContextMenu({
  folder,
  x,
  y,
  onClose,
  onDeleted,
}: FolderContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const { updateFolder } = useChat();

  // Close on outside-click or Escape
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [onClose]);

  // Inline rename dialog (plan 006 phase A): a lightweight input dialog
  // instead of forwarding to the full FolderManagementDialog.
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState(folder.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [isRenaming, setIsRenaming] = useState(false);

  // Focus the rename input when the dialog opens. Programmatic focus
  // instead of the autoFocus prop (jsx-a11y/no-autofocus).
  useEffect(() => {
    if (renameOpen) renameInputRef.current?.focus();
  }, [renameOpen]);

  const handleRename = () => {
    setRenameValue(folder.name);
    setRenameError(null);
    setRenameOpen(true);
  };

  const handleRenameConfirm = async () => {
    const name = renameValue.trim();
    if (!name) {
      setRenameError(t('folders.renameEmpty'));
      return;
    }
    if (name.length > FOLDER_NAME_MAX) {
      setRenameError(t('folders.renameTooLong', { max: FOLDER_NAME_MAX }));
      return;
    }
    if (name === folder.name) {
      setRenameOpen(false);
      onClose();
      return;
    }
    setIsRenaming(true);
    try {
      await updateFolder(folder.id, { name });
      setRenameOpen(false);
      onClose();
      // The command_event echo persists to IndexedDB; nudge FolderRail to
      // reload immediately instead of waiting for its 5s poll.
      window.dispatchEvent(new Event('zerochat:folders-updated'));
    } catch (error) {
      console.error('[FolderContextMenu] rename failed:', error);
      setRenameError(error instanceof Error ? error.message : t('folders.renameFailed'));
    } finally {
      setIsRenaming(false);
    }
  };

  // ConfirmDialog вместо window.confirm(): нативный confirm блокирует
  // поток и не поддаётся стилизации/локализации
  const [confirmDelete, setConfirmDelete] = useState(false);

  const handleDelete = () => {
    setConfirmDelete(true);
  };

  const handleDeleteConfirmed = async () => {
    try {
      await deleteFolderFromDb(folder.id);
      onDeleted();
    } catch (e) {
      console.error('[FolderContextMenu] delete failed:', e);
    }
    onClose();
  };

  // Clamp to viewport so the menu never overflows the right/bottom edge.
  const MENU_WIDTH = 200;
  const MENU_HEIGHT = 100;
  const left = Math.min(x, window.innerWidth - MENU_WIDTH);
  const top = Math.min(y, window.innerHeight - MENU_HEIGHT);

  return (
    <>
      <div
        ref={ref}
        className="fixed z-50 min-w-40 py-1 bg-popover border rounded-md shadow-md text-popover-foreground"
        style={{ left, top }}
        role="menu"
      >
        <button
          type="button"
          onClick={handleRename}
          className="w-full flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-accent text-left"
          role="menuitem"
        >
          <Pencil className="h-4 w-4" />
          <span>{t('folders.rename')}</span>
        </button>
        <button
          type="button"
          onClick={() => void handleDelete()}
          className="w-full flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-accent text-left text-destructive"
          role="menuitem"
        >
          <Trash2 className="h-4 w-4" />
          <span>{t('common.delete')}</span>
        </button>
      </div>

      {/* Inline rename — лёгкий диалог вместо полного management-диалога */}
      <Dialog
        open={renameOpen}
        onOpenChange={(open) => {
          setRenameOpen(open);
          if (!open) onClose();
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('folders.renameTitle')}</DialogTitle>
          </DialogHeader>
          <Input
            ref={renameInputRef}
            value={renameValue}
            onChange={(e) => {
              setRenameValue(e.target.value);
              setRenameError(null);
            }}
            placeholder={t('folders.namePlaceholder')}
            maxLength={FOLDER_NAME_MAX}
            aria-label={t('folders.nameLabel')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleRenameConfirm();
            }}
          />
          {renameError && (
            <p className="text-sm text-destructive" role="alert">
              {renameError}
            </p>
          )}
          <DialogFooter className="mt-2 gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setRenameOpen(false);
                onClose();
              }}
              disabled={isRenaming}
            >
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void handleRenameConfirm()} disabled={isRenaming}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={(open) => {
          setConfirmDelete(open);
          if (!open) onClose();
        }}
        title={t('folders.deleteTitle')}
        description={t('folders.deleteConfirm', { name: folder.name })}
        confirmLabel={t('common.delete')}
        onConfirm={handleDeleteConfirmed}
      />
    </>
  );
}
