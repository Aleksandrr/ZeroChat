/**
 * ContactAddDialog Component
 *
 * Dialog for adding a new contact by searching users
 */

import { Loader2, Search, UserPlus } from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useContacts } from '@/hooks/use-contacts';
import { t } from '@/i18n';
import { API_BASE_URL } from '@/lib/config/urls';
import type { ContactRecord } from '@/lib/messages';
import { getAccessToken } from '@/services/auth/tokens';
import type { UserProfile } from '@/types';

interface ContactAddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onContactAdded: (contact: ContactRecord) => void;
}

export const ContactAddDialog: React.FC<ContactAddDialogProps> = ({
  open,
  onOpenChange,
  onContactAdded,
}) => {
  const { addContact } = useContacts();
  
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<UserProfile[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isAdding, setIsAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Счётчик запросов: ответы на устаревшие запросы отбрасываются (гонка
  // «медленный ответ на ранний запрос перетирает свежий»)
  const searchSeqRef = useRef(0);

  /**
   * Search for users
   */
  const searchUsers = useCallback(async (query: string) => {
    const seq = ++searchSeqRef.current;
    setIsSearching(true);
    setError(null);
    try {
      const token = getAccessToken();
      if (!token) {
        throw new Error('Not authenticated');
      }

      const response = await fetch(
        `${API_BASE_URL}/users/search?query=${encodeURIComponent(query)}&limit=20`,
        {
          credentials: 'include',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      );

      if (!response.ok) {
        throw new Error('Failed to search users');
      }

      const data = await response.json();
      if (seq !== searchSeqRef.current) return; // устаревший ответ
      setSearchResults(data.data || []);
    } catch (err: unknown) {
      if (seq !== searchSeqRef.current) return; // устаревший ответ
      const error = err as Error;
      setError(error.message || t('contacts.addDialog.searchFailed'));
      setSearchResults([]);
    } finally {
      if (seq === searchSeqRef.current) setIsSearching(false);
    }
  }, []);

  /**
   * Дебаунс поиска: таймер живёт в эффекте, cleanup отменяет его при
   * следующем символе/размаунте (раньше cleanup возвращался из onChange —
   * он никогда не вызывался, и каждый символ плодил не отменяемый запрос)
   */
  useEffect(() => {
    const query = searchQuery.trim();
    if (query.length < 2) {
      searchSeqRef.current++; // обесценить летящие запросы
      setSearchResults([]);
      setIsSearching(false);
      return;
    }
    const timeoutId = setTimeout(() => {
      void searchUsers(query);
    }, 300);
    return () => clearTimeout(timeoutId);
  }, [searchQuery, searchUsers]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  };

  /**
   * Add a contact
   */
  const handleAddContact = async (userId: string) => {
    setIsAdding(userId);
    setError(null);
    try {
      const contact = await addContact(userId);
      onContactAdded(contact);
      handleClose();
    } catch (err: unknown) {
      const error = err as Error;
      setError(error.message || t('contacts.addDialog.addFailed'));
    } finally {
      setIsAdding(null);
    }
  };

  /**
   * Close dialog and reset state
   */
  const handleClose = () => {
    onOpenChange(false);
    setSearchQuery('');
    setSearchResults([]);
    setError(null);
    setIsAdding(null);
  };

  /**
   * Get user initials for avatar
   */
  const getInitials = (name?: string | null) => {
    if (!name) return '';
    return name
      .trim()
      .split(' ')
      .map(part => part[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('contacts.add')}</DialogTitle>
          <DialogDescription>
            {t('contacts.addDialog.description')}
          </DialogDescription>
        </DialogHeader>

        {/* Search Input */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            placeholder={t('contacts.addDialog.searchPlaceholder')}
            aria-label={t('contacts.addDialog.searchPlaceholder')}
            value={searchQuery}
            onChange={handleSearchChange}
            className="pl-9"
            disabled={isSearching}
          />
        </div>

        {/* Error Message */}
        {error && (
          <div className="text-sm text-destructive">{error}</div>
        )}

        {/* Search Results */}
        <ScrollArea className="h-64 border rounded-md">
          {isSearching ? (
            <div className="flex items-center justify-center h-full">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : searchResults.length === 0 && searchQuery.trim().length >= 2 ? (
            <div className="flex items-center justify-center h-full text-muted-foreground">
              {t('contacts.addDialog.noResults')}
            </div>
          ) : (
            <div className="p-2 space-y-1">
              {searchResults.map((user) => (
                <div
                  key={user.id}
                  className="flex items-center gap-3 p-2 rounded-lg hover:bg-accent/50 transition-colors"
                >
                  <Avatar className="h-10 w-10">
                    {user.avatar ? (
                      <AvatarImage src={user.avatar} alt={user.displayName || user.username} />
                    ) : null}
                    <AvatarFallback>{getInitials(user.displayName || user.username)}</AvatarFallback>
                  </Avatar>

                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate">
                      {user.displayName || user.username}
                    </p>
                    <p className="text-sm text-muted-foreground truncate">
                      @{user.username}
                    </p>
                  </div>

                  <Button
                    size="sm"
                    onClick={() => handleAddContact(user.id)}
                    disabled={isAdding === user.id}
                  >
                    {isAdding === user.id ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <>
                        <UserPlus className="h-4 w-4" />
                        {t('contacts.addDialog.addButton')}
                      </>
                    )}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose}>
            {t('common.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

ContactAddDialog.displayName = 'ContactAddDialog';

export default ContactAddDialog;
