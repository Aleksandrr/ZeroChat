/**
 * FormField — единый паттерн полей форм (план 005, фаза D1; RULES.md §6.2
 * «один смысл = один компонент»): Label + контрол + слот ошибки/подсказки.
 *
 * Заменяет размноженные руками конструкции
 * `<div className="flex flex-col gap-1.5"><Label/><Input/>{err && <span/>}</div>`.
 *
 * Ошибка выводится с role="alert" (§6.3 — объявляется скринридером при
 * появлении). Подсказка (счётчики, требования) — обычный текст; когда есть
 * ошибка, подсказка скрывается, если передан onlyHintWhenNoError.
 */

import type { ReactNode } from 'react';

import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

export interface FormFieldProps {
  /** id контрола — связывает Label с полем (клик по Label фокусирует). */
  htmlFor: string;
  label: ReactNode;
  children: ReactNode;
  /** Текст ошибки (например, errors.field.message из react-hook-form). */
  error?: ReactNode;
  /** Подсказка под полем: счётчик символов, требования к паролю. */
  hint?: ReactNode;
  /** Скрыть hint при наличии error (по умолчанию true — ошибка важнее). */
  hideHintOnError?: boolean;
  className?: string;
}

export function FormField({
  htmlFor,
  label,
  children,
  error,
  hint,
  hideHintOnError = true,
  className,
}: FormFieldProps) {
  const showHint = hint !== undefined && !(error !== undefined && hideHintOnError);

  return (
    <div data-slot="form-field" className={cn('flex flex-col gap-2', className)}>
      <Label htmlFor={htmlFor} className="w-full">
        {label}
      </Label>
      {children}
      {error !== undefined && error !== null && error !== false ? (
        <p data-slot="form-field-error" role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : null}
      {showHint ? (
        <div data-slot="form-field-hint" className="text-xs text-muted-foreground">
          {hint}
        </div>
      ) : null}
    </div>
  );
}
