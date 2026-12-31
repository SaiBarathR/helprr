import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getQueryClient } from '@/lib/query-client';

beforeEach(() => {
  vi.stubGlobal('navigator', { onLine: false });
  onlineManager.setOnline(false);
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

it('fails an action tapped offline at once, says why, and never sends it later', async () => {
  const send = vi.fn(async () => { throw new TypeError('Load failed'); });
  const onError = vi.fn();
  const mutation = getQueryClient().getMutationCache().build(getQueryClient(), { mutationFn: send, onError });

  await expect(mutation.execute(undefined)).rejects.toThrow("You're offline");
  expect(onError.mock.calls[0][0].message).toBe("You're offline");

  onlineManager.setOnline(true);
  await getQueryClient().resumePausedMutations();
  expect(send).toHaveBeenCalledTimes(1);
});

it('keeps the message of anything that is not a lost connection', async () => {
  const mutation = getQueryClient().getMutationCache().build(getQueryClient(), { mutationFn: async () => { throw new Error('Name is taken'); } });
  await expect(mutation.execute(undefined)).rejects.toThrow('Name is taken');
});
