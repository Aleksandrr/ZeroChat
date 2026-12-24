/**
 * Утилита цитирования выделенного фрагмента сообщения (фича «выделил →
 * ПКМ → Цитировать»). Держится отдельно от компонентов, чтобы быть
 * покрытой юнит-тестами (RULES.md §1.11 — presentational/logic split).
 */

/** Максимальная длина цитируемого фрагмента. */
export const QUOTE_FRAGMENT_MAX_LENGTH = 400;

/**
 * Возвращает выделенный пользователем текст, если выделение целиком лежит
 * внутри `root` (баббла одного сообщения). Иначе — null: выделение через
 * несколько сообщений цитируется как обычный ответ на сообщение.
 *
 * Вызывается в момент открытия контекстного меню — браузер сохраняет
 * выделение при правом клике по нему.
 */
export function getMessageSelectionText(root: HTMLElement | null): string | null {
  if (!root || typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }

  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }

  let range: Range;
  try {
    range = selection.getRangeAt(0);
  } catch {
    return null;
  }

  // Выделение должно начинаться и заканчиваться внутри этого сообщения.
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }

  const text = selection.toString().replace(/\s+/g, ' ').trim();
  if (!text) {
    return null;
  }

  if (text.length > QUOTE_FRAGMENT_MAX_LENGTH) {
    return `${text.slice(0, QUOTE_FRAGMENT_MAX_LENGTH - 1)}…`;
  }
  return text;
}
