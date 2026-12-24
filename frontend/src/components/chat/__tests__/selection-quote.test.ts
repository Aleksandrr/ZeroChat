import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getMessageSelectionText,
  QUOTE_FRAGMENT_MAX_LENGTH,
} from '../selection-quote';

describe('getMessageSelectionText', () => {
  let root: HTMLElement;
  let other: HTMLElement;

  beforeEach(() => {
    document.body.innerHTML = '';
    root = document.createElement('div');
    root.textContent = 'Первое сообщение с достаточно длинным текстом для выделения части';
    other = document.createElement('div');
    other.textContent = 'Другое сообщение, не то';
    document.body.append(other, root);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.getSelection()?.removeAllRanges();
  });

  function selectNodeContents(el: HTMLElement) {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  it('возвращает null без выделения', () => {
    expect(getMessageSelectionText(root)).toBeNull();
  });

  it('возвращает null для null-корня', () => {
    expect(getMessageSelectionText(null)).toBeNull();
  });

  it('возвращает текст выделения внутри сообщения', () => {
    // Выделяем только часть текста: оборачиваем фрагмент в span
    root.innerHTML = 'Начало <span>выделенный фрагмент</span> конец';
    const span = root.querySelector('span') as HTMLElement;
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(span);
    selection?.removeAllRanges();
    selection?.addRange(range);

    expect(getMessageSelectionText(root)).toBe('выделенный фрагмент');
  });

  it('возвращает null, если выделение в другом сообщении', () => {
    selectNodeContents(other);
    expect(getMessageSelectionText(root)).toBeNull();
  });

  it('возвращает null для пустого/пробельного выделения', () => {
    root.innerHTML = 'текст <span>   </span> текст';
    const span = root.querySelector('span') as HTMLElement;
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(span);
    selection?.removeAllRanges();
    selection?.addRange(range);

    expect(getMessageSelectionText(root)).toBeNull();
  });

  it('обрезает слишком длинный фрагмент с многоточием', () => {
    const long = 'а'.repeat(QUOTE_FRAGMENT_MAX_LENGTH + 50);
    root.innerHTML = `<span>${long}</span>`;
    const span = root.querySelector('span') as HTMLElement;
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(span);
    selection?.removeAllRanges();
    selection?.addRange(range);

    const result = getMessageSelectionText(root);
    expect(result).not.toBeNull();
    expect(result!.length).toBe(QUOTE_FRAGMENT_MAX_LENGTH);
    expect(result!.endsWith('…')).toBe(true);
  });

  it('схлопывает переводы строк в пробелы', () => {
    root.innerHTML = '<span>строка один\n\nстрока два</span>';
    const span = root.querySelector('span') as HTMLElement;
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(span);
    selection?.removeAllRanges();
    selection?.addRange(range);

    expect(getMessageSelectionText(root)).toBe('строка один строка два');
  });

  it('возвращает null, когда getSelection пуст', () => {
    const guard = vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      rangeCount: 0,
    } as unknown as Selection);
    expect(getMessageSelectionText(root)).toBeNull();
    expect(guard).toHaveBeenCalled();
  });
});
