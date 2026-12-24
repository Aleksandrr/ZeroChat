import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { BackupCode } from '@prisma/client';

// ==================== Test-double factories ====================

function makeBackupCode(overrides: Partial<BackupCode> = {}): BackupCode {
  const base: BackupCode = {
    id: 'bc_test-id',
    userId: 'test-user-id',
    codeHash: 'a'.repeat(64),
    createdAt: new Date(),
    usedAt: null,
  };
  return Object.assign(base, overrides);
}

// Mock the prisma client - must be before imports
vi.mock('../../prisma/client', () => ({
  prisma: {
    backupCode: {
      findFirst: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn((ops: unknown[]) => Promise.all(ops)),
  },
}));

// randomBytes остаётся настоящим по умолчанию (нужен остальным тестам файла);
// тест коллизий ниже накатывает конечную очередь реализаций mockImplementationOnce
// и расходует её полностью — файл изолирован, порядок внутри файла зафиксирован.
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const realRandomBytes = actual.randomBytes;
  return {
    ...actual,
    randomBytes: vi.fn(((size: number) => realRandomBytes(size)) as typeof actual.randomBytes),
  };
});

import { randomBytes } from 'node:crypto';

import { prisma } from '../../prisma/client.js';
import {
  BACKUP_CODES_COUNT,
  generateBackupCodes,
  getBackupCodesStatus,
  hashBackupCode,
  normalizeBackupCode,
  verifyAndConsumeBackupCode,
} from '../backup-codes.js';

const mockedBackupCode = vi.mocked(prisma.backupCode);

describe('backup-codes service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('normalizeBackupCode', () => {
    it('приводит к верхнему регистру и убирает дефисы/пробелы', () => {
      expect(normalizeBackupCode('abcde-fghij')).toBe('ABCDEFGHIJ');
      expect(normalizeBackupCode(' abcde fghij ')).toBe('ABCDEFGHIJ');
      expect(normalizeBackupCode('AbCdEfGhIj')).toBe('ABCDEFGHIJ');
    });

    it('выбрасывает символы вне алфавита (вкл. кириллицу)', () => {
      // «е» здесь кириллическая — нормализация обязана её выбросить
      expect(normalizeBackupCode('abcdе-fg!ij')).toBe('ABCDFGIJ');
      expect(normalizeBackupCode('ABCDEFG-IJ!!')).toBe('ABCDEFGIJ');
    });
  });

  describe('hashBackupCode', () => {
    it('является SHA-256 от utf-8 байтов нормализованного кода (точное значение)', () => {
      // Независимая эталонная реализация на месте — фиксирует и алгоритм,
      // и кодировку входа (mutation iter #67).
      const expected = createHash('sha256').update('ABCDEFGHIJ', 'utf8').digest('hex');
      expect(hashBackupCode('ABCDEFGHIJ')).toBe(expected);
    });
  });

  describe('generateBackupCodes', () => {
    it('генерирует 8 уникальных кодов формата XXXXX-XXXXX', async () => {
      const { codes } = await generateBackupCodes('user-1');
      expect(codes).toHaveLength(BACKUP_CODES_COUNT);
      for (const code of codes) {
        expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);
      }
      expect(new Set(codes).size).toBe(codes.length);
    });

    it('аннулирует прежние коды и пишет в БД ТОЛЬКО хеши (P0-1: без открытого текста)', async () => {
      const { codes } = await generateBackupCodes('user-1');

      expect(mockedBackupCode.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
      expect(mockedBackupCode.createMany).toHaveBeenCalledTimes(1);

      const createArgs = mockedBackupCode.createMany.mock.calls[0]![0] as { data: Array<{ userId: string; codeHash: string }> };
      expect(createArgs.data).toHaveLength(BACKUP_CODES_COUNT);
      // В БД нет ни одного открытого кода — только SHA-256 hex
      for (const row of createArgs.data) {
        expect(row.userId).toBe('user-1');
        expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
        expect(codes.includes(row.codeHash)).toBe(false);
      }
      // Хеши соответствуют нормализованным кодам
      const expectedHashes = new Set(codes.map((c) => hashBackupCode(normalizeBackupCode(c))));
      for (const row of createArgs.data) {
        expect(expectedHashes.has(row.codeHash)).toBe(true);
      }
    });
  });

  describe('getBackupCodesStatus', () => {
    it('возвращает total и unused, опрашивая оба счётчика точными фильтрами', async () => {
      mockedBackupCode.count
        .mockResolvedValueOnce(8)
        .mockResolvedValueOnce(3);

      const status = await getBackupCodesStatus('user-1');
      expect(status).toEqual({ total: 8, unused: 3 });
      // Первый count — все коды пользователя, второй — только неиспользованные
      expect(mockedBackupCode.count).toHaveBeenNthCalledWith(1, { where: { userId: 'user-1' } });
      expect(mockedBackupCode.count).toHaveBeenNthCalledWith(2, { where: { userId: 'user-1', usedAt: null } });
    });
  });

  describe('verifyAndConsumeBackupCode', () => {
    it('принимает валидный код в любом формате ввода и расходует его', async () => {
      const code = 'ABCDE-FGHJK';
      const codeHash = hashBackupCode(normalizeBackupCode(code));
      mockedBackupCode.findFirst.mockResolvedValue(makeBackupCode({ codeHash }));
      mockedBackupCode.updateMany.mockResolvedValue({ count: 1 });

      const result = await verifyAndConsumeBackupCode('user-1', 'abcde fghjk');
      expect(result).toEqual({ success: true, message: 'Backup code accepted' });
      // Кандидат ищется точным селектом (id + hash), без лишних полей
      expect(mockedBackupCode.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-1', codeHash: expect.any(String), usedAt: null },
        select: { id: true, codeHash: true },
      });
      expect(mockedBackupCode.updateMany).toHaveBeenCalledWith({
        where: { id: 'bc_test-id', usedAt: null },
        data: { usedAt: expect.any(Date) },
      });
    });

    it('отклоняет неверный код', async () => {
      mockedBackupCode.findFirst.mockResolvedValue(null);

      const result = await verifyAndConsumeBackupCode('user-1', 'WRONG-CODEX');
      expect(result.success).toBe(false);
      expect(mockedBackupCode.updateMany).not.toHaveBeenCalled();
    });

    it('отклоняет короткий/некорректный ввод без похода в БД', async () => {
      const result = await verifyAndConsumeBackupCode('user-1', 'abc');
      expect(result).toEqual({ success: false, message: 'Invalid backup code format' });
      expect(mockedBackupCode.findFirst).not.toHaveBeenCalled();
    });

    it('отклоняет кандидата с ДРУГИМ хешем той же длины (constant-time compare не прощает)', async () => {
      const code = 'ABCDE-FGHJK';
      const computed = hashBackupCode(normalizeBackupCode(code));
      const different = 'b'.repeat(64); // та же длина, другой контент
      expect(different).not.toBe(computed);
      mockedBackupCode.findFirst.mockResolvedValue(makeBackupCode({ codeHash: different }));

      const result = await verifyAndConsumeBackupCode('user-1', code);
      expect(result).toEqual({ success: false, message: 'Invalid backup code' });
      expect(mockedBackupCode.updateMany).not.toHaveBeenCalled();
    });

    it('отклоняет нестроковый codeHash из БД (fail-closed на любой мусор драйвера)', async () => {
      mockedBackupCode.findFirst.mockResolvedValue(
        makeBackupCode({ codeHash: 12345 as unknown as string }),
      );
      const result = await verifyAndConsumeBackupCode('user-1', 'ABCDE-FGHJK');
      expect(result).toEqual({ success: false, message: 'Invalid backup code' });
    });

    it('не позволяет использовать код дважды (гонка updateMany)', async () => {
      const code = 'ABCDE-FGHJK';
      const codeHash = hashBackupCode(normalizeBackupCode(code));
      mockedBackupCode.findFirst.mockResolvedValue(makeBackupCode({ codeHash }));
      mockedBackupCode.updateMany.mockResolvedValue({ count: 0 }); // параллельный запрос уже израсходовал

      const result = await verifyAndConsumeBackupCode('user-1', code);
      expect(result.success).toBe(false);
      expect(result.message).toBe('Backup code already used');
    });

    it('не находит уже использованный код (usedAt: null в where)', async () => {
      const code = 'ABCDE-FGHJK';
      const codeHash = hashBackupCode(normalizeBackupCode(code));
      mockedBackupCode.findFirst.mockResolvedValue(null);

      const result = await verifyAndConsumeBackupCode('user-1', code);
      expect(result.success).toBe(false);

      const where = mockedBackupCode.findFirst.mock.calls[0]![0] as { where: { userId: string; codeHash: string; usedAt: null } };
      expect(where.where.usedAt).toBeNull();
      expect(where.where.userId).toBe('user-1');
      expect(where.where.codeHash).toBe(codeHash);
    });
  });

  describe('генерация при коллизиях (mutation iter #67)', () => {
    it('перегенерирует дубликаты, пока не наберёт 8 уникальных кодов', async () => {
      const mockedRandom = vi.mocked(randomBytes);
      // Детерминированная очередь: первые два вызова дают ОДИНАКОВЫЙ буфер
      // (код-дубликат), далее — уникальные. 9 вызовов = 9 сгенерированных
      // кодов, из которых 8 уникальных попадают в набор.
      const buf = (fill: number) => Buffer.alloc(10, fill);
      for (const fill of [7, 7, 8, 9, 10, 11, 12, 13, 14]) {
        mockedRandom.mockImplementationOnce(() => buf(fill));
      }

      const { codes } = await generateBackupCodes('user-1');

      expect(codes).toHaveLength(8);
      expect(new Set(codes).size).toBe(8); // дубль не прошёл
      // Все 9 вызовов расходованы очередью
      expect(mockedRandom).toHaveBeenCalledTimes(9);
      // В createMany попали хеши ровно 8 уникальных нормализованных кодов
      const createArgs = mockedBackupCode.createMany.mock.calls[0]![0] as { data: Array<{ codeHash: string }> };
      expect(createArgs.data).toHaveLength(8);
      const expected = new Set(codes.map((c) => hashBackupCode(normalizeBackupCode(c))));
      expect(createArgs.data.every((row) => expected.has(row.codeHash))).toBe(true);
    });
  });
});
