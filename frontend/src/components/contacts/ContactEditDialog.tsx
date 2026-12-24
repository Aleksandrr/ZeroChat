/**
 * ContactEditDialog Component
 *
 * Dialog for editing contact details (displayName, notes, favorite)
 */

import { Loader2, RotateCcw } from 'lucide-react';
import type React from 'react';
import { useEffect, useState } from 'react';

import { AvatarField } from '@/components/profile/AvatarField';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useContacts } from '@/hooks/use-contacts';
import { t } from '@/i18n';
import type { ContactRecord } from '@/lib/messages';

interface ContactEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contact: ContactRecord | null;
  onContactUpdated: () => void;
}

export const ContactEditDialog: React.FC<ContactEditDialogProps> = ({
  open,
  onOpenChange,
  contact,
  onContactUpdated,
}) => {
  const { updateContact } = useContacts();

  const [displayName, setDisplayName] = useState('');
  const [notes, setNotes] = useState('');
  const [isFavorite, setIsFavorite] = useState(false);
  // undefined = untouched; null = reset to the server avatar; string = custom override.
  const [customAvatar, setCustomAvatar] = useState<string | null | undefined>(undefined);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Initialize form when contact changes
   */
  useEffect(() => {
    if (contact) {
      setDisplayName(contact.displayName || '');
      setNotes(contact.notes || '');
      setIsFavorite(contact.isFavorite);
      setCustomAvatar(undefined);
    }
  }, [contact]);

  /**
   * Save changes
   */
  const handleSave = async () => {
    if (!contact) return;

    setIsSaving(true);
    setError(null);
    try {
      await updateContact(contact.id, {
        displayName: displayName.trim() || undefined,
        notes: notes.trim() || undefined,
        isFavorite,
        // Only send the override when the user actually touched the picker.
        ...(customAvatar !== undefined && { customAvatar }),
      });
      onContactUpdated();
      handleClose();
    } catch (err: unknown) {
      const error = err as Error;
      setError(error.message || t('contacts.editDialog.saveFailed'));
    } finally {
      setIsSaving(false);
    }
  };

  /**
   * Close dialog and reset state
   */
  const handleClose = () => {
    onOpenChange(false);
    setError(null);
  };

  if (!contact) return null;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('contacts.editDialog.title')}</DialogTitle>
          <DialogDescription>
            {t('contacts.editDialog.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          {/* Personal avatar override — custom contact avatars feature.
              Same privacy semantics as the personal display name: the
              override lives only on this device, the server avatar keeps
              syncing underneath it. */}
          <AvatarField
            value={customAvatar !== undefined ? customAvatar : (contact.customAvatar || null)}
            fallback={(contact.displayName || contact.username).charAt(0).toUpperCase()}
            alt={contact.displayName || contact.username}
            onChange={(dataUri) => setCustomAvatar(dataUri)}
            disabled={isSaving}
            className="h-16 w-16"
          />
          <p className="text-xs text-muted-foreground text-center -mt-1">
            {t('contacts.editDialog.avatarPersonal')}
          </p>
          {(customAvatar !== null && customAvatar !== undefined) ||
            (customAvatar === undefined && contact.customAvatar) ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setCustomAvatar(null)}
              disabled={isSaving}
              className="mx-auto -mt-1 text-muted-foreground"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              {t('contacts.editDialog.resetAvatar')}
            </Button>
          ) : null}

          {/* Display Name */}
          <FormField htmlFor="displayName" label={t('contacts.editDialog.displayName')}>
            <Input
              id="displayName"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={t('contacts.editDialog.displayNamePlaceholder')}
            />
          </FormField>

          {/* Notes */}
          <FormField htmlFor="notes" label={t('contacts.editDialog.notes')}>
            <Textarea
              id="notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t('contacts.editDialog.notesPlaceholder')}
              rows={3}
            />
          </FormField>

          {/* Favorite Checkbox */}
          <div className="flex items-center space-x-2">
            <Checkbox
              id="favorite"
              checked={isFavorite}
              onCheckedChange={(checked) => setIsFavorite(checked === true)}
            />
            <Label htmlFor="favorite" className="cursor-pointer font-normal">
              {t('contacts.editDialog.favorite')}
            </Label>
          </div>

          {/* Error */}
          {error && (
            <div className="text-sm text-destructive" role="alert">{error}</div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose} disabled={isSaving}>
            {t('common.cancel')}
          </Button>
          <Button onClick={handleSave} disabled={isSaving}>
            {isSaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {isSaving ? t('common.saving') : t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

ContactEditDialog.displayName = 'ContactEditDialog';

export default ContactEditDialog;
