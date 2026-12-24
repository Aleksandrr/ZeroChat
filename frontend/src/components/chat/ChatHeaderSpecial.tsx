/**
 * Special chat header branches: Saved Messages (favorites) and the
 * ZeroChat system chat. Extracted from ChatHeader.tsx (RULES.md §1.11).
 */

import { ArrowLeft, Bell, Info, MoreVertical, Search, Star, Trash2 } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/i18n';

import { ConfirmAlertDialog, type ConfirmDialogState } from './chat-header-parts';

export interface SpecialHeaderProps {
  isMobile: boolean;
  onBack?: (() => void) | undefined;
  confirmDialog: ConfirmDialogState;
  setConfirmDialog: Dispatch<SetStateAction<ConfirmDialogState>>;
  onClearChat: () => void;
  chatId: string;
  onOpenDeleteDialog?: ((chatId: string) => void) | undefined;
}

export function FavoritesChatHeader({
  isMobile,
  onBack,
  confirmDialog,
  setConfirmDialog,
  onClearChat,
  chatId,
  onOpenDeleteDialog,
}: SpecialHeaderProps) {
  const handleClearChat = onClearChat;
  return (
      <>
      <header className="h-14 border-b flex items-center justify-between px-4 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        {/* Левая часть: кнопка назад (мобильные) + аватар и информация */}
        <div className="flex items-center gap-3">
          {isMobile && onBack && (
            <Button
              variant="ghost"
              size="default"
              onClick={onBack}
              className="text-muted-foreground p-2"
            >
              <ArrowLeft className="h-6 w-6" />
            </Button>
          )}
          <div className="h-10 w-10 rounded-full bg-warning/10 flex items-center justify-center">
            <Star className="h-5 w-5 text-warning" />
          </div>

          <div className="flex flex-col">
            <span className="font-medium text-sm">{t('userMenu.favorites')}</span>
            <span className="text-xs text-muted-foreground">
              {t('chat.favorites.subtitle')}
            </span>
          </div>
        </div>

        {/* Правая часть: действия */}
        <div className="flex items-center gap-1">
          {/* Кнопка поиска */}
          <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label={t('access.search')}>
            <Search className="h-5 w-5" aria-hidden="true" />
          </Button>

          {/* Меню действий - упрощенное для избранного */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label={t('access.chatActions')}>
                <MoreVertical className="h-5 w-5" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem>
                <Info className="w-4 h-4" />
                {t('chat.menu.info')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setConfirmDialog({
                open: true,
                title: t('dialogs.clearHistory.title'),
                description: t('dialogs.clearHistory.description'),
                onConfirm: () => { void handleClearChat(); },
              })}>
                <Trash2 className="w-4 h-4" />
                {t('chat.menu.clearHistory')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => onOpenDeleteDialog?.(chatId)}
                className="text-destructive focus:text-destructive"
              >
                <Trash2 className="w-4 h-4" />
                {t('chat.menu.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          
        </div>
      </header>
      <ConfirmAlertDialog
        confirmDialog={confirmDialog}
        setConfirmDialog={setConfirmDialog}
      />
    </>
  );
}

export function SystemChatHeader({
  isMobile,
  onBack,
  confirmDialog,
  setConfirmDialog,
  onClearChat,
}: SpecialHeaderProps) {
  const handleClearChat = onClearChat;
  return (
      <>
      <header className="h-14 border-b flex items-center justify-between px-4 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        {/* Левая часть: кнопка назад (мобильные) + аватар и информация */}
        <div className="flex items-center gap-3">
          {isMobile && onBack && (
            <Button
              variant="ghost"
              size="default"
              onClick={onBack}
              className="text-muted-foreground p-2"
            >
              <ArrowLeft className="h-6 w-6" />
            </Button>
          )}
          <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
            <Bell className="h-5 w-5 text-primary" />
          </div>

          <div className="flex flex-col">
            <span className="font-medium text-sm">ZeroChat</span>
            <span className="text-xs text-muted-foreground">
              {t('chat.system.subtitle')}
            </span>
          </div>
        </div>

        {/* Правая часть: действия */}
        <div className="flex items-center gap-1">
          {/* Меню действий */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label={t('access.chatActions')}>
                <MoreVertical className="h-5 w-5" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem>
                <Info className="w-4 h-4" />
                {t('chat.menu.infoChat')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setConfirmDialog({
                open: true,
                title: t('dialogs.clearHistory.title'),
                description: t('dialogs.clearHistory.description'),
                onConfirm: () => { void handleClearChat(); },
              })}>
                <Trash2 className="w-4 h-4" />
                {t('chat.menu.clearHistory')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      <ConfirmAlertDialog
        confirmDialog={confirmDialog}
        setConfirmDialog={setConfirmDialog}
      />
    </>
  );
}
