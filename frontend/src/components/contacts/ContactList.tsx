/**
 * ContactList Component
 *
 * Displays a scrollable list of contacts with search
 */

import { Search, UserPlus } from 'lucide-react';
import type React from 'react';
import { useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { t } from '@/i18n';
import type { ContactRecord } from '@/lib/messages';

import { ContactItem } from './ContactItem';

interface ContactListProps {
  contacts: ContactRecord[];
  loading: boolean;
  toggleFavorite: (userId: string) => Promise<void>;
  onSelectContact: (userId: string) => void;
  onAddContact: () => void;
  onEditContact: (userId: string) => void;
  onDeleteContact: (userId: string) => void;
}

export const ContactList: React.FC<ContactListProps> = ({
  contacts,
  loading,
  toggleFavorite,
  onSelectContact,
  onAddContact,
  onEditContact,
  onDeleteContact,
}) => {
  const [searchQuery, setSearchQuery] = useState('');

  // Поиск + группировка: сначала фильтруем по запросу (имя/логин/заметки,
  // без учёта регистра), затем избранное — выше остальных
  const groupedContacts = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const matched = query
      ? contacts.filter(
          (c) =>
            (c.displayName ?? '').toLowerCase().includes(query) ||
            c.username.toLowerCase().includes(query) ||
            (c.notes ?? '').toLowerCase().includes(query),
        )
      : contacts;
    return {
      favorites: matched.filter((c) => c.isFavorite),
      others: matched.filter((c) => !c.isFavorite),
    };
  }, [contacts, searchQuery]);

  const hasVisibleContacts =
    groupedContacts.favorites.length > 0 || groupedContacts.others.length > 0;

  const renderContact = (contact: ContactRecord) => (
    <ContactItem
      key={contact.id}
      contact={contact}
      onSelect={onSelectContact}
      onEdit={onEditContact}
      onDelete={onDeleteContact}
      onToggleFavorite={toggleFavorite}
    />
  );

  return (
    <div className="flex flex-col h-full">
      {/* Header with Search and Add */}
      <div className="p-4 border-b space-y-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            placeholder={t('contacts.searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label={t('contacts.searchPlaceholder')}
            className="pl-9"
          />
        </div>
        <Button onClick={onAddContact} className="w-full">
          <UserPlus className="h-4 w-4" />
          {t('contacts.add')}
        </Button>
      </div>

      {/* Contacts List */}
      <ScrollArea className="flex-1">
        {loading ? (
          <div className="p-4 text-center text-muted-foreground">
            {t('common.loading')}
          </div>
        ) : !hasVisibleContacts ? (
          <div className="p-4 text-center text-muted-foreground">
            {searchQuery ? t('contacts.notFound') : t('contacts.empty')}
          </div>
        ) : (
          <div className="p-2 space-y-1">
            {/* Favorites Section */}
            {groupedContacts.favorites.length > 0 && (
              <div className="mb-3">
                <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 mb-1">
                  {t('contacts.favorites')}
                </h3>
                {groupedContacts.favorites.map(renderContact)}
              </div>
            )}

            {/* All Contacts Section */}
            {groupedContacts.others.length > 0 && (
              <div>
                {groupedContacts.favorites.length > 0 && (
                  <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-2 mb-1">
                    {t('contacts.all')}
                  </h3>
                )}
                {groupedContacts.others.map(renderContact)}
              </div>
            )}
          </div>
        )}
      </ScrollArea>
    </div>
  );
};

ContactList.displayName = 'ContactList';

export default ContactList;
