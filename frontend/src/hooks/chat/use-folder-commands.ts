/**
 * Folder command-bus methods: create/update/delete folders, add/remove
 * chats, reorder. Extracted from useChatMessages.ts (RULES.md §1.11);
 * logic preserved verbatim.
 */

import { useCallback } from 'react';

import type { CommandBus } from '@/lib/command-bus';

export interface UseFolderCommandsDeps {
  commandBus: CommandBus | null;
}

export function useFolderCommands({ commandBus }: UseFolderCommandsDeps) {
   const createFolder = useCallback(async (name: string, color?: string, order = 0): Promise<string> => {
     if (!commandBus) throw new Error('CommandBus not available');

     return new Promise((resolve, reject) => {
       // Subscribe BEFORE sending — see exportChat for the race-condition rationale.
       let envelopeCommandId: string | null = null;

       const unsubscribe = commandBus.subscribeToCommandEvents((event) => {
         if (event.type !== 'event') return;
         if (envelopeCommandId === null || event.commandId !== envelopeCommandId) return;

         unsubscribe();
         const result = event.result as { folderId: string } | undefined;
         if (result?.folderId) {
           resolve(result.folderId);
         } else {
           reject(new Error('Failed to create folder: no folderId in response'));
         }
       });

       commandBus.sendCommand(
         'folder.create',
         {
           name,
           color: color ?? null,
           order,
         },
         { encrypt: false }
       ).then(returnedId => {
         envelopeCommandId = returnedId;
       }).catch(err => {
         unsubscribe();
         reject(err);
       });
     });
   }, [commandBus]);

  const updateFolder = useCallback(async (folderId: string, updates: { name?: string; color?: string; order?: number }): Promise<void> => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'folder.update',
      {
        folderId,
        updates,
      },
      { encrypt: false }
    );
  }, [commandBus]);

  const deleteFolder = useCallback(async (folderId: string, moveChatsTo?: string | null): Promise<void> => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'folder.delete',
      {
        folderId,
        moveChatsTo: moveChatsTo ?? null,
      },
      { encrypt: false }
    );
  }, [commandBus]);

  const addChatToFolder = useCallback(async (folderId: string, chatId: string): Promise<void> => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'folder.add_chat',
      {
        folderId,
        chatId,
      },
      { encrypt: false }
    );
  }, [commandBus]);

  const removeChatFromFolder = useCallback(async (folderId: string, chatId: string): Promise<void> => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'folder.remove_chat',
      {
        folderId,
        chatId,
      },
      { encrypt: false }
    );
  }, [commandBus]);

  const reorderFolder = useCallback(async (folderId: string, newOrder: number): Promise<void> => {
    if (!commandBus) throw new Error('CommandBus not available');
    await commandBus.sendCommand(
      'folder.reorder',
      {
        folderId,
        newOrder,
      },
      { encrypt: false }
    );
  }, [commandBus]);

  return {
    createFolder,
    updateFolder,
    deleteFolder,
    addChatToFolder,
    removeChatFromFolder,
    reorderFolder,
  };
}
