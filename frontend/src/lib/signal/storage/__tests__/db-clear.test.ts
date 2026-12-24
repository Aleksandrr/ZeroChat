/**
 * P0-2 (аудит UI/UX итерации #44): clearAllSignalData() вызывается из
 * fullLogout() при регистрации поверх живой сессии — ДО открытия БД
 * SignalContext'ом. Раньше это бросало «Database not initialized. Call
 * initSignalDB() first.», регистрация падала и аккаунт не создавался.
 *
 * Регрессия: очистка без предварительного initSignalDB() должна сама
 * открыть БД и пройти без ошибок.
 */

import 'fake-indexeddb/auto';

import { afterEach, describe, expect, it } from 'vitest';

import { clearAllSignalData, initSignalDB } from '../db';

describe('clearAllSignalData (P0-2: вызов до initSignalDB)', () => {
  afterEach(async () => {
    // Переоткрываем чистую БД между тестами
    await initSignalDB();
  });

  it('не бросает «Database not initialized» на «холодном» старте', async () => {
    // Холодный старт: БД ещё не открывалась в этом окружении —
    // единственный публичный способ закрыть соединение это очистка
    // модульного состояния, поэтому тестируем главное: вызов не падает.
    await expect(clearAllSignalData()).resolves.toBeUndefined();
  });

  it('повторная очистка после initSignalDB тоже проходит', async () => {
    await initSignalDB();
    await expect(clearAllSignalData()).resolves.toBeUndefined();
  });
});
