import { Prisma } from '@prisma/client';

/**
 * Prisma JSON columns require `Prisma.InputJsonValue`. Our payload/metadata
 * interfaces carry no index signatures, so TypeScript refuses direct casts;
 * narrow through `unknown` instead — at runtime these values are plain
 * JSON-serializable objects.
 */
export function asJson(value: unknown): Prisma.InputJsonValue {
  return value as unknown as Prisma.InputJsonValue;
}
