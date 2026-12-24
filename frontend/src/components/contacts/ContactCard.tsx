/**
 * ContactCard Component
 *
 * Modal card displaying contact information and chat media statistics
 * Shows avatar, username, display name, media breakdown, and actions
 */

import {
  Edit2,
  File,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  Music,
  Trash2,
  UserPlus,
  Video,
} from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';

import { ContactEditDialog } from '@/components/contacts/ContactEditDialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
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
import { getChatMessages, getContact, type StoredMessage } from '@/lib/messages';
import type { ContactRecord } from '@/lib/messages/db';
import { contactsService } from '@/services/contacts';
import type { UserProfile } from '@/types';

import { MediaListDialog } from './MediaListDialog';

interface ContactCardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string; // The other participant's user ID
  chatId?: string | null;
  onOpenChat?: (chatId: string) => void;
}

interface MediaStats {
  images: number;
  videos: number;
  audio: number;
  files: number;
  total: number;
}

// Helper function to get initials
function getInitials(name?: string | null): string {
  if (!name) return '';
  return name
    .trim()
    .split(' ')
    .map(part => part[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
}

export const ContactCard: React.FC<ContactCardProps> = ({
  open,
  onOpenChange,
  userId,
  chatId,
  onOpenChat,
}) => {
  const { deleteContact, addContact } = useContacts();
  const { chats, openVirtualChat } = useChat();

  const [contact, setContact] = useState<ContactRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [mediaStats, setMediaStats] = useState<MediaStats>({
    images: 0,
    videos: 0,
    audio: 0,
    files: 0,
    total: 0,
  });
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [mediaTypeFilter, setMediaTypeFilter] = useState<'image' | 'video' | 'audio' | 'file' | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [isAddingContact, setIsAddingContact] = useState(false);
  // ConfirmDialog вместо native confirm(): не блокирует поток, стилизуется,
  // локализуется (RULES.md §6.2/§6.4)
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmAdd, setConfirmAdd] = useState(false);

  /**
   * Load contact data from IndexedDB
   */
  const loadContact = useCallback(async () => {
    try {
      const contactData = await getContact(userId);
      setContact(contactData);
    } catch (error) {
      console.error('[ContactCard] Failed to load contact:', error);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  /**
   * Count media attachments in chat messages
   */
  const countMediaStats = useCallback((messages: StoredMessage[]): MediaStats => {
    const stats: MediaStats = {
      images: 0,
      videos: 0,
      audio: 0,
      files: 0,
      total: 0,
    };

    for (const message of messages) {
      if (message.attachments && message.attachments.length > 0) {
        for (const attachment of message.attachments) {
          stats.total++;
          switch (attachment.type.toLowerCase()) {
            case 'image':
              stats.images++;
              break;
            case 'video':
              stats.videos++;
              break;
            case 'audio':
              stats.audio++;
              break;
            case 'file':
              stats.files++;
              break;
          }
        }
      }
    }

    return stats;
  }, []);

   /**
    * Load messages and calculate media statistics
    */
   const loadMediaStats = useCallback(async () => {
     if (!chatId) {
       // No chatId provided (e.g., opened from group chat without private chat), reset stats
       setMediaStats({ images: 0, videos: 0, audio: 0, files: 0, total: 0 });
       return;
     }
     try {
       const messages = await getChatMessages(chatId);
       const stats = countMediaStats(messages);
       setMediaStats(stats);
     } catch (error) {
       console.error('[ContactCard] Failed to load media stats:', error);
     }
   }, [chatId, countMediaStats]);

   /**
    * Load data when dialog opens
    */
   useEffect(() => {
     if (open) {
       setLoading(true);
       setUserProfile(null);
       void Promise.all([loadContact(), loadMediaStats()]);
     }
   }, [open, loadContact, loadMediaStats]);

   /**
    * Load user profile from server when contact is not found
    */
   useEffect(() => {
     if (open && !contact) {
       const fetchUserProfile = async () => {
         setLoadingProfile(true);
         try {
           const profile = await contactsService.getUserProfile(userId);
           setUserProfile(profile);
         } catch (error) {
           console.error('[ContactCard] Failed to load user profile:', error);
           setUserProfile(null);
         } finally {
           setLoadingProfile(false);
         }
       };
       void fetchUserProfile();
     }
   }, [open, contact, userId]);

   /**
    * Handle contact deletion
    */
   const handleDeleteContact = async () => {
     if (!contact) return;

     try {
       await deleteContact(contact.id);
       setContact(null);
       onOpenChange(false);
     } catch (error) {
       console.error('[ContactCard] Failed to delete contact:', error);
       toast.error(t('common.error'), t('contacts.info.deleteFailed'));
     }
   };

   /**
    * Handle adding a new contact
    */
   const handleAddContact = async () => {
     if (!userProfile) return;
     setIsAddingContact(true);
     try {
       const newContact = await addContact(userProfile.id);
       setContact(newContact);
       setUserProfile(null);
     } catch (error) {
       console.error('[ContactCard] Failed to add contact:', error);
       toast.error(t('common.error'), t('contacts.info.addFailed'));
     } finally {
       setIsAddingContact(false);
     }
   };

   /**
    * Handle contact update (after edit dialog closes)
    */
 const handleContactUpdated = () => {
   void loadContact();
   setEditDialogOpen(false);
 };

 /**
  * Handle writing to this contact - open existing chat or create virtual chat
  */
 const handleWriteMessage = useCallback(() => {
   // Check if real chat already exists with this user
   const existingChat = chats.find(chat =>
     chat.type === 'private' &&
     chat.participants.some(p => p.id === userId)
   );

   if (existingChat) {
     // Open existing chat directly (navigation will trigger auto-select)
     onOpenChat?.(existingChat.id);
   } else {
     // Open virtual chat - real chat will be created when first message is sent.
     // Personal avatar override wins over the server-synced one (same
     // semantics as the personal display name — custom contact avatars).
     openVirtualChat({
       id: userId,
       username: contact?.username || userProfile?.username || '',
       displayName: contact?.displayName || userProfile?.displayName,
       avatar: contact?.customAvatar || contact?.avatar || userProfile?.avatar,
     });
     onOpenChat?.(`virtual-${userId}`);
   }
   onOpenChange(false);
 }, [chats, userId, contact, userProfile, openVirtualChat, onOpenChange, onOpenChat]);

  /**
   * Media type items for rendering
   */
  const mediaTypes = [
    { type: 'image' as const, label: t('media.image'), icon: ImageIcon, count: mediaStats.images },
    { type: 'video' as const, label: t('media.video'), icon: Video, count: mediaStats.videos },
    { type: 'audio' as const, label: t('media.audio'), icon: Music, count: mediaStats.audio },
    { type: 'file' as const, label: t('media.file'), icon: File, count: mediaStats.files },
  ];

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('contacts.info.title')}</DialogTitle>
            {(contact?.username || userProfile?.username) && (
              <DialogDescription>
                @{contact?.username || userProfile?.username}
              </DialogDescription>
            )}
          </DialogHeader>

           {loading ? (
             <div className="flex items-center justify-center py-8">
               <div className="text-sm text-muted-foreground">{t('common.loading')}</div>
             </div>
           ) : contact || userProfile ? (
             <>
               {/* User Info Section */}
               {(contact || userProfile) && (
                 <div className="flex items-start gap-4 py-4">
                   <Avatar className="h-16 w-16">
                     {(contact?.customAvatar || contact?.avatar || userProfile?.avatar) ? (
                       <AvatarImage src={contact?.customAvatar || contact?.avatar || userProfile?.avatar} alt={contact?.displayName || contact?.username || userProfile?.displayName || userProfile?.username} />
                     ) : null}
                     <AvatarFallback>
                       {getInitials(contact?.displayName || contact?.username || userProfile?.displayName || userProfile?.username)}
                     </AvatarFallback>
                   </Avatar>
                   <div className="flex-1 min-w-0">
                     <h3 className="font-semibold text-lg truncate">
                       {contact?.displayName || contact?.username || userProfile?.displayName || userProfile?.username}
                     </h3>
                     <p className="text-sm text-muted-foreground">@{contact?.username || userProfile?.username}</p>
                   </div>
                 </div>
               )}

               {/* Media Statistics Section (always shown if chat has messages) */}
               <div className="py-4">
                 <h4 className="text-sm font-medium mb-3">{t('contacts.info.media')}</h4>
                 <div className="grid grid-cols-2 gap-3">
                   {mediaTypes.map(({ type, label, icon: Icon, count }) => (
                     <Button
                       key={type}
                       variant="outline"
                       className="h-auto py-3 px-4 flex items-center justify-between gap-3"
                       onClick={() => setMediaTypeFilter(type)}
                       disabled={count === 0}
                     >
                       <div className="flex items-center gap-3">
                         <Icon className="h-5 w-5 text-muted-foreground" />
                         <span className="text-sm">{label}</span>
                       </div>
                       <span className="text-sm font-medium">{count}</span>
                     </Button>
                   ))}
                 </div>
               </div>

                {/* Actions Section */}
                <div className="flex flex-col gap-2 pt-2">
                  <Button
                    variant="default"
                    className="w-full"
                    onClick={handleWriteMessage}
                  >
                    <MessageCircle className="h-4 w-4" />
                    {t('dialogs.newChat.write')}
                  </Button>
                  
                  {contact ? (
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        className="flex-1"
                        onClick={() => setEditDialogOpen(true)}
                      >
                        <Edit2 className="h-4 w-4" />
                        {t('contacts.info.rename')}
                      </Button>
                      <Button
                        variant="destructive"
                        onClick={() => setConfirmDelete(true)}
                      >
                        <Trash2 className="h-4 w-4" />
                        {t('common.delete')}
                      </Button>
                    </div>
                  ) : userProfile ? (
                    <Button
                      variant="default"
                      className="w-full"
                      onClick={() => setConfirmAdd(true)}
                      disabled={isAddingContact}
                    >
                      {isAddingContact ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <UserPlus className="h-4 w-4" />
                      )}
                      {t('contacts.info.addToContacts')}
                    </Button>
                  ) : null}
                </div>
             </>
           ) : loadingProfile ? (
             <div className="flex items-center justify-center py-8">
               <div className="text-sm text-muted-foreground">{t('common.loading')}</div>
             </div>
           ) : (
             <div className="py-8 text-center text-muted-foreground">
               <p>{t('contacts.info.loadFailed')}</p>
             </div>
           )}
        </DialogContent>
      </Dialog>

      {/* Подтверждение удаления — ConfirmDialog вместо native confirm() */}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('contacts.info.deleteTitle')}
        description={t('contacts.info.deleteDescription')}
        confirmLabel={t('common.delete')}
        onConfirm={handleDeleteContact}
      />

      {/* Подтверждение добавления — ConfirmDialog вместо native confirm() */}
      <ConfirmDialog
        open={confirmAdd}
        onOpenChange={setConfirmAdd}
        title={t('contacts.info.addConfirmTitle')}
        description={t('contacts.info.addConfirmDescription', {
          name: userProfile?.displayName || userProfile?.username || '',
        })}
        confirmLabel={t('contacts.info.addToContacts')}
        destructive={false}
        onConfirm={handleAddContact}
      />

      {/* Edit Contact Dialog */}
      <ContactEditDialog
        open={editDialogOpen}
        onOpenChange={(open) => !open && setEditDialogOpen(false)}
        contact={contact}
        onContactUpdated={handleContactUpdated}
      />

      {/* Media List Dialog */}
      <MediaListDialog
        open={mediaTypeFilter !== null}
        onOpenChange={(open) => {
          if (!open) setMediaTypeFilter(null);
        }}
        chatId={chatId}
        mediaType={mediaTypeFilter}
      />
    </>
  );
};

ContactCard.displayName = 'ContactCard';

export default ContactCard;

