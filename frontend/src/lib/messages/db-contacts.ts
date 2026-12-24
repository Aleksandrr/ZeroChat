/**
 * Address book (contacts) records.
 * Extracted from db.ts (RULES.md §1.11).
 */
import type { ContactRecord } from './db-core.js';
import {
  getStore,
  MESSAGE_STORES,
  withAutoReinit,
  withTimeout,
  withWriteQueue,
} from './db-core.js';

// ==================== Contacts Operations ====================

/**
 * Get all contacts from address book
 * Sorted by: favorites first, then by addedAt (newest first)
 */
export async function getAllContacts(): Promise<ContactRecord[]> {
  return withAutoReinit(async () => {
    return new Promise<ContactRecord[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.CONTACTS);
      const request = store.getAll();
      request.onsuccess = () => {
        const contacts = request.result as ContactRecord[];
        // Sort: favorites first, then by addedAt descending
        contacts.sort((a, b) => {
          if (a.isFavorite !== b.isFavorite) {
            return b.isFavorite ? 1 : -1;
          }
          return b.addedAt - a.addedAt;
        });
        resolve(contacts);
      };
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Get a contact by user ID
 */
export async function getContact(userId: string): Promise<ContactRecord | null> {
  return withAutoReinit(async () => {
    return new Promise<ContactRecord | null>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.CONTACTS);
      const request = store.get(userId);
      request.onsuccess = () => resolve(request.result as ContactRecord | null);
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Add a new contact
 * Throws error if contact already exists
 */
export async function addContact(userId: string, username: string, displayName: string, avatar?: string, notes?: string, isFavorite = false): Promise<ContactRecord> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.CONTACTS, 'readwrite');
        
        // Check if contact already exists
        const existing = await new Promise<ContactRecord | null>((resolve, reject) => {
          const request = store.get(userId);
          request.onsuccess = () => resolve(request.result as ContactRecord | null);
          request.onerror = () => reject(request.error);
        });
        
        if (existing) {
          throw new Error('Contact already exists');
        }
        
        const now = Date.now();
        const newContact: ContactRecord = {
          id: userId,
          username,
          displayName,
          avatar,
          notes,
          isFavorite,
          addedAt: now,
          updatedAt: now,
        };
        
        const request = store.put(newContact);
        await new Promise<void>((resolve, reject) => {
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        });
        
        return newContact;
      }),
      5000,
      'addContact timed out'
    )
  );
}

/**
 * Update a contact
 * Only allows updating: username, avatar, customAvatar, displayName, notes, isFavorite.
 * username/avatar are server-owned identity fields (avatar system: live
 * profile_update propagation) — null clears the avatar. displayName/notes/
 * isFavorite/customAvatar are the user's OWN labels for this contact
 * (custom contact avatars feature): customAvatar = null resets the contact
 * to the server avatar.
 */
export async function updateContact(userId: string, updates: {
  username?: string | undefined;
  avatar?: string | null | undefined;
  customAvatar?: string | null | undefined;
  displayName?: string | undefined;
  notes?: string | undefined;
  isFavorite?: boolean | undefined;
}): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.CONTACTS, 'readwrite');

        // Get existing contact
        const existing = await new Promise<ContactRecord | null>((resolve, reject) => {
          const request = store.get(userId);
          request.onsuccess = () => resolve(request.result as ContactRecord | null);
          request.onerror = () => reject(request.error);
        });

        if (!existing) {
          throw new Error('Contact not found');
        }

        // Update allowed fields (only those explicitly provided)
        const updated: ContactRecord = {
          ...existing,
          ...(updates.username !== undefined && { username: updates.username }),
          ...(updates.avatar !== undefined && { avatar: updates.avatar ?? undefined }),
          ...(updates.customAvatar !== undefined && { customAvatar: updates.customAvatar ?? undefined }),
          ...(updates.displayName !== undefined && { displayName: updates.displayName }),
          ...(updates.notes !== undefined && { notes: updates.notes }),
          ...(updates.isFavorite !== undefined && { isFavorite: updates.isFavorite }),
          updatedAt: Date.now(),
        };

        const request = store.put(updated);
        await new Promise<void>((resolve, reject) => {
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        });
      }),
      5000,
      'updateContact timed out'
    )
  );
}

/**
 * Delete a contact
 */
export async function deleteContact(userId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.CONTACTS, 'readwrite');
        const request = store.delete(userId);
        await new Promise<void>((resolve, reject) => {
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        });
      }),
      5000,
      'deleteContact timed out'
    )
  );
}

/**
 * Search contacts by username or displayName (case-insensitive partial match)
 */
export async function searchContacts(query: string): Promise<ContactRecord[]> {
  const lowerQuery = query.toLowerCase();
  return withAutoReinit(async () => {
    return new Promise<ContactRecord[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.CONTACTS);
      const request = store.getAll();
      request.onsuccess = () => {
        const all = request.result as ContactRecord[];
        const filtered = all.filter(c => 
          c.username.toLowerCase().includes(lowerQuery) ||
          (c.displayName && c.displayName.toLowerCase().includes(lowerQuery))
        );
        resolve(filtered);
      };
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Get favorite contacts only
 */
export async function getFavoriteContacts(): Promise<ContactRecord[]> {
  return withAutoReinit(async () => {
    return new Promise<ContactRecord[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.CONTACTS);
      const index = store.index('isFavorite');
      const request = index.getAll(IDBKeyRange.only(true));
      request.onsuccess = () => {
        const favorites = request.result as ContactRecord[];
        favorites.sort((a, b) => b.addedAt - a.addedAt);
        resolve(favorites);
      };
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Toggle contact favorite status
 */
export async function toggleContactFavorite(userId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.CONTACTS, 'readwrite');
        
        const existing = await new Promise<ContactRecord | null>((resolve, reject) => {
          const request = store.get(userId);
          request.onsuccess = () => resolve(request.result as ContactRecord | null);
          request.onerror = () => reject(request.error);
        });
        
        if (!existing) {
          throw new Error('Contact not found');
        }
        
        const updated: ContactRecord = {
          ...existing,
          isFavorite: !existing.isFavorite,
          updatedAt: Date.now(),
        };
        
        const request = store.put(updated);
        await new Promise<void>((resolve, reject) => {
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        });
      }),
      5000,
      'toggleContactFavorite timed out'
    )
  );
}

/**
 * Store multiple contacts with merge logic (for P2P sync)
 * - If contact exists: update fields (except id, username), use max(updatedAt)
 * - If contact doesn't exist: add new
 * - Does NOT delete local contacts that are not in the incoming array
 * 
 * Returns array of results: { success: boolean, contactId: string, error?: string }
 */
export async function storeContacts(contacts: ContactRecord[]): Promise<{ success: boolean; contactId: string; error?: string }[]> {
  const results: { success: boolean; contactId: string; error?: string }[] = [];
  
  for (const contact of contacts) {
    try {
      await withWriteQueue(() =>
        withTimeout(
          withAutoReinit(async () => {
            const store = getStore(MESSAGE_STORES.CONTACTS, 'readwrite');
            
            // Check if contact already exists
            const existing = await new Promise<ContactRecord | null>((resolve, reject) => {
              const request = store.get(contact.id);
              request.onsuccess = () => resolve(request.result as ContactRecord | null);
              request.onerror = () => reject(request.error);
            });
            
            if (existing) {
              // Merge: update allowed fields, preserve id and username
              const merged: ContactRecord = {
                ...existing,
                ...contact,
                id: existing.id,         // Never change id
                username: existing.username, // Never change username
                updatedAt: Math.max(existing.updatedAt, contact.updatedAt),
              };
              
              const request = store.put(merged);
              await new Promise<void>((resolve, reject) => {
                request.onsuccess = () => resolve();
                request.onerror = () => reject(request.error);
              });
            } else {
              // Add new contact
              const request = store.put(contact);
              await new Promise<void>((resolve, reject) => {
                request.onsuccess = () => resolve();
                request.onerror = () => reject(request.error);
              });
            }
          }),
          5000,
          'storeContacts item timed out'
        )
      );
      
      results.push({ success: true, contactId: contact.id });
    } catch (error) {
      console.error(`[db.ts] Failed to store contact ${contact.id}:`, error);
      results.push({ 
        success: false, 
        contactId: contact.id, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  }
  
  return results;
}
