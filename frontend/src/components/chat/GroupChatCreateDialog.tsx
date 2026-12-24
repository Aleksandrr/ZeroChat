import { zodResolver } from '@hookform/resolvers/zod';
import { Check,Loader2, Search, Users, X } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { AvatarField } from '@/components/profile/AvatarField';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useChat } from '@/contexts/ChatContext';
import { t } from '@/i18n';
import { useSearchUsers } from '@/queries';
import { createGroup } from '@/services/chat';
import type { HistoryAccess,UserSearchResult } from '@/types';

interface GroupChatCreateDialogProps {
  onGroupCreated: (chatId: string) => void;
  children?: React.ReactNode;
}

const groupFormSchema = z.object({
  name: z.string().min(1, t('dialogs.groupCreate.nameRequired')).max(100, t('dialogs.groupCreate.nameTooLong')),
  requireApproval: z.boolean(),
  historyAccess: z.enum(['ALL', 'FROM_NOW', 'NONE']),
});

type GroupFormData = z.infer<typeof groupFormSchema>;

export function GroupChatCreateDialog({ onGroupCreated, children }: GroupChatCreateDialogProps) {
  const { loadChats } = useChat();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<'setup' | 'participants'>('setup');
  const [isCreating, setIsCreating] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedParticipants, setSelectedParticipants] = useState<UserSearchResult[]>([]);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { errors },
  } = useForm<GroupFormData>({
    resolver: zodResolver(groupFormSchema),
    defaultValues: {
      name: '',
      requireApproval: false,
      historyAccess: 'ALL' as HistoryAccess,
    },
  });

  // Use TanStack Query for search
  const { data: searchResults = [], isLoading: searchLoading } = useSearchUsers(
    searchQuery && searchQuery.length >= 2 ? searchQuery : ''
  );

  const requireApproval = watch('requireApproval');
  const historyAccess = watch('historyAccess') as HistoryAccess;

  // Avatar system: group avatar draft (data-URI from AvatarField).
  const [groupAvatar, setGroupAvatar] = useState<string | null>(null);

  const handleAddParticipant = (user: UserSearchResult) => {
    if (!selectedParticipants.find(p => p.id === user.id)) {
      setSelectedParticipants([...selectedParticipants, user]);
    }
    setSearchQuery('');
  };

  const handleRemoveParticipant = (userId: string) => {
    setSelectedParticipants(selectedParticipants.filter(p => p.id !== userId));
  };

  const onSubmit = async (data: GroupFormData) => {
    if (selectedParticipants.length === 0) {
      return;
    }

    setIsCreating(true);
    try {
      const usernames = selectedParticipants.map(p => p.username);
      const result = await createGroup({
        name: data.name,
        participants: usernames,
        requireApproval: data.requireApproval,
        historyAccess: data.historyAccess,
        // Avatar system: '' would clear — send only when set.
        ...(groupAvatar ? { avatar: groupAvatar } : {}),
      });

      setOpen(false);
      reset();
      setSelectedParticipants([]);
      setGroupAvatar(null);
      setStep('setup');
      onGroupCreated(result.data.chatId);
      // Reload chats to update the sidebar
      await loadChats(true);
    } catch (error) {
      console.error('Failed to create group:', error);
    } finally {
      setIsCreating(false);
    }
  };

  const handleOpenChange = (isOpen: boolean) => {
    setOpen(isOpen);
    if (!isOpen) {
      reset();
      setSelectedParticipants([]);
      setGroupAvatar(null);
      setStep('setup');
    }
  };

  const handleNext = () => {
    const name = watch('name');
    if (name && name.length > 0) {
      setStep('participants');
    }
  };

  const handleBack = () => {
    setStep('setup');
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        {children || (
          <Button variant="ghost" className="w-full justify-start">
            <Users className="w-4 h-4" />
            {t('dialogs.newChat.createGroup')}
          </Button>
        )}
      </DialogTrigger>
      {/* План 005 D2/D4: форма → lg:max-w-md; мобильный полноэкранный
          паттерн — CSS (max-md:), без JS-тернарника (брейкпоинт 768 = md) */}
      <DialogContent className="max-lg:inset-0 max-lg:h-full max-lg:max-w-none max-lg:translate-x-0 max-lg:translate-y-0 max-lg:rounded-none lg:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {step === 'setup'
              ? t('dialogs.groupCreate.setupTitle')
              : t('dialogs.groupCreate.participantsTitle')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {step === 'setup'
              ? t('dialogs.groupCreate.setupDescription')
              : t('dialogs.groupCreate.participantsDescription')}
          </DialogDescription>
        </DialogHeader>

        {step === 'setup' ? (
          <form onSubmit={handleSubmit(handleNext)} className="space-y-4">
            {/* Аватар группы (avatar system) */}
            <AvatarField
              value={groupAvatar}
              fallback={
                <span className="bg-primary/10 text-primary text-2xl font-semibold flex h-full w-full items-center justify-center">
                  {(watch('name') || '?').charAt(0).toUpperCase()}
                </span>
              }
              alt={watch('name') || t('dialogs.groupCreate.setupTitle')}
              onChange={setGroupAvatar}
              disabled={isCreating}
              className="h-20 w-20"
            />

            {/* Название группы */}
            <FormField htmlFor="name" label={t('dialogs.groupCreate.nameLabel')} error={errors.name?.message}>
              <Input
                id="name"
                placeholder={t('dialogs.groupCreate.namePlaceholder')}
                {...register('name')}
                aria-invalid={!!errors.name}
              />
            </FormField>

            {/* Настройки группы */}
            <div className="space-y-3">
              <Label>{t('dialogs.groupCreate.settingsLabel')}</Label>
              
              {/* Требовать одобрение */}
              <div className="flex items-center space-x-2">
                <Checkbox
                  id="requireApproval"
                  checked={requireApproval}
                  onCheckedChange={(checked) => setValue('requireApproval', checked === true)}
                />
                <Label
                  htmlFor="requireApproval"
                  className="cursor-pointer font-normal leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                >
                  {t('dialogs.groupCreate.requireApproval')}
                </Label>
              </div>

              {/* Доступ к истории */}
              <div className="space-y-2">
                <Label className="text-sm">{t('dialogs.groupCreate.historyAccess')}</Label>
                <div className="flex gap-2">
                  <Label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      value="ALL"
                      checked={historyAccess === 'ALL'}
                      onChange={() => setValue('historyAccess', 'ALL')}
                      className="accent-primary"
                    />
                    <span className="text-sm">{t('dialogs.groupCreate.historyAll')}</span>
                  </Label>
                  <Label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      value="FROM_NOW"
                      checked={historyAccess === 'FROM_NOW'}
                      onChange={() => setValue('historyAccess', 'FROM_NOW')}
                      className="accent-primary"
                    />
                    <span className="text-sm">{t('dialogs.groupCreate.historyFromNow')}</span>
                  </Label>
                  <Label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      value="NONE"
                      checked={historyAccess === 'NONE'}
                      onChange={() => setValue('historyAccess', 'NONE')}
                      className="accent-primary"
                    />
                    <span className="text-sm">{t('dialogs.groupCreate.historyNone')}</span>
                  </Label>
                </div>
              </div>
            </div>

            <Button type="submit" className="w-full">
              {t('dialogs.groupCreate.next')}
            </Button>
          </form>
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            {/* Выбранные участники */}
            {selectedParticipants.length > 0 && (
              <div className="space-y-2">
                <Label>{t('dialogs.groupCreate.selectedCount', { count: selectedParticipants.length })}</Label>
                <div className="flex flex-wrap gap-2">
                  {selectedParticipants.map((participant) => (
                    <div
                      key={participant.id}
                      className="flex items-center gap-1 bg-muted rounded-full pr-2 pl-1 py-1"
                    >
                      <Avatar className="h-6 w-6">
                        <AvatarImage src={participant.avatar} alt={participant.username} />
                        <AvatarFallback className="text-xs">
                          {participant.username[0]?.toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <span className="text-sm">{participant.username}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveParticipant(participant.id)}
                        className="ml-1 hover:text-destructive"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Поиск участников */}
            <div className="space-y-2">
              <Label>{t('dialogs.groupCreate.participantsTitle')}</Label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t('dialogs.searchByName')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9"
                />
                {searchLoading && (
                  <div className="absolute right-3 top-1/2 -translate-y-1/2" role="status" aria-live="polite">
                    <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />
                    <span className="sr-only">{t('common.loading')}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Результаты поиска */}
            {searchResults.length > 0 && (
              <ScrollArea className="h-48">
                <div className="space-y-2">
                   {searchResults
                     .filter(user => !selectedParticipants.find(p => p.id === user.id))
                     .map((user) => (
                       <button
                         type="button"
                         key={user.id}
                         className="flex w-full items-center gap-3 p-2 hover:bg-accent rounded-lg cursor-pointer transition-colors text-left focus-visible:outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
                         onClick={() => handleAddParticipant(user)}
                       >
                        <Avatar className="h-8 w-8" aria-hidden="true">
                          <AvatarImage src={user.avatar} alt="" />
                          <AvatarFallback>
                            {user.username[0]?.toUpperCase()}
                          </AvatarFallback>
                        </Avatar>
                        <span className="flex-1 min-w-0">
                          <span className="font-medium text-sm truncate block">{user.username}</span>
                          {user.displayName && (
                            <span className="text-xs text-muted-foreground truncate block">
                              {user.displayName}
                            </span>
                          )}
                        </span>
                        <Check className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      </button>
                    ))}
                </div>
              </ScrollArea>
            )}

            {searchQuery && searchQuery.length >= 2 && searchResults.length === 0 && !searchLoading && (
              <p className="text-center text-muted-foreground py-2 text-sm">
                {t('dialogs.noUsers')}
              </p>
            )}

            {!searchQuery || searchQuery.length < 2 ? (
              <p className="text-center text-muted-foreground py-2 text-sm">
                {t('validation.search.min')}
              </p>
            ) : null}

            {/* Кнопки */}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={handleBack} className="flex-1">
                {t('dialogs.groupCreate.back')}
              </Button>
              <Button 
                type="submit" 
                className="flex-1"
                disabled={selectedParticipants.length === 0 || isCreating}
              >
                {isCreating && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {isCreating ? t('dialogs.groupCreate.creating') : t('dialogs.newChat.createGroup')}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
