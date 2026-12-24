/**
 * ConfirmDialog — единый паттерн подтверждения деструктивных действий
 * (RULES.md §6.2 «один смысл = один компонент»).
 *
 * Заменяет native confirm()/window.confirm() (блокирующий поток, системный
 * вид, невозможность стилизации и i18n). Все подтверждения в приложении
 * проходят через этот компонент.
 *
 * Кнопка подтверждения по умолчанию деструктивная (красная): почти все
 * подтверждения в мессенджере — удаление/выход. Для нейтрального
 * подтверждения передайте destructive={false}.
 */

import type { ReactNode } from 'react';

import { t } from '@/i18n';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from './alert-dialog';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Заголовок — называет действие (например, «Удалить контакт?»). */
  title: string;
  /** Описание — последствия действия (§6.5: причина и путь решения). */
  description: string;
  /** Текст кнопки подтверждения; по умолчанию «Подтвердить». */
  confirmLabel?: string;
  /** Текст кнопки отмены; по умолчанию «Отмена». */
  cancelLabel?: string;
  /** Красная кнопка подтверждения (по умолчанию true). */
  destructive?: boolean;
  /** Вызывается после закрытия по кнопке подтверждения. */
  onConfirm: () => void | Promise<void>;
  /** Дополнительный контент между описанием и кнопками. */
  children?: ReactNode;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = true,
  onConfirm,
  children,
}: ConfirmDialogProps) {
  const handleConfirm = () => {
    onOpenChange(false);
    void onConfirm();
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        {children}
        <AlertDialogFooter className="mt-4">
          <AlertDialogCancel>{cancelLabel ?? t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleConfirm}
            className={
              destructive
                ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90'
                : undefined
            }
          >
            {confirmLabel ?? t('common.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
