export { formatBytes } from '../utils/shared.js';
import { formatBytes } from '../utils/shared.js';
/**
 * Storage Quota Service — релей-буфер оффлайн-доставки (НЕ пользовательское
 * хранилище; директива владельца 2026-09-19: хранение медиа — только на
 * девайсах, у каждого своя LRU-квота кэша).
 *
 * Квота применяется только к:
 * - Зашифрованным сообщениям (encrypted = true)
 * - Pending сообщениям (metadata->>'pendingDeviceId' IS NOT NULL)
 * - Медиа-объектам, ещё не доставленным всем устройствам (доставленные
 *   удаляются релеем автоматически — см. services/media.ts)
 *
 * Лимит: 1 GB на пользователя — это анти-абьюз граница ТРАНЗИТНОГО буфера
 * (pending-сообщения + недоставленные блобы), а не аккаунтовое хранилище:
 * после доставки/TTL байты покидают сумму сами.
 */

import { prisma } from '../prisma/client.js';

// ==================== Constants ====================

export const STORAGE_QUOTA = {
  MAX_BYTES: 1073741824, // 1 GB in bytes
  MAX_GB: 1,
} as const;

// ==================== Types ====================

export interface QuotaInfo {
  usedBytes: number;
  maxBytes: number;
  availableBytes: number;
  percentUsed: number;
}

export interface QuotaCheckResult {
  allowed: boolean;
  currentUsage: number;
  newUsage: number;
  maxBytes: number;
  availableBytes: number;
  exceededBy: number | undefined;
}

// ==================== Main Functions ====================

/**
 * Получает информацию о квоте хранилища пользователя
 * 
 * Подсчитывает суммарный размер всех pending сообщений (encrypted + metadata.pendingDeviceId IS NOT NULL)
 * 
 * @param userId - ID пользователя
 * @returns QuotaInfo с использованием и лимитом
 */
export async function getUserStorageQuota(userId: string): Promise<QuotaInfo> {
  // Используем raw query для подсчета, так как JSON фильтры сложны в типизированном Prisma.
  //
  // SECURITY (audit rec. P1-2): начиная с медиа-канала квота учитывает и
  // streamed media objects (media_objects.size по владельцу) — иначе
  // 1 GB offline-доставки можно было бы бесконечно дополнять файлами
  // через POST /api/media.
  const result = await prisma.$queryRaw<{ used_bytes: bigint }[]>`
    SELECT (
      COALESCE((
        SELECT SUM(COALESCE("payloadSize", LENGTH(content)))
        FROM messages
        WHERE "authorId" = ${userId}
          AND encrypted = true
          AND metadata->>'pendingDeviceId' IS NOT NULL
      ), 0)
      +
      COALESCE((
        SELECT SUM(size)
        FROM media_objects
        WHERE "ownerId" = ${userId}
      ), 0)
    ) as used_bytes
  `;

  const usedBytes = Number(result[0]?.used_bytes || 0);
  const availableBytes = Math.max(0, STORAGE_QUOTA.MAX_BYTES - usedBytes);
  const percentUsed = (usedBytes / STORAGE_QUOTA.MAX_BYTES) * 100;

  return {
    usedBytes,
    maxBytes: STORAGE_QUOTA.MAX_BYTES,
    availableBytes,
    percentUsed: Math.round(percentUsed * 100) / 100, // Округляем до 2 знаков
  };
}

/**
 * Проверяет квоту перед отправкой нового сообщения
 * 
 * @param userId - ID отправителя
 * @param newPayloadSize - Размер нового сообщения в байтах
 * @returns QuotaCheckResult с результатом проверки
 */
export async function checkQuotaBeforeSend(
  userId: string,
  newPayloadSize: number
): Promise<QuotaCheckResult> {
  const quota = await getUserStorageQuota(userId);
  const newUsage = quota.usedBytes + newPayloadSize;
  const allowed = newUsage <= STORAGE_QUOTA.MAX_BYTES;

  return {
    allowed,
    currentUsage: quota.usedBytes,
    newUsage,
    maxBytes: STORAGE_QUOTA.MAX_BYTES,
    availableBytes: quota.availableBytes,
    exceededBy: allowed ? undefined : newUsage - STORAGE_QUOTA.MAX_BYTES,
  };
}

/**
 * Проверяет квоту для множества сообщений (batch check)
 * Полезно при отправке сообщений с вложениями на несколько устройств
 * 
 * @param userId - ID отправителя
 * @param totalPayloadSize - Суммарный размер всех сообщений в байтах
 * @returns QuotaCheckResult с результатом проверки
 */
export async function checkQuotaForBatch(
  userId: string,
  totalPayloadSize: number
): Promise<QuotaCheckResult> {
  return checkQuotaBeforeSend(userId, totalPayloadSize);
}

/**
 * Форматирует размер в байтах в человекочитаемый формат
 */

/**
 * Проверяет, может ли пользователь отправить сообщения с указанными вложениями
 * 
 * @param userId - ID отправителя
 * @param attachmentSizes - Массив размеров вложений в байтах
 * @param messageCount - Количество сообщений (для multi-device)
 * @returns QuotaCheckResult с результатом проверки
 */
export async function canSendWithAttachments(
  userId: string,
  attachmentSizes: number[],
  messageCount: number = 1
): Promise<QuotaCheckResult> {
  const totalAttachmentSize = attachmentSizes.reduce((sum, size) => sum + size, 0);
  // Предполагаем, что каждая копия сообщения для разных устройств имеет примерно одинаковый размер
  const estimatedPayloadSize = totalAttachmentSize * messageCount;
  
  return checkQuotaBeforeSend(userId, estimatedPayloadSize);
}

// ==================== Error Classes ====================

export class StorageQuotaExceededError extends Error {
  public readonly code = 'STORAGE_QUOTA_EXCEEDED';
  public readonly quotaInfo: QuotaInfo;

  constructor(quotaInfo: QuotaInfo, message?: string) {
    super(
      message || 
      `Storage quota exceeded: ${formatBytes(quotaInfo.usedBytes)} used of ${formatBytes(quotaInfo.maxBytes)}`
    );
    this.name = 'StorageQuotaExceededError';
    this.quotaInfo = quotaInfo;
  }
}
