/**
 * Avatar cache — клиентский кеш аватарок пользователей и групп
 * (директива владельца 2026-09-22).
 *
 * Аватарки приезжают с сервера расшифрованными data-URI внутри каждого
 * ответа API (список чатов, участники, profile_update). Этот модуль
 * сохраняет их локально в ОТДЕЛЬНОЙ IndexedDB-базе, чтобы:
 *  - UI мог показать аватарку мгновенно, пока сетевой ответ ещё в полёте
 *    (или если конкретный ответ поля не принёс);
 *  - владелец видел размер кеша и мог его очистить одной кнопкой
 *    (Настройки → Хранилище, блок «Кеш аватарок»).
 *
 * ВАЖНО (директива): это НЕ медиа-хранилище. Вложения живут в квоте
 * девайса (lib/media/device-storage + attachment-store) и никак не
 * пересекаются с этой базой: отдельная БД, отдельный учёт размера,
 * отдельная очистка. Кеш аватарок — эфемерный: после очистки он
 * автоматически наполняется заново из первых же ответов API.
 *
 * Ключ: `user:<userId>` | `chat:<chatId>` — одна запись на сущность
 * (последняя версия аватарки), а не на чат-участие: смена аватарки
 * перезаписывает запись, удаление аватарки (null) — удаляет.
 *
 * Кэп: AVATAR_CACHE_LIMIT_BYTES с вытеснением самых старых записей —
 * кеш не может незаметно разрастись. Читающая сторона снабжена
 * in-memory memo, поэтому массовые рендеры (список чатов) не ходят
 * в IndexedDB на каждый айтем.
 */

const DB_NAME = 'zerochat-avatar-cache';
const DB_VERSION = 1;
const STORE = 'avatars';

/** Потолок кеша. Аватарка — WebP/PNG ~5–50 КБ; 32 МиБ ≈ сотни штук. */
export const AVATAR_CACHE_LIMIT_BYTES = 32 * 1024 * 1024;

/** Текущий потолок (переопределяется только в тестах). */
let avatarCacheLimitBytes = AVATAR_CACHE_LIMIT_BYTES;

/** Только для тестов: подменить потолок кеша (мини-капы для eviction-тестов). */
export function setAvatarCacheLimitForTests(bytes: number): void {
  avatarCacheLimitBytes = bytes;
}

/** Верхняя граница in-memory memo (защита от роста на длинных сессиях). */
const MEMO_LIMIT = 512;

/** Максимум попыток самолечения при открытии БД без стора. */
const OPEN_ATTEMPTS = 2;

export type AvatarKind = 'user' | 'chat';

export interface AvatarCacheStats {
  bytes: number;
  count: number;
}

interface AvatarRecord {
  key: string;
  kind: AvatarKind;
  entityId: string;
  dataUri: string;
  sizeBytes: number;
  cachedAt: number;
  /** Монотонный счётчик записи — tiebreaker для вытеснения (у записей
   *  одной миллисекунды cachedAt совпадает). */
  seq: number;
}

// ==================== connection ====================

let dbPromise: Promise<IDBDatabase> | null = null;
let dbInstance: IDBDatabase | null = null;

function isDataUri(value: string): boolean {
  return value.startsWith('data:');
}

/** Размер записи: data-URI хранится как UTF-16 в IndexedDB. */
function recordSize(dataUri: string): number {
  return dataUri.length * 2 + 128;
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = openDbAttempt(0);
  // Не держим коннект, если браузер прибил БД (приватный режим и т.п.).
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

/**
 * Попытка открыть БД. Самолечение: если БД существует в нужной версии,
 * но БЕЗ нашего стора (создана пустой сторонним кодом / повреждена),
 * onupgradeneeded уже не сработает — пересоздаём базу и пробуем снова
 * (не более OPEN_ATTEMPTS раз, дальше — деградация в «кеш не работает»).
 */
function openDbAttempt(attempt: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (db.objectStoreNames.contains(STORE)) {
        dbInstance = db;
        resolve(db);
        return;
      }
      // Пустая/повреждённая база без стора: снести и открыть заново.
      db.close();
      if (attempt >= OPEN_ATTEMPTS - 1) {
        reject(new Error('avatar-cache: store missing after recreate'));
        return;
      }
      const del = indexedDB.deleteDatabase(DB_NAME);
      const retry = () => {
        void openDbAttempt(attempt + 1)
          .then(resolve)
          .catch(reject);
      };
      del.onsuccess = retry;
      del.onerror = retry;
      del.onblocked = retry;
    };
    request.onerror = () => reject(request.error ?? new Error('avatar-cache: open failed'));
  });
}

/** Закрыть соединение (перед удалением БД — иначе deleteDatabase
 *  висит в blocked, пока коннект жив). */
async function closeDb(): Promise<void> {
  const pending = dbPromise;
  dbPromise = null;
  dbInstance = null;
  if (pending) {
    try {
      (await pending).close();
    } catch {
      /* открыть не успели — и закрывать нечего */
    }
  }
}

/** Снести соединение (перед удалением БД / после сбоя). */
function resetDb(): void {
  dbPromise = null;
  dbInstance?.close();
  dbInstance = null;
}

// ==================== in-memory memo ====================

const memo = new Map<string, string>();
let writeSeq = 0;

function memoKey(kind: AvatarKind, entityId: string): string {
  return `${kind}:${entityId}`;
}

function memoPut(key: string, dataUri: string | null): void {
  if (dataUri === null) {
    memo.delete(key);
    return;
  }
  if (memo.size >= MEMO_LIMIT && !memo.has(key)) {
    // Простейшее ограничение: сброс memo, IndexedDB останется источником.
    memo.clear();
  }
  memo.set(key, dataUri);
}

// ==================== public API ====================

/**
 * Записать свежую аватарку в кеш (write-through из ответов API).
 *
 * Семантика:
 *  - null/undefined/'' — аватарки нет: запись УДАЛЯЕТСЯ (кеш не должен
 *    показывать удалённую аватарку);
 *  - не-data:URI (легаси-URL) — не кешируем, но и не трогаем запись
 *    (в проекте аватарки — data-URI; URL-мусор в кеш не тащим);
 *  - идентичное значение — запись пропускается (нет write-шума).
 *
 * Ошибки проглатываются намеренно: кеш — best-effort ускорялка, ронять
 * вызывающий путь из-за него нельзя.
 */
export async function cacheAvatar(
  kind: AvatarKind,
  entityId: string,
  dataUri: string | null | undefined,
): Promise<void> {
  if (!entityId) return;
  const key = memoKey(kind, entityId);

  if (dataUri === null || dataUri === undefined || dataUri === '') {
    memoPut(key, null);
    try {
      const db = await openDb();
      await withTx(db, 'readwrite', store => store.delete(key));
    } catch {
      /* best-effort */
    }
    return;
  }

  if (!isDataUri(dataUri)) return;

  try {
    const db = await openDb();
    const existing = await withTx<AvatarRecord | undefined>(db, 'readonly', store => store.get(key));
    if (existing?.dataUri === dataUri) {
      memoPut(key, dataUri);
      return;
    }
    const record: AvatarRecord = {
      key,
      kind,
      entityId,
      dataUri,
      sizeBytes: recordSize(dataUri),
      cachedAt: Date.now(),
      seq: ++writeSeq,
    };
    await withTx(db, 'readwrite', store => store.put(record));
    memoPut(key, dataUri);
    await evictIfNeeded(db);
  } catch {
    /* best-effort */
  }
}

/**
 * Прочитать аватарку из кеша (null — нет записи / сбой).
 * Сначала in-memory memo, затем IndexedDB.
 */
export async function getCachedAvatar(kind: AvatarKind, entityId: string): Promise<string | null> {
  if (!entityId) return null;
  const key = memoKey(kind, entityId);
  const cached = memo.get(key);
  if (cached !== undefined) return cached;

  try {
    const db = await openDb();
    const record = await withTx<AvatarRecord | undefined>(db, 'readonly', store => store.get(key));
    const dataUri = record?.dataUri ?? null;
    memoPut(key, dataUri);
    return dataUri;
  } catch {
    return null;
  }
}

/**
 * Пакетное чтение (список чатов): один проход по стору, memo прогревается.
 * Возвращает Map `kind:entityId` → dataUri для ВСЕХ закешированных записей.
 */
export async function getAllCachedAvatars(): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  try {
    const db = await openDb();
    const records = await withTx<AvatarRecord[]>(db, 'readonly', store => store.getAll());
    for (const record of records) {
      result.set(record.key, record.dataUri);
      memoPut(record.key, record.dataUri);
    }
  } catch {
    /* best-effort: пустой map */
  }
  return result;
}

/** Размер и количество записей кеша (для настроек). */
export async function getAvatarCacheStats(): Promise<AvatarCacheStats> {
  try {
    const db = await openDb();
    const records = await withTx<AvatarRecord[]>(db, 'readonly', store => store.getAll());
    return {
      bytes: records.reduce((sum, r) => sum + r.sizeBytes, 0),
      count: records.length,
    };
  } catch {
    return { bytes: 0, count: 0 };
  }
}

/**
 * Полностью очистить кеш аватарок (кнопка в настройках).
 * Удаляет БД целиком и сбрасывает memo — самое быстрое и честное
 * «обнуление»; база откроется заново при первой записи.
 */
export async function clearAvatarCache(): Promise<void> {
  memo.clear();
  await closeDb();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('avatar-cache: delete failed'));
    request.onblocked = () => resolve(); // страховка: база удалится после закрытия чужих коннектов
  });
}

/**
 * Write-through всего списка чатов: аватарка самого чата (группа) +
 * аватарки всех участников. Вызывается из центрального чокпойнта
 * (chatService.getChats) — каждый ответ API освежает кеш. Best-effort.
 */
export async function cacheAvatarsFromChats(
  chats: readonly {
    id: string;
    avatar?: string | null | undefined;
    participants?: readonly {
      id: string;
      avatar?: string | null | undefined;
    }[];
  }[],
): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const chat of chats) {
    jobs.push(cacheAvatar('chat', chat.id, chat.avatar));
    for (const participant of chat.participants ?? []) {
      jobs.push(cacheAvatar('user', participant.id, participant.avatar));
    }
  }
  await Promise.all(jobs);
}

/** Только для тестов: сброс in-memory состояния модуля. */
export function resetAvatarCacheForTests(): void {
  memo.clear();
  resetDb();
}

// ==================== internals ====================

function withTx<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = op(tx.objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.onabort = () => reject(tx.error ?? new Error('avatar-cache: tx aborted'));
  });
}

/** Вытеснение самых старых записей сверх кэпа. */
async function evictIfNeeded(db: IDBDatabase): Promise<void> {
  const records = await withTx<AvatarRecord[]>(db, 'readonly', store => store.getAll());
  let total = records.reduce((sum, r) => sum + r.sizeBytes, 0);
  if (total <= avatarCacheLimitBytes) return;

  const byOldest = [...records].sort((a, b) => a.seq - b.seq);
  for (const record of byOldest) {
    if (total <= avatarCacheLimitBytes) break;
    await withTx(db, 'readwrite', store => store.delete(record.key));
    memo.delete(record.key);
    total -= record.sizeBytes;
  }
}
