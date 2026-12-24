/**
 * Dialog shell for the settings screen (mobile fullscreen vs desktop
 * centered 800×600, a11y title/description via VisuallyHidden).
 * Extracted from SettingsDialog.tsx (RULES.md §1.11).
 *
 * План 005 D2/D4: мобильный полноэкранный режим и десктоп-геометрия —
 * CSS-брейкпоинты (max-lg: / lg: — брейкпоинт 768 согласован с useIsMobile),
 * inline-стили → классы шкалы TW4
 * (w-200 = 800px, h-150 = 600px); close-кнопка — единый фокус-паттерн.
 */

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { X } from 'lucide-react';

import { t } from '@/i18n';

export function CustomDialog({
  open,
  onOpenChange,
  children,
  title,
  description,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  children: React.ReactNode;
  title?: string;
  description?: string;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 bg-black/50 z-50 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          data-slot="settings-dialog-content"
          className={
            'fixed z-50 bg-background shadow-xl outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 ' +
            // mobile: fullscreen
            'max-lg:inset-0 max-lg:rounded-none ' +
            // desktop: centered 800×600 (w-200/h-150), safe-margins, radius-lg
            'lg:top-1/2 lg:left-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2 lg:rounded-lg lg:w-200 lg:h-150 lg:max-w-[calc(100vw-2.5rem)] lg:max-h-[calc(100vh-2.5rem)]'
          }
        >
          <DialogPrimitive.Title>
            <VisuallyHidden>{title ?? t('settings.title')}</VisuallyHidden>
          </DialogPrimitive.Title>
          <DialogPrimitive.Description>
            <VisuallyHidden>{description ?? t('settings.subtitle')}</VisuallyHidden>
          </DialogPrimitive.Description>
          {children}
          <DialogPrimitive.Close
            aria-label={t('common.close')}
            className="absolute top-3 right-3 rounded-xs p-1 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] [&_svg]:pointer-events-none"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
