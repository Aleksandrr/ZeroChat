import { describe, expect, it } from 'vitest';

import { sanitizeDisplayName, sanitizeGroupName, sanitizeName } from '../sanitize.js';

describe('sanitizeName', () => {
  it('keeps ordinary names untouched', () => {
    expect(sanitizeName('Alice Cooper')).toBe('Alice Cooper');
    expect(sanitizeName('Ольга Смирнова')).toBe('Ольга Смирнова');
    expect(sanitizeName('田中 太郎')).toBe('田中 太郎');
    expect(sanitizeName('emoji 😀 ok')).toBe('emoji 😀 ok');
  });

  it('strips a stored-XSS payload to harmless text', () => {
    // Classic PATT stored-XSS payload from the audit (report §5.2)
    expect(sanitizeName('<img src=x onerror=alert(1)>')).toBe('img src=x onerror=alert(1)');
    expect(sanitizeName('<script>alert(document.cookie)</script>')).toBe(
      'scriptalert(document.cookie)/script',
    );
    expect(sanitizeName('"><svg onload=alert(1)>')).toBe('"svg onload=alert(1)');
  });

  it('strips control characters and terminal escape sequences', () => {
    expect(sanitizeName('a\u0000b\u0007c')).toBe('abc');
    expect(sanitizeName('log-injection\u001B[31mred')).toBe('log-injection[31mred');
    expect(sanitizeName('del\u007Fchar')).toBe('delchar');
    // newline/tab become spaces via whitespace collapse
    expect(sanitizeName('line1\nline2\ttab')).toBe('line1 line2 tab');
  });

  it('strips zero-width and bidi override characters', () => {
    expect(sanitizeName('invi\u200Bsible')).toBe('invisible');
    expect(sanitizeName('spo\uFEFFof')).toBe('spoof');
    // RLO + LTR marks used for homograph spoofs
    expect(sanitizeName('evil\u202Egpj.com')).toBe('evilgpj.com');
    expect(sanitizeName('i\u2066sol\u2069ate')).toBe('isolate');
  });

  it('NFKC-normalizes compatibility look-alikes', () => {
    // ＥＸＡＭＰＬＥ (fullwidth) → EXAMPLE
    expect(sanitizeName('ＥＸＡＭＰＬＥ')).toBe('EXAMPLE');
    // Ligature ﬁ → fi
    expect(sanitizeName('ﬁle')).toBe('file');
  });

  it('collapses whitespace runs and trims edges', () => {
    expect(sanitizeName('   spaced    out   ')).toBe('spaced out');
    expect(sanitizeName('\t\n  mixed \r\n  whitespace ')).toBe('mixed whitespace');
  });

  it('enforces the length cap after normalization', () => {
    expect(sanitizeName('x'.repeat(120), { maxLength: 100 })).toHaveLength(100);
    expect(sanitizeName('a'.repeat(60), { maxLength: 50 })).toHaveLength(50);
    // cap applies after stripping, so stripped junk does not eat budget
    expect(sanitizeName('<'.repeat(10) + 'x'.repeat(50), { maxLength: 50 })).toBe('x'.repeat(50));
  });

  it('treats maxLength 0 as "no cap" (cap disabled, not "truncate to empty")', () => {
    expect(sanitizeName('abc', { maxLength: 0 })).toBe('abc');
    expect(sanitizeName('abcdef', { maxLength: 0 })).toBe('abcdef');
  });

  it('keeps an input EXACTLY at the cap untouched (boundary)', () => {
    expect(sanitizeName('x'.repeat(50), { maxLength: 50 })).toBe('x'.repeat(50));
    expect(sanitizeName('x'.repeat(51), { maxLength: 50 })).toBe('x'.repeat(50));
  });

  it('turns vertical tab, form feed and Unicode line separators into spaces', () => {
    // WS_CTRL_RE covers \t \n \v \f \r \u0085 \u2028 \u2029 — the \v class
    // member is the easy one to fat-finger (\V is a literal V in JS regex).
    expect(sanitizeName('a\u000Bb')).toBe('a b');
    expect(sanitizeName('a\u000Cb')).toBe('a b');
    expect(sanitizeName('a\u2028b')).toBe('a b');
    expect(sanitizeName('a\u2029b')).toBe('a b');
    // ...while the letter V stays a letter.
    expect(sanitizeName('aVb')).toBe('aVb');
  });

  it('returns empty string for unusable input', () => {
    expect(sanitizeName(null)).toBe('');
    expect(sanitizeName(undefined)).toBe('');
    expect(sanitizeName('')).toBe('');
    expect(sanitizeName('   ')).toBe('');
    expect(sanitizeName('<>')).toBe('');
    expect(sanitizeName('\u200B\u200D')).toBe('');
  });
});

describe('sanitizeDisplayName', () => {
  it('caps at 50 and neutralizes payloads', () => {
    expect(sanitizeDisplayName('Alice <bob>')).toBe('Alice bob');
    expect(sanitizeDisplayName('x'.repeat(80))).toHaveLength(50);
  });
});

describe('sanitizeGroupName', () => {
  it('caps at 100 and neutralizes payloads', () => {
    expect(sanitizeGroupName('<b>Team</b> Chat')).toBe('bTeam/b Chat');
    expect(sanitizeGroupName('y'.repeat(150))).toHaveLength(100);
  });
});
