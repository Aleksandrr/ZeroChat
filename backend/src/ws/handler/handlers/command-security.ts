/**
 * Command-bus security primitives: rate limiting + replay protection.
 *
 * Extracted from command-handlers.ts (RULES.md §1.11 decomposition by
 * responsibility): everything that guards command execution BEFORE the
 * payload is even parsed lives here.
 */
import type { CommandType } from '../../types.js';
import { getRedisClient } from '../../../redis/client.js';
import pino from 'pino';

// Structured logging (same options as the original command-handlers
// instance — kept verbatim to avoid behavior drift).
const loggerOptions: pino.LoggerOptions = {
  level: process.env['LOG_LEVEL'] || 'info',
  timestamp: pino.stdTimeFunctions.isoTime,
};
if (process.env['NODE_ENV'] !== 'production') {
  loggerOptions.transport = {
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'HH:MM:ss Z',
      ignore: 'pid,hostname',
    },
  };
}
export const commandLogger = pino(loggerOptions);

// ==================== Rate Limiting ====================

export class RateLimiter {
  private readonly defaultLimit = 20;
  private readonly defaultWindowMs = 60 * 1000; // 1 minute
  private readonly heavyLimit = 20;
  private readonly heavyWindowMs = 60 * 60 * 1000; // 1 hour

  async checkLimit(userId: string, command: CommandType, limit?: number, windowMs?: number): Promise<boolean> {
    const redis = getRedisClient();
    const limitToUse = limit || this.defaultLimit;
    const window = windowMs || this.defaultWindowMs;

    if (redis) {
      try {
        // Redis-based rate limiting with sliding window
        const key = `rate-limit:cmd:${userId}:${command}:${Math.floor(Date.now() / window)}`;
        const count = await redis.incr(key);

        if (count === 1) {
          await redis.pexpire(key, window);
        }

        return count <= limitToUse;
      } catch (error) {
        // Redis connection error - fallback to in-memory to avoid blocking commands
        console.error('[RateLimiter] Redis error, falling back to in-memory:', error instanceof Error ? error.message : error);
        return this.checkLimitInMemory(userId, command, limitToUse, window);
      }
    } else {
      // Fallback to in-memory (for development/Redis unavailable)
      return this.checkLimitInMemory(userId, command, limitToUse, window);
    }
  }

  async checkHeavyCommandLimit(userId: string): Promise<boolean> {
    const redis = getRedisClient();

    if (redis) {
      try {
        const key = `rate-limit:heavy:${userId}:${Math.floor(Date.now() / this.heavyWindowMs)}`;
        const count = await redis.incr(key);

        if (count === 1) {
          await redis.pexpire(key, this.heavyWindowMs);
        }

        return count <= this.heavyLimit;
      } catch (error) {
        // Redis connection error - fallback to in-memory to avoid blocking commands
        console.error('[RateLimiter] Redis error (heavy), falling back to in-memory:', error instanceof Error ? error.message : error);
        return this.checkHeavyCommandLimitInMemory(userId);
      }
    } else {
      return this.checkHeavyCommandLimitInMemory(userId);
    }
  }

  // In-memory fallback methods
  private memoryStore = new Map<string, { count: number; resetTime: number }>();

  private checkLimitInMemory(userId: string, command: CommandType, limit: number, windowMs: number): boolean {
    const key = `${userId}:${command}`;
    const now = Date.now();
    const record = this.memoryStore.get(key);

    if (!record || now > record.resetTime) {
      this.memoryStore.set(key, { count: 1, resetTime: now + windowMs });
      return true;
    }

    if (record.count >= limit) return false;
    record.count++;
    return true;
  }

  private checkHeavyCommandLimitInMemory(userId: string): boolean {
    const now = Date.now();
    const hourKey = `${userId}:heavy:hour`;
    const record = this.memoryStore.get(hourKey);

    if (!record || now > record.resetTime) {
      this.memoryStore.set(hourKey, { count: 1, resetTime: now + this.heavyWindowMs });
      return true;
    }

    if (record.count >= this.heavyLimit) return false;
    record.count++;
    return true;
  }
}

export const rateLimiter = new RateLimiter();

// ==================== Replay Attack Protection ====================

export class ReplayProtection {
  private commandTimestamps: Map<string, number> = new Map();
  private readonly TTL = 24 * 60 * 60 * 1000; // 24 hours
  private readonly MAX_SIZE = 10000;

  /**
   * C6 (Redis SETNX): In multi-process deployments the in-memory Map
   * is useless — each worker has its own. We use Redis SETNX with a
   * TTL when Redis is configured; otherwise we fall back to the
   * in-memory Map (dev only).
   *
   * Returns true if the commandId has been seen within the TTL.
   */
  async isDuplicate(commandId: string): Promise<boolean> {
    const redis = getRedisClient();
    if (!redis) {
      // Fallback to in-memory (dev only)
      return this.isDuplicateInMemory(commandId);
    }
    try {
      const result = await redis.set(
        `replay:${commandId}`,
        '1',
        'EX', // TTL in seconds
        Math.floor(this.TTL / 1000), // 86400
        'NX', // Only set if not exists
      );
      // ioredis returns 'OK' on success, null when the key already
      // existed (NX refused) — null means we have a duplicate.
      return result === null;
    } catch (err) {
      commandLogger.error({ err }, '[ReplayProtection] Redis error, falling back to in-memory');
      return this.isDuplicateInMemory(commandId);
    }
  }

  /**
   * In-memory fallback. O(1) eviction: when the map is full we clear
   * it wholesale instead of scanning for the oldest entry —
   * acceptable for the dev-only fallback where losing some replay
   * protection state is tolerable.
   */
  private isDuplicateInMemory(commandId: string): boolean {
    if (this.commandTimestamps.has(commandId)) {
      return true;
    }
    if (this.commandTimestamps.size >= this.MAX_SIZE) {
      this.commandTimestamps.clear();
    }
    this.commandTimestamps.set(commandId, Date.now());
    return false;
  }

  clear(): void { this.commandTimestamps.clear(); }
}

export const replayProtection = new ReplayProtection();
