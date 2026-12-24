/**
 * FormField (план 005, фаза D1): контракт примитива полей форм —
 * Label htmlFor связан с контролом, ошибка объявляется role="alert",
 * hint показывается вместо ошибки (hideHintOnError).
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { FormField } from '@/components/ui/form-field';

vi.mock('@/i18n', () => ({ t: (k: string) => k }));

describe('FormField', () => {
  it('рендерит label, связанный с контролом через htmlFor', () => {
    render(
      <FormField htmlFor="field-1" label="Название">
        <input id="field-1" />
      </FormField>,
    );
    const label = screen.getByText('Название');
    expect(label.tagName).toBe('LABEL');
    expect(label.getAttribute('for')).toBe('field-1');
  });

  it('ошибка выводится с role="alert" только при наличии', () => {
    const { rerender } = render(
      <FormField htmlFor="f" label="L">
        <input id="f" />
      </FormField>,
    );
    expect(screen.queryByRole('alert')).toBeNull();

    rerender(
      <FormField htmlFor="f" label="L" error="Обязательно">
        <input id="f" />
      </FormField>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Обязательно');
  });

  it('hint виден без ошибки и скрывается при ошибке (hideHintOnError)', () => {
    const { rerender } = render(
      <FormField htmlFor="f" label="L" hint="0 / 50">
        <input id="f" />
      </FormField>,
    );
    expect(screen.getByText('0 / 50')).toBeInTheDocument();

    rerender(
      <FormField htmlFor="f" label="L" hint="0 / 50" error="Слишком коротко">
        <input id="f" />
      </FormField>,
    );
    expect(screen.queryByText('0 / 50')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Слишком коротко');
  });

  it('hint показывается вместе с ошибкой при hideHintOnError={false}', () => {
    render(
      <FormField htmlFor="f" label="L" hint="требования" error="слабый пароль" hideHintOnError={false}>
        <input id="f" />
      </FormField>,
    );
    expect(screen.getByText('требования')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('клик по label прокидывается в связанный контрол (htmlFor-связь)', () => {
    const onClick = vi.fn();
    render(
      <FormField htmlFor="f2" label="Поле">
        <input id="f2" data-testid="ctrl" onClick={onClick} />
      </FormField>,
    );
    // jsdom не двигает фокус по клику на label — проверяем пересылку клика
    fireEvent.click(screen.getByText('Поле'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
