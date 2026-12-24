/**
 * Backup Codes Service — одноразовые резервные коды доступа (P0-1).
 *
 * Проблема (аудит UI/UX итерации #44): код верификации нового устройства
 * генерирует только ОНЛАЙН верифицированное устройство. Если профиль
 * браузера (IndexedDB с ключами) утерян — единственное устройство
 * невосстановимо, лок-аут вечный, путей спасения нет.
 *
 * Решение (решение владельца, итерация #45): одноразовые резервные коды.
 * Механика в стиле GitHub:
 *   - генерируются НА СЕРВЕРЕ по запросу с верифицированного устройства;
 *   - в БД хранится ТОЛЬКО SHA-256 хеш нормализованного кода;
 *   - открытый текст возвращается один раз и больше нигде не появляется;
 *   - код расходуется при первом использовании (usedAt);
 *   - регенерация аннулирует ВСЕ прежние коды пользователя.
 *
 * Формат кода: XXXXX-XXXXX, алфавит Crockford base32 (без 0/O/1/I/L/U —
 * никаких визуально двусмысленных символов), энтропия 50 бит — достаточно
 * для одноразового кода с блокировкой перебора на уровне устройства.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { prisma } from '../prisma/client.js';

/** Количество кодов, генерируемых за один раз. */
export const BACKUP_CODES_COUNT = 8;

/** Crockford base32 без визуально двусмысленных символов. */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Максимум неудачных попыток ввода бэкап-кода до блокировки устройства. */
export const BACKUP_CODE_MAX_ATTEMPTS = 5;

export interface BackupCodesStatus {
  total: number;
  unused: number;
}

export interface GeneratedBackupCodes {
  codes: string[];
}

/**
 * Нормализация ввода: верхний регистр, только символы алфавита и дефис,
 * дефисы не значимы. Пользователь может ввести код с дефисом, без него
 * или с пробелами — все варианты эквивалентны.
 */
export function normalizeBackupCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[^0-9A-Z]/g, '');
}

/** SHA-256 хеш нормализованного кода (hex). */
export function hashBackupCode(normalized: string): string {
  return createHash('sha256').update(normalized, 'utf-8').digest('hex');
}

/** Генерация одного кода формата XXXXX-XXXXX. */
function generateSingleCode(): string {
  const bytes = randomBytes(10);
  let raw = '';
  for (let i = 0; i < 10; i++) {
    raw += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

/**
 * Постоянное по времени сравнение двух hex-хешей.
 * Длины всегда равны (SHA-256 hex = 64), но проверка оставлена для
 * устойчивости к будущим изменениям.
 */
function constantTimeHexCompare(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Сгенерировать новый набор кодов для пользователя.
 * АННУЛИРУЕТ все прежние коды (включая неиспользованные) — регенерация
 * это осознанное действие владельца.
 *
 * Вызывать ТОЛЬКО после проверки, что запрос пришёл с верифицированного
 * устройства (см. роуты).
 */
export async function generateBackupCodes(
  userId: string,
  count: number = BACKUP_CODES_COUNT,
): Promise<GeneratedBackupCodes> {
  const codes: string[] = [];
  const hashes: string[] = [];
  const seen = new Set<string>();

  while (codes.length < count) {
    const code = generateSingleCode();
    const normalized = normalizeBackupCode(code);
    if (seen.has(normalized)) continue; // коллизия — перегенерируем
    seen.add(normalized);
    codes.push(code);
    hashes.push(hashBackupCode(normalized));
  }

  // Атомарно: старые коды долой, новые создать. Транзакция защищает от
  // состояния «ни старых, ни новых» при падении между шагами.
  await prisma.$transaction([
    prisma.backupCode.deleteMany({ where: { userId } }),
    prisma.backupCode.createMany({
      data: hashes.map((codeHash) => ({ userId, codeHash })),
    }),
  ]);

  return { codes };
}

/**
 * Статус набора кодов для настроек (сколько осталось).
 */
export async function getBackupCodesStatus(userId: string): Promise<BackupCodesStatus> {
  const [total, unused] = await Promise.all([
    prisma.backupCode.count({ where: { userId } }),
    prisma.backupCode.count({ where: { userId, usedAt: null } }),
  ]);
  return { total, unused };
}

export interface BackupCodeVerification {
  success: boolean;
  message: string;
}

/**
 * Проверить и РАСХОДОВАТЬ резервный код. Вызывается при верификации
 * нового устройства, когда онлайн-устройств нет.
 *
 * Важно: коды высокоэнтропийны и генерируются сервером, поэтому сравнение
 * по хешу через lookup + constant-time compare не даёт утечки по таймингу
 * (поиск по индексу либо находит запись, либо нет — без побайтового
 * сравнения, которое могло бы дать oracle).
 */
export async function verifyAndConsumeBackupCode(
  userId: string,
  code: string,
): Promise<BackupCodeVerification> {
  const normalized = normalizeBackupCode(code);
  if (normalized.length !== 10) {
    return { success: false, message: 'Invalid backup code format' };
  }

  const codeHash = hashBackupCode(normalized);

  const candidate = await prisma.backupCode.findFirst({
    where: { userId, codeHash, usedAt: null },
    select: { id: true, codeHash: true },
  });

  if (!candidate || !constantTimeHexCompare(candidate.codeHash, codeHash)) {
    return { success: false, message: 'Invalid backup code' };
  }

  // Расходуем код. updateMany с условием usedAt: null — защита от гонки:
  // при двух одновременных запросах один и тот же код сработает только один раз.
  const consumed = await prisma.backupCode.updateMany({
    where: { id: candidate.id, usedAt: null },
    data: { usedAt: new Date() },
  });

  if (consumed.count === 0) {
    // Код успел израсходовать параллельный запрос.
    return { success: false, message: 'Backup code already used' };
  }

  return { success: true, message: 'Backup code accepted' };
}
