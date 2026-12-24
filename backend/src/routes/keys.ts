/**
 * Signal Protocol Keys Routes
 *
 * Decomposed (RULES.md §1.11) from the original 1073-line module into:
 *   - keys-helpers.ts         — rate-limit presets + key validators
 *   - keys-pqxdh-publish.ts   — identity/signed-prekey publication
 *   - keys-pqxdh-fetch.ts     — one-time prekeys, bundle fetch, status
 *   - keys-devices.ts         — device key management
 *
 *   (keys-sender-keys.ts REMOVED — директива «вычищаем лишнее api», #63:
 *    SKDM ходит инлайн с WS multi_message, REST-дубли не имел вызовов.)
 *
 * Хранит ОТКРЫТЫЕ ключи для sesame синхронизации и prekey bundles.
 * НЕ хранит приватные ключи - только то что безопасно передавать.
 *
 * Security guarantees:
 * - Все приватные ключи генерируются на клиенте
 * - Сервер только валидирует и хранит публичные ключи
 * - deviceId в JWT должен соответствовать deviceId в запросе (device binding)
 * - identity key нельзя изменить после первой публикации
 * - Timestamp validation (5 minute window)
 * - User-specific HMAC secrets (compromise of one user doesn't affect others)
 */
import { FastifyInstance } from 'fastify';
import { keysPqxdhPublishRoutes } from './keys-pqxdh-publish.js';
import { keysPqxdhFetchRoutes } from './keys-pqxdh-fetch.js';
import { keysDeviceRoutes } from './keys-devices.js';

export const keysRoutes = async (fastify: FastifyInstance) => {
  await fastify.register(keysPqxdhPublishRoutes);
  await fastify.register(keysPqxdhFetchRoutes);
  await fastify.register(keysDeviceRoutes);
};
