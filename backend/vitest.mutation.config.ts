import { defineConfig } from 'vitest/config';

// Отдельная конфигурация vitest для мутационного прогона (RULES.md, Прил. Д —
// mutator). Отличия от боевой vitest.config.ts:
//   1. Включаются ТОЛЬКО тесты, безопасные при параллельных воркерах Stryker:
//      чистые unit-файлы и сервисы с vi.mock prisma. Интеграционные файлы на
//      реальных БД (buildTestApp дропает/создаёт БД с фиксированным именем)
//      и сьюты tests/** (спавн серверов на фиксированных портах) исключены:
//      два воркера на одной БД/порту ломают друг друга и дают ложные
//      результаты «убийства» мутантов. Покрытие этих путей остаётся за
//      обычным прогоном витеста и живым E2E.
//   2. fileParallelism включён: в этом наборе нет разделяемых ресурсов,
//      сухой прогон Stryker ускоряется.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: [
      'src/utils/__tests__/jwt.test.ts',
      'src/utils/__tests__/jwt-rotation.test.ts',
      'src/utils/__tests__/crypto-at-rest.test.ts',
      'src/utils/__tests__/password.test.ts',
      'src/utils/__tests__/password-timing.test.ts',
      'src/utils/__tests__/sanitize.test.ts',
      'src/utils/__tests__/login-guard.test.ts',
      'src/services/__tests__/auth.test.ts',
      'src/services/__tests__/backup-codes.test.ts',
      'src/services/__tests__/avatar-at-rest.test.ts',
      'src/services/__tests__/avatar-validation.test.ts',
      'src/services/__tests__/crypto-utils.test.ts',
      'src/routes/__tests__/keys-helpers.test.ts',
    ],
    pool: 'forks',
    isolate: true,
    fileParallelism: true,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
