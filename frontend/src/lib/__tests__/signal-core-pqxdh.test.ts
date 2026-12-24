/**
 * Signal core unit tests — PQXDH secret derivation.
 *
 * Regression suite for the derivePQXDHSecret Promise.slice bugfix
 * (iterating a Promise instead of the resolved Uint8Array crashed the
 * PQXDH handshake for every fresh session). Decomposed from
 * signal-core.test.ts (RULES.md §1.11).
 */

import { describe, expect, it } from 'vitest';

import { derivePQXDHSecret } from '@/lib/signal/core/pqxdh';

describe('signal/core/pqxdh — derivePQXDHSecret (регрессия багфикса Promise.slice)', () => {
  // Регрессионный тест: до типизации файла derivePQXDHSecret звала
  // .slice() на Promise (sha512) и падала TypeError. Функция обязана
  // вернуть 32 байта SHA-512 от конкатенации трёх входов.
  it('resolves to 32 bytes (does not call .slice on a Promise)', async () => {
    const x3dhSecret = crypto.getRandomValues(new Uint8Array(32));
    const kyberCiphertext = crypto.getRandomValues(new Uint8Array(1568));
    const kyberSecret = crypto.getRandomValues(new Uint8Array(32));

    const derived = await derivePQXDHSecret(x3dhSecret, kyberCiphertext, kyberSecret);
    expect(derived).toBeInstanceOf(Uint8Array);
    expect(derived.length).toBe(32);
  });

  it('matches a reference SHA-512(concat).slice(0, 32) computation', async () => {
    const x3dhSecret = new Uint8Array(32).fill(0x11);
    const kyberCiphertext = new Uint8Array(64).fill(0x22);
    const kyberSecret = new Uint8Array(32).fill(0x33);

    const concat = new Uint8Array(x3dhSecret.length + kyberCiphertext.length + kyberSecret.length);
    concat.set(x3dhSecret, 0);
    concat.set(kyberCiphertext, x3dhSecret.length);
    concat.set(kyberSecret, x3dhSecret.length + kyberCiphertext.length);
    const reference = new Uint8Array(await crypto.subtle.digest('SHA-512', concat)).slice(0, 32);

    const derived = await derivePQXDHSecret(x3dhSecret, kyberCiphertext, kyberSecret);
    expect(Array.from(derived)).toEqual(Array.from(reference));
  });
});
