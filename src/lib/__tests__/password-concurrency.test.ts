import { expect, it, vi } from 'vitest';

const runs = vi.hoisted(() => ({ now: 0, most: 0 }));
vi.mock('node:crypto', async (importOriginal) => {
  const crypto = await importOriginal<typeof import('node:crypto')>();
  const scrypt = (...args: Parameters<typeof crypto.scrypt>) => {
    runs.most = Math.max(runs.most, ++runs.now);
    const done = args.pop() as (error: Error | null, key: Buffer) => void;
    Reflect.apply(crypto.scrypt, crypto, [...args, (error: Error | null, key: Buffer) => { runs.now--; done(error, key); }]);
  };
  return { ...crypto, default: crypto, scrypt };
});

import { hashPassword, verifyPasswordHash } from '@/lib/password';

it('hashes at most four passwords at once, and every one gets its turn', async () => {
  const hashes = await Promise.all(Array.from({ length: 10 }, (_, i) => hashPassword(`password-${i}`)));
  expect(runs).toEqual({ now: 0, most: 4 });
  const answers = await Promise.all(hashes.map((hash, i) => verifyPasswordHash(i === 3 ? 'wrong' : `password-${i}`, hash)));
  expect(answers).toEqual(hashes.map((_, i) => i !== 3));
  expect(runs).toEqual({ now: 0, most: 4 });
});
