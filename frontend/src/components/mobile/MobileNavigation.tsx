import { MessageCircle, Settings, User,Users } from 'lucide-react';

import type { StringKey } from '@/i18n';
import { t } from '@/i18n';
import { cn } from '@/lib/utils';

interface MobileNavigationProps {
  activeTab: string;
  onTabChange: (tab: string) => void;
  unreadCount?: number;
}

export function MobileNavigation({ activeTab, onTabChange, unreadCount }: MobileNavigationProps) {
  
  // Show navigation when sidebar is hidden (mobile + tablet < md)
  // This is controlled by CSS class md:hidden in the parent component
  // So we always render, but CSS will hide it on desktop

  const tabs: { id: string; icon: typeof MessageCircle; labelKey: StringKey; badge?: number | undefined }[] = [
    { id: 'chats', icon: MessageCircle, labelKey: 'nav.chats', badge: unreadCount },
    { id: 'contacts', icon: Users, labelKey: 'nav.contacts' },
    { id: 'settings', icon: Settings, labelKey: 'nav.settings' },
    { id: 'profile', icon: User, labelKey: 'nav.profile' },
  ];

  return (
    <nav className="fixed bottom-0 left-0 right-0 bg-background border-t pb-safe px-safe z-50 md:hidden">
      <div className="flex justify-around py-2">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => onTabChange(tab.id)}
            className={cn(
              'flex flex-col items-center p-2 min-w-11 min-h-11 relative',
              activeTab === tab.id ? 'text-primary' : 'text-muted-foreground'
            )}
          >
            <tab.icon className="h-6 w-6" />
            <span className="text-xs mt-1">{t(tab.labelKey)}</span>
            {(tab.badge ?? 0) > 0 && (
              <span className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground text-xs rounded-full h-5 w-5 flex items-center justify-center">
                {(tab.badge ?? 0) > 99 ? '99+' : (tab.badge ?? 0)}
              </span>
            )}
          </button>
        ))}
      </div>
    </nav>
  );
}
