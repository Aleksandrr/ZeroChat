/**
 * Общий структурный логгер бэкенда (pino).
 *
 * Заменяет россыпь console.log в WS-хендлерах и инфраструктуре:
 *  - уровень управляется LOG_LEVEL (по умолчанию info — в проде debug-шум
 *    не пишется);
 *  - в dev включается pino-pretty для читаемого вывода.
 *
 * command-handlers хранит собственный инстанс с теми же опциями —
 * консолидация всех инстансов на этот модуль делалась бы шире, чем
 * задача «убрать no-console»: там логгер ужеtyped под command-метрики.
 */

import pino from 'pino';

const loggerOptions: pino.LoggerOptions = {
  level: process.env['LOG_LEVEL'] || 'info',
  timestamp: pino.stdTimeFunctions.isoTime,
};

if (process.env['NODE_ENV'] !== 'production') {
  loggerOptions.transport = {
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'SYS:HH:MM:ss',
      ignore: 'pid,hostname',
    },
  };
}

export const logger = pino(loggerOptions);
