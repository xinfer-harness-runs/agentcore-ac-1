import { describe, expect, it } from 'vitest';
import { generateCode, hashPassword, verifyPassword, verifyTokenShape } from '../../src/server/auth.js';

describe('account secrets', () => {
  it('hashes passwords with a salt and verifies them', () => {
    const first = hashPassword('correct horse');
    const second = hashPassword('correct horse');
    expect(first).not.toBe(second);
    expect(verifyPassword('correct horse', first)).toBe(true);
    expect(verifyPassword('wrong', first)).toBe(false);
    expect(verifyPassword('correct horse', 'not-a-hash')).toBe(false);
  });

  it('makes six-digit codes', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateCode();
      expect(code).toMatch(/^\d{6}$/);
    }
  });

  it('recognises only well-formed bearer tokens', () => {
    expect(verifyTokenShape('st_abc')).toBe(true);
    expect(verifyTokenShape('bearer nope')).toBe(false);
    expect(verifyTokenShape('')).toBe(false);
  });
});