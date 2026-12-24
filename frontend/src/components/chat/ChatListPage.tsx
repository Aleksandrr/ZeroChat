import { Plus } from 'lucide-react';

import { NewChatDialog } from '@/components/chat/NewChatDialog';
import { ChatList } from '@/components/sidebar/ChatList';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';

interface ChatListPageProps {
  onChatCreated?: (chatId: string) => void;
}

export function ChatListPage({ onChatCreated }: ChatListPageProps) {
  return (
    <div className="flex flex-col h-full">
      <div className="p-3">
        <NewChatDialog onChatCreated={onChatCreated || (() => undefined)}>
          <Button className="w-full rounded-md" size="lg">
            <Plus className="w-5 h-5" />
            {t('sidebar.newChat')}
          </Button>
        </NewChatDialog>
      </div>
      <ChatList />
    </div>
  );
}
