/**
 * PrivacyPolicyDialog — пользовательская политика конфиденциальности
 * (privacy audit P0-3): что сервер хранит, что видит и что удаляет.
 *
 * Раньше вся «честность» (транзитная модель, метаданные, SFU-звонки)
 * была рассыпана по docs/ — пользователь её не видел. Экран строится на
 * §2.4 аудита приватности (docs/project/privacy-audit.md).
 *
 * @module components/settings/PrivacyPolicyDialog
 */

import { FileText } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { t } from '@/i18n';

const SECTIONS = [
  { title: 'settings.privacy.policy.e2eTitle', body: 'settings.privacy.policy.e2eBody' },
  { title: 'settings.privacy.policy.transitTitle', body: 'settings.privacy.policy.transitBody' },
  { title: 'settings.privacy.policy.profileTitle', body: 'settings.privacy.policy.profileBody' },
  { title: 'settings.privacy.policy.metadataTitle', body: 'settings.privacy.policy.metadataBody' },
  { title: 'settings.privacy.policy.callsTitle', body: 'settings.privacy.policy.callsBody' },
  { title: 'settings.privacy.policy.controlsTitle', body: 'settings.privacy.policy.controlsBody' },
] as const;

export function PrivacyPolicyDialog() {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex items-center justify-between p-3 rounded-md border border-border">
      <div className="flex items-center gap-3 flex-1 min-w-0 pr-4">
        <div className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center shrink-0">
          <FileText className="w-4 h-4 text-secondary-foreground" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h4 className="text-sm font-medium">{t('settings.privacy.policy.title')}</h4>
          <p className="text-xs text-muted-foreground truncate">
            {t('settings.privacy.policy.subtitle')}
          </p>
        </div>
      </div>
      <Button variant="outline" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
        {t('settings.privacy.policy.open')}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('settings.privacy.policy.dialogTitle')}</DialogTitle>
            <DialogDescription>{t('settings.privacy.policy.dialogSubtitle')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
            {SECTIONS.map((section) => (
              <section key={section.title}>
                <h5 className="text-sm font-medium mb-1">{t(section.title)}</h5>
                <p className="text-xs text-muted-foreground leading-relaxed">{t(section.body)}</p>
              </section>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
