/**
 * Pending return URL — куда вернуться после успешного логина.
 *
 * Deep-link флоу (инвайт-ссылки): неавторизованный получатель ссылки
 * логинится на /auth и возвращается по сохранённому пути, а не на '/'.
 * sessionStorage — переживает перезагрузку вкладки, не шарится между
 * вкладками и умирает вместе с сессией браузера.
 */

const STORAGE_KEY = 'zerochat:return-url';

/** Сохранить путь возврата (полный browser-path, включая basepath деплоя). */
export function setPendingReturnUrl(path: string): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, path);
  } catch {
    /* приватный режим — флоу деградирует до перехода на '/' */
  }
}

/** Забрать и очистить сохранённый путь (null — сохранённого пути нет). */
export function consumePendingReturnUrl(): string | null {
  try {
    const path = sessionStorage.getItem(STORAGE_KEY);
    if (path) sessionStorage.removeItem(STORAGE_KEY);
    return path;
  } catch {
    return null;
  }
}
