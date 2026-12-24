/**
 * ContactsModal Component
 *
 * Modal dialog for contacts management
 * Can be opened from anywhere in the application
 */

import type React from 'react';
import { useCallback, useState } from 'react';

import { ContactAddDialog } from '@/components/contacts/ContactAddDialog';
import { ContactEditDialog } from '@/components/contacts/ContactEditDialog';
import { ContactList } from '@/components/contacts/ContactList';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { useChat } from '@/contexts';
import { useContacts } from '@/hooks/use-contacts';
import { t } from '@/i18n';
import type { ContactRecord } from '@/lib/messages';

interface ContactsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChat: (chatId: string) => void;
}

export const ContactsModal: React.FC<ContactsModalProps> = ({
  open,
  onOpenChange,
  onOpenChat,
}) => {
   const { contacts, loading, loadContacts, toggleFavorite, deleteContact } = useContacts();
   const { openVirtualChat, chats } = useChat();
   const [addDialogOpen, setAddDialogOpen] = useState(false);
   const [editContact, setEditContact] = useState<ContactRecord | null>(null);
   // ConfirmDialog для удаления из списка (раньше пункт меню «Удалить»
   // был мёртвой заглушкой)
   const [deleteTarget, setDeleteTarget] = useState<ContactRecord | null>(null);

  /**
   * Handle contact selection - open existing chat or virtual chat with this contact
   */
  const handleSelectContact = useCallback((userId: string) => {
    // Find contact in contacts list
    const contact = contacts.find(c => c.id === userId);
    if (contact) {
      // Check if real chat already exists with this contact
      const existingChat = chats.find(chat =>
        chat.type === 'private' &&
        chat.participants.some(p => p.id === userId)
      );

      if (existingChat) {
        // Open existing chat directly (navigation will trigger auto-select)
        onOpenChat(existingChat.id);
      } else {
        // Open virtual chat (real chat will be created when first message is sent)
        openVirtualChat({
          id: contact.id,
          username: contact.username,
          displayName: contact.displayName,
          avatar: contact.avatar,
        });
        // Notify parent to navigate to the virtual chat
        onOpenChat(`virtual-${contact.id}`);
      }
    }
    // Close the modal after opening chat
    onOpenChange(false);
  }, [contacts, chats, openVirtualChat, onOpenChat, onOpenChange]);

  /**
   * Handle contact added
   */
  const handleContactAdded = useCallback((_contact: ContactRecord) => {
    setAddDialogOpen(false);
    // Reload contacts to show the new one in the list
    void loadContacts();
  }, [loadContacts]);

  /**
   * Handle contact updated
   */
  const handleContactUpdated = useCallback(() => {
    setEditContact(null);
    // Reload contacts to ensure UI reflects the updated data
    void loadContacts();
  }, [loadContacts]);

  /**
   * Handle contact deletion (confirmed in ConfirmDialog)
   */
  const handleDeleteContact = useCallback(async () => {
    if (!deleteTarget) return;
    try {
      await deleteContact(deleteTarget.id);
      await loadContacts();
    } catch (error) {
      console.error('[ContactsModal] Failed to delete contact:', error);
      toast.error(t('common.error'), t('contacts.info.deleteFailed'));
    } finally {
      setDeleteTarget(null);
    }
  }, [deleteTarget, deleteContact, loadContacts]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('userMenu.contacts')}</DialogTitle>
          <DialogDescription>
            {t('contacts.searchPlaceholder')}
          </DialogDescription>
        </DialogHeader>

        {/* Contact List */}
        <ContactList
          contacts={contacts}
          loading={loading}
          toggleFavorite={toggleFavorite}
          onSelectContact={handleSelectContact}
          onAddContact={() => setAddDialogOpen(true)}
          onEditContact={(userId) => {
            const contact = contacts.find(c => c.id === userId);
            if (contact) setEditContact(contact);
          }}
          onDeleteContact={(userId) => {
            const contact = contacts.find(c => c.id === userId);
            if (contact) setDeleteTarget(contact);
          }}
        />

        {/* Add Contact Dialog */}
        <ContactAddDialog
          open={addDialogOpen}
          onOpenChange={setAddDialogOpen}
          onContactAdded={handleContactAdded}
        />

        {/* Edit Contact Dialog */}
        <ContactEditDialog
          open={!!editContact}
          onOpenChange={(open) => !open && setEditContact(null)}
          contact={editContact}
          onContactUpdated={handleContactUpdated}
        />

        {/* Подтверждение удаления — ConfirmDialog вместо мёртвой заглушки */}
        <ConfirmDialog
          open={!!deleteTarget}
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          title={t('contacts.info.deleteTitle')}
          description={t('contacts.info.deleteDescription')}
          confirmLabel={t('common.delete')}
          onConfirm={handleDeleteContact}
        />
      </DialogContent>
    </Dialog>
  );
};

ContactsModal.displayName = 'ContactsModal';

export default ContactsModal;
