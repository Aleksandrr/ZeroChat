/**
 * ContactItem Component
 *
 * Displays a single contact in the contacts list
 */

import { Edit2, MessageSquare, MoreVertical, Star, Trash2 } from 'lucide-react';
import type React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/i18n';
import { resolveContactAvatar } from '@/lib/contacts/contacts-utils';
import type { ContactRecord } from '@/lib/messages';

interface ContactItemProps {
  contact: ContactRecord;
  onSelect: (userId: string) => void;
  onEdit: (userId: string) => void;
  onDelete: (userId: string) => void;
  onToggleFavorite: (userId: string) => void;
}

export const ContactItem: React.FC<ContactItemProps> = ({
  contact,
  onSelect,
  onEdit,
  onDelete,
  onToggleFavorite,
}) => {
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

  const displayName = contact.displayName || contact.username;
  // Personal override wins over the server-synced avatar (same semantics
  // as the personal display name — custom contact avatars feature).
  const effectiveAvatar = resolveContactAvatar(contact);

  return (
    <div className="flex items-center gap-3 p-3 rounded-lg hover:bg-accent/50 transition-colors group">
      {/* Avatar: декоративный элемент строки-кнопки (§6.3: одно действие —
          один tab-stop; имя контакта объявляет строка) */}
      <Avatar className="h-10 w-10" aria-hidden="true">
        {effectiveAvatar ? (
          <AvatarImage src={effectiveAvatar} alt="" />
        ) : null}
        <AvatarFallback>{getInitials(displayName)}</AvatarFallback>
      </Avatar>

      {/* Contact Info — единая строка-кнопка «открыть чат» */}
      <button
        type="button"
        className="flex-1 min-w-0 text-left rounded-md focus-visible:outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
        onClick={() => onSelect(contact.id)}
        aria-label={t('contacts.openChatWith', { name: displayName })}
      >
        <div className="flex items-center gap-2">
          <p className="font-medium truncate">{displayName}</p>
          {contact.isFavorite && (
            <Star className="h-4 w-4 fill-warning text-warning flex-shrink-0" aria-label={t('access.isFavorite')} />
          )}
        </div>
        <p className="text-sm text-muted-foreground truncate">
          @{contact.username}
        </p>
      </button>

      {/* Actions Menu */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('access.contactActions')}
            className="h-8 w-8 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
          >
            <MoreVertical className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => onSelect(contact.id)}>
            <MessageSquare className="h-4 w-4" />
            <span>{t('contacts.openChat')}</span>
          </DropdownMenuItem>
          
          <DropdownMenuItem onClick={() => onToggleFavorite(contact.id)}>
            <Star className="h-4 w-4" />
            <span>{contact.isFavorite ? t('contacts.removeFromFavorites') : t('contacts.addToFavorites')}</span>
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuItem onClick={() => onEdit(contact.id)}>
            <Edit2 className="h-4 w-4" />
            <span>{t('contacts.editDialog.title')}</span>
          </DropdownMenuItem>

          <DropdownMenuItem 
            onClick={() => onDelete(contact.id)}
            className="text-destructive focus:text-destructive"
          >
            <Trash2 className="h-4 w-4" />
            <span>{t('common.delete')}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};

ContactItem.displayName = 'ContactItem';

export default ContactItem;
