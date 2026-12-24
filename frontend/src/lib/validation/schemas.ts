import { z } from 'zod';

import { t } from '@/i18n';

// Auth schemas (сообщения — через словарь i18n, RULES.md §6.4)
export const loginSchema = z.object({
  username: z.string().min(1, t('validation.username.required')),
  password: z.string().min(1, t('validation.password.required')),
});

const passwordSchema = z.string()
  .min(8, t('validation.password.min'))
  .max(128, t('validation.password.max'))
  .regex(/[A-Z]/, t('validation.password.uppercase'))
  .regex(/[a-z]/, t('validation.password.lowercase'))
  .regex(/[0-9]/, t('validation.password.digit'))
  .regex(/[!@#$%^&*(),.?":{}|<>]/, t('validation.password.special'));

export const registerSchema = z.object({
  username: z.string()
    .min(3, t('validation.username.length'))
    .max(30, t('validation.username.length'))
    .regex(/^[a-zA-Z0-9_]+$/, t('validation.username.charset')),
  displayName: z.string().max(50, t('validation.displayName.max')).optional(),
  password: passwordSchema,
  confirmPassword: z.string(),
  // Present only when the server is in invite-only mode; required-ness
  // is checked in the submit handler (it depends on the server mode).
  inviteCode: z.string().max(128, t('validation.inviteCode.max')).optional(),
}).refine((data) => data.password === data.confirmPassword, {
  message: t('validation.passwordsMismatch'),
  path: ['confirmPassword'],
});

// Message schema
export const messageSchema = z.object({
  content: z.string()
    .min(1, t('validation.message.empty'))
    .max(10000, t('validation.message.tooLong')),
});

// User search schema
export const userSearchSchema = z.object({
  query: z.string()
    .min(2, t('validation.search.min'))
    .max(50, t('validation.search.max')),
});

// Chat schema
export const createChatSchema = z.object({
  recipientId: z.string().uuid(t('validation.chat.invalidUserId')),
});

// Settings schema
export const settingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  notifications: z.boolean(),
  sound: z.boolean(),
  showOnlineStatus: z.boolean(),
  readReceipts: z.boolean(),
  autoSaveMedia: z.boolean(),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type MessageInput = z.infer<typeof messageSchema>;
export type CreateChatInput = z.infer<typeof createChatSchema>;
export type SettingsInput = z.infer<typeof settingsSchema>;
export type UserSearchInput = z.infer<typeof userSearchSchema>;

// Password requirements for UI display
export const passwordRequirements = [
  { test: (p: string) => p.length >= 8, message: t('validation.passwordRule.minLength') },
  { test: (p: string) => p.length <= 128, message: t('validation.passwordRule.maxLength') },
  { test: (p: string) => /[A-Z]/.test(p), message: t('validation.passwordRule.uppercase') },
  { test: (p: string) => /[a-z]/.test(p), message: t('validation.passwordRule.lowercase') },
  { test: (p: string) => /[0-9]/.test(p), message: t('validation.passwordRule.digit') },
  { test: (p: string) => /[!@#$%^&*(),.?":{}|<>]/.test(p), message: t('validation.passwordRule.special') },
];
