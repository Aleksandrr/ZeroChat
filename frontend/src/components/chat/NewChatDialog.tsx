import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2, Search, Users } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useChat } from '@/contexts';
import { t } from '@/i18n';
import { type UserSearchInput,userSearchSchema } from '@/lib/validation';
import { useSearchUsers } from '@/queries';
import type { UserSearchResult } from '@/types';

import { GroupChatCreateDialog } from './GroupChatCreateDialog';

interface NewChatDialogProps {
  onChatCreated: (chatId: string) => void;
  children?: React.ReactNode;
}

export function NewChatDialog({ onChatCreated, children }: NewChatDialogProps) {
  const { openVirtualChat, chats } = useChat();
  const [open, setOpen] = useState(false);
  const [creating] = useState<string | null>(null);

  // Form setup with React Hook Form
  const {
    register,
    watch,
    reset,
    formState: { errors },
  } = useForm<UserSearchInput>({
    resolver: zodResolver(userSearchSchema),
    defaultValues: {
      query: '',
    },
  });

  const searchQuery = watch('query');

  // Use TanStack Query for search - only search when query has at least 2 chars
  const { data: searchResults = [], isLoading: searchLoading } = useSearchUsers(
    searchQuery && searchQuery.length >= 2 ? searchQuery : ''
  );

    // Create or open chat with user
    const handleCreateChat = (user: UserSearchResult) => {
      setOpen(false);
      reset({ query: '' });
      
      const existingChat = chats.find(chat =>
        chat.type === 'private' &&
        chat.participants.some(p => p.id === user.id)
      );
      
      if (existingChat) {
        onChatCreated(existingChat.id);
      } else {
        openVirtualChat({
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          avatar: user.avatar,
        });
        const virtualChatId = `virtual-${user.id}`;
        onChatCreated(virtualChatId);
      }
    };

  const handleOpenChange = (isOpen: boolean) => {
    setOpen(isOpen);
    if (!isOpen) {
      reset({ query: '' });
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogTrigger asChild>
          {children || (
            <Button>
              <Search className="w-4 h-4" />
              {t('dialogs.newChat.title')}
            </Button>
          )}
        </DialogTrigger>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('dialogs.newChat.title')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('dialogs.newChat.description')}
            </DialogDescription>
          </DialogHeader>

          {/* Кнопка создания группы */}
          <GroupChatCreateDialog
            onGroupCreated={(chatId) => {
              setOpen(false);
              reset({ query: '' });
              onChatCreated(chatId);
            }}
          >
            <Button variant="outline" className="w-full justify-start mb-3">
              <Users className="w-4 h-4" />
              {t('dialogs.newChat.createGroup')}
            </Button>
          </GroupChatCreateDialog>

          <div className="relative my-3">
            <div className="absolute inset-0 border-t" />
          </div>

          {/* Поиск */}
        <FormField htmlFor="new-chat-query" label={t('dialogs.searchByName')} error={errors.query?.message}>
          <div className="relative">
            <Input
              id="new-chat-query"
              {...register('query')}
              placeholder={t('dialogs.searchByName')}
              aria-invalid={!!errors.query}
            />
            {searchLoading && (
              <div className="absolute right-3 top-1/2 -translate-y-1/2" role="status" aria-live="polite">
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />
                <span className="sr-only">{t('common.loading')}</span>
              </div>
            )}
          </div>
        </FormField>

        {/* Результаты поиска */}
        <div className="max-h-64 overflow-y-auto space-y-2">
          {searchResults.length === 0 && searchQuery && searchQuery.length >= 2 && !searchLoading && (
            <p className="text-center text-muted-foreground py-4">
              {t('dialogs.noUsers')}
            </p>
          )}

          {searchResults.map((user) => (
            <button
              key={user.id}
              type="button"
              className="flex w-full items-center gap-3 p-3 hover:bg-accent rounded-lg cursor-pointer transition-colors text-left focus-visible:outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              onClick={() => void handleCreateChat(user)}
              aria-label={t('contacts.openChatWith', { name: user.displayName || user.username })}
            >
              <Avatar className="h-10 w-10" aria-hidden="true">
                <AvatarImage src={user.avatar} alt="" />
                <AvatarFallback>
                  {user.username[0]?.toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <span className="flex-1 min-w-0">
                <span className="font-medium truncate block">{user.username}</span>
                {user.displayName && (
                  <span className="text-sm text-muted-foreground truncate block">
                    {user.displayName}
                  </span>
                )}
              </span>
              {creating === user.id ? (
                <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
              ) : (
                <span className="inline-flex items-center justify-center rounded-md bg-secondary text-secondary-foreground h-9 px-4 text-sm font-medium shrink-0">
                  {t('dialogs.newChat.write')}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Пустой стейт */}
        {(!searchQuery || searchQuery.length < 2) && (
          <p className="text-center text-muted-foreground py-4 text-sm">
            {t('validation.search.min')}
          </p>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}
