/**
 * Send-mode model and label helpers for the file-send dialog.
 * Extracted from FileSendDialog.tsx (RULES.md §1.11).
 *
 * Тексты — ключи словаря (§6.4, план 005 E1): t() вызывается в точке
 * рендера, module-scope хранит только типизированные ключи.
 */

import { File, Image, Music, Video } from 'lucide-react';
import type * as React from 'react';

import { type StringKey,t } from '@/i18n';
import type { SendMode } from '@/lib/media';

export const SEND_MODES: {
  value: SendMode;
  labelKey: StringKey;
  descriptionKey: StringKey;
  icon: React.ElementType;
  accept: string;
}[] = [
  {
    value: 'photo',
    labelKey: 'attachments.mode.photo',
    descriptionKey: 'attachments.mode.photoDescription',
    icon: Image,
    accept: 'image/*',
  },
  {
    value: 'video',
    labelKey: 'attachments.mode.video',
    descriptionKey: 'attachments.mode.videoDescription',
    icon: Video,
    accept: 'video/*',
  },
  {
    value: 'audio',
    labelKey: 'attachments.mode.audio',
    descriptionKey: 'attachments.mode.audioDescription',
    icon: Music,
    accept: 'audio/*',
  },
  {
    value: 'file',
    labelKey: 'attachments.mode.file',
    descriptionKey: 'attachments.mode.fileDescription',
    icon: File,
    accept: '*/*',
  },
];

const MODE_TITLES: Record<SendMode, StringKey> = {
  photo: 'attachments.modeTitle.photo',
  video: 'attachments.modeTitle.video',
  audio: 'attachments.modeTitle.audio',
  file: 'attachments.modeTitle.file',
};

const MODE_DESCRIPTIONS: Record<SendMode, StringKey> = {
  photo: 'attachments.modeDescription.photo',
  video: 'attachments.modeDescription.video',
  audio: 'attachments.modeDescription.audio',
  file: 'attachments.modeDescription.file',
};

export const getModeTitle = (mode: SendMode): string => t(MODE_TITLES[mode]);

export const getModeDescription = (mode: SendMode): string =>
  t(MODE_DESCRIPTIONS[mode]);
