/**
 * Shared wiring for the /devices route family: fastify wsManager
 * augmentation, the Problem-Details auth pre-handler.
 * Extracted from routes/devices.ts (RULES.md §1.11).
 */
import { FastifyRequest, FastifyReply } from 'fastify';
import { verifyAccessToken } from '../utils/jwt.js';
import { createProblemDetails } from '../utils/shared.js';
import type { WebSocketManager } from '../ws/manager.js';

// Расширение типов Fastify для добавления wsManager
declare module 'fastify' {
  interface FastifyInstance {
    wsManager: WebSocketManager;
  }
}

// Pre-handler для аутентификации
export const authPreHandler = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
  try {
    const authHeader = request.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.code(401).send(createProblemDetails(
        'Unauthorized',
        401,
        'No token provided'
      ));
    }

    const token = authHeader.substring(7);
    const decoded = verifyAccessToken(token);
    request.user = decoded;
  } catch {
    return reply.code(401).send(createProblemDetails(
      'Unauthorized',
      401,
      'Invalid token'
    ));
  }
};
