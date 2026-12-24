/**
 * Static navigation and theme-option models for the settings screen.
 * Extracted from SettingsDialog.tsx (RULES.md §1.11).
 */

import { Bell, Folder, HardDrive, Key, Lock, Monitor as MonitorIcon, Moon, Palette, Smartphone, Sun, User } from 'lucide-react';

import { t } from '@/i18n';
import type { ThemeMode } from '@/types';

import type { SettingsTab } from './SettingsDialog';

export const themeOptions: { value: ThemeMode; label: string; icon: React.ReactNode; description: string }[] = [
    { value: 'light', label: t('settings.theme.light'), icon: <Sun className="w-5 h-5" />, description: t('settings.theme.lightDescription') },
    { value: 'dark', label: t('settings.theme.dark'), icon: <Moon className="w-5 h-5" />, description: t('settings.theme.darkDescription') },
    { value: 'system', label: t('settings.theme.system'), icon: <MonitorIcon className="w-5 h-5" />, description: t('settings.theme.systemDescription') },
  ];

export const navItems: { id: SettingsTab; label: string; icon: React.ElementType }[] = [
    { id: 'appearance', label: t('settings.nav.appearance'), icon: Palette },
    { id: 'notifications', label: t('settings.nav.notifications'), icon: Bell },
    { id: 'storage', label: t('settings.nav.storage'), icon: HardDrive },
    { id: 'privacy', label: t('settings.nav.privacy'), icon: Lock },
    { id: 'account', label: t('settings.nav.account'), icon: User },
    { id: 'security', label: t('settings.nav.security'), icon: Key },
    { id: 'devices', label: t('settings.nav.devices'), icon: Smartphone },
    { id: 'folders', label: t('settings.nav.folders'), icon: Folder },
  ];
