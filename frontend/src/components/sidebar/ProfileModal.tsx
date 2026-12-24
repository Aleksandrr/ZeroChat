/**
 * ProfileModal Component
 *
 * Modal dialog for viewing and editing user profile information.
 * Shows current user details and allows updating display name.
 */

import { Loader2,User } from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect,useState } from 'react';

import { AvatarField } from '@/components/profile/AvatarField';
import { Button } from '@/components/ui/button';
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
import { useAuth } from '@/contexts/AuthContext';
import { t } from '@/i18n';
import { UserApiError,userService } from '@/services/user';

interface ProfileModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ProfileModal({ open, onOpenChange }: ProfileModalProps) {
  const { user, updateUser } = useAuth();
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  // Avatar system: local draft — null = cleared, string = new data-URI,
  // undefined = untouched (not sent to the server).
  const [avatar, setAvatar] = useState<string | null | undefined>(undefined);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset form when modal opens with current user data
  useEffect(() => {
    if (open && user) {
      setUsername(user.username || '');
      setDisplayName(user.displayName || '');
      setAvatar(undefined);
      setError(null);
    }
  }, [open, user]);

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!user) {
      setError(t('errors.profile.notAuthenticated'));
      return;
    }

    // Validate username if provided
    if (username.length > 0 && (username.length < 3 || username.length > 50)) {
      setError(t('errors.profile.usernameLength'));
      return;
    }

    // Validate display name length
    if (displayName.length > 100) {
      setError(t('errors.profile.displayNameLength'));
      return;
    }

    setIsSubmitting(true);

    try {
      const updatedUser = await userService.updateProfile({
        username: username.trim() || undefined,
        displayName: displayName || undefined,
        avatar,
      });

      // Update auth context with new user data
      updateUser(updatedUser);

      // Close modal on success
      onOpenChange(false);
    } catch (err) {
      if (err instanceof UserApiError) {
        setError(err.message);
      } else {
        setError(t('errors.profile.updateFailed'));
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [user, username, displayName, avatar, updateUser, onOpenChange]);

  const handleOpenChange = useCallback((newOpen: boolean) => {
    if (!isSubmitting) {
      onOpenChange(newOpen);
    }
  }, [onOpenChange, isSubmitting]);

  if (!user) {
    return null;
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('profileModal.title')}</DialogTitle>
          <DialogDescription>
            {t('profileModal.description')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* User Avatar and Basic Info (avatar system) */}
          <div className="flex items-center gap-4">
            <AvatarField
              value={avatar !== undefined ? avatar : user.avatar}
              fallback={<User className="h-8 w-8 text-primary" />}
              alt={user.username}
              onChange={setAvatar}
              disabled={isSubmitting}
              className="h-16 w-16"
            />
            <div className="flex-1">
              <div className="space-y-1">
                <Label className="text-sm text-muted-foreground">{t('profileModal.usernameLabel')}</Label>
                <p className="font-medium">{user.username}</p>
              </div>
              <div className="space-y-1 mt-2">
                <Label className="text-sm text-muted-foreground">{t('profileModal.statusLabel')}</Label>
                <p className="text-sm text-muted-foreground capitalize">
                  {user.status || 'offline'}
                </p>
              </div>
            </div>
          </div>

          {/* Username Edit */}
          <FormField
            htmlFor="username"
            label={t('profileModal.usernameEditLabel')}
            hint={t('profileModal.usernameCounter', { count: username.length })}
          >
            <Input
              id="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={t('profileModal.usernamePlaceholder')}
              minLength={3}
              maxLength={50}
              disabled={isSubmitting}
              className="w-full"
            />
          </FormField>

          {/* Display Name Edit */}
          <FormField
            htmlFor="displayName"
            label={t('profileModal.displayNameLabel')}
            hint={t('profileModal.displayNameCounter', { count: displayName.length })}
          >
            <Input
              id="displayName"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={t('profileModal.displayNamePlaceholder')}
              maxLength={100}
              disabled={isSubmitting}
              className="w-full"
            />
          </FormField>

          {/* Error Message */}
          {error && (
            <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-md">
              {error}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

ProfileModal.displayName = 'ProfileModal';

export default ProfileModal;
