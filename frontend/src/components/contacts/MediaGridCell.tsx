/**
 * MediaGridCell — ячейка сетки изображений в MediaListDialog.
 *
 * Выделена из MediaListDialog (RULES.md §1.11: файл ≤ 500 строк, итерация #48).
 *
 * A11y (план 005 фаза C1): кнопка-оверлей «открыть» — прозрачный слой на всю
 * ячейку; кнопка скачивания — сиблинг поверх, не вложена (валидный HTML).
 */
import { Download, Image as ImageIcon, Loader2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import type { MessageAttachment } from '@/lib/messages';
import { cn } from '@/lib/utils';

export interface MediaGridCellProps {
  attachment: MessageAttachment;
  thumbnailUrl: string | undefined;
  isDownloading: boolean;
  onOpen: (attachment: MessageAttachment, globalIndex: number) => void;
  onDownload: (attachment: MessageAttachment) => void;
  globalIndex: number;
}

export function MediaGridCell({
  attachment,
  thumbnailUrl,
  isDownloading,
  onOpen,
  onDownload,
  globalIndex,
}: MediaGridCellProps) {
  return (
    <div
      className={cn(
        'relative group aspect-square rounded-lg overflow-hidden border bg-card transition-colors hover:border-primary'
      )}
    >
      {/* Кнопка-оверлей «открыть»: прозрачный слой на всю ячейку.
          Кнопка скачивания — сиблинг поверх (не вложена — валидный HTML). */}
      <button
        type="button"
        aria-label={attachment.fileName}
        className="absolute inset-0 z-0 cursor-pointer focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={() => onOpen(attachment, globalIndex)}
      />
      {thumbnailUrl ? (
        <img
          src={thumbnailUrl}
          alt={attachment.fileName}
          className="w-full h-full object-cover pointer-events-none"
          onError={(e) => {
            (e.target as HTMLImageElement).style.display = 'none';
          }}
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center bg-muted" aria-hidden="true">
          <ImageIcon className="h-8 w-8 text-muted-foreground" />
        </div>
      )}

      {/* Overlay with file name and download button */}
      <div className="absolute inset-0 z-10 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-between p-2 pointer-events-none">
        <p className="text-white text-xs truncate text-center">
          {attachment.fileName}
        </p>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('access.download')}
          className="self-center h-8 px-3 pointer-events-auto"
          onClick={(e) => {
            e.stopPropagation();
            onDownload(attachment);
          }}
          disabled={isDownloading}
        >
          {isDownloading ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="h-3 w-3" aria-hidden="true" />
          )}
        </Button>
      </div>
    </div>
  );
}
