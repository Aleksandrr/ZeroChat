/**
 * Auth, settings and form types. Decomposed from types/index.ts
 * (RULES.md §1.11).
 */

import type { User } from './core';

// ==================== Auth Types ====================

/**
 * Auth tokens - NOTE: refreshToken is stored in httpOnly cookie
 * This interface only represents the access token stored in JS
 */
export interface AuthTokens {
  accessToken: string;
}

export interface LoginCredentials {
  username: string;
  password: string;
}

export interface RegisterData {
  username: string;
  password: string;
  displayName?: string | undefined;
  /** Required when the server runs in invite-only registration mode. */
  inviteCode?: string | undefined;
}

export interface AuthResponse {
  user: User;
  tokens: AuthTokens;
}

// ==================== Settings Types ====================

export type ThemeMode = 'light' | 'dark' | 'system';

export interface UserSettings {
  theme: ThemeMode;
  notifications: boolean;
  sound: boolean;
  showOnlineStatus: boolean;
  readReceipts: boolean;
  autoSaveMedia: boolean;
}

// ==================== Form Types ====================

export interface LoginFormData {
  username: string;
  password: string;
}

export interface RegisterFormData {
  username: string;
  password: string;
  confirmPassword: string;
  displayName?: string;
}
