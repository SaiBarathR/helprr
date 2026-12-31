import { getRedisClient } from '@/lib/redis';

export interface UserQuota {
  /** Redis key prefix, unique to what is counted. */
  name: string;
  max: number;
  windowMs: number;
}

/** What this user spent in this window, `amount` included. Null without Redis. */
async function countSpent({ name, windowMs }: UserQuota, userId: string, amount: number): Promise<number | null> {
  try {
    const redis = await getRedisClient();
    const key = `${name}:${userId}:${Math.floor(Date.now() / windowMs)}`;
    // One MULTI, so the key never outlives its window without an expiry.
    const [total] = await redis.multi().incrBy(key, amount).expire(key, Math.ceil((2 * windowMs) / 1000)).exec();
    return Number(total);
  } catch {
    return null;
  }
}

// Without Redis, spending is counted in this process. An entry of a past
// window is dropped the next time anything is counted.
const localSpent = new Map<string, { total: number; endsAt: number }>();

function countSpentLocally({ name, windowMs }: UserQuota, userId: string, amount: number): number {
  const now = Date.now();
  for (const [key, entry] of localSpent) {
    if (entry.endsAt <= now) localSpent.delete(key);
  }
  const window = Math.floor(now / windowMs);
  const key = `${name}:${userId}:${window}`;
  const total = (localSpent.get(key)?.total ?? 0) + amount;
  localSpent.set(key, { total, endsAt: (window + 1) * windowMs });
  return total;
}

/**
 * Take `amount` from a signed-in user's quota for the current window; false
 * when it is spent. For runaway clients and abuse by someone already signed
 * in: it keeps working without Redis, unlike the sign-in limits, which refuse.
 */
export async function takeUserQuota(quota: UserQuota, userId: string, amount = 1): Promise<boolean> {
  const spent = (await countSpent(quota, userId, amount)) ?? countSpentLocally(quota, userId, amount);
  return spent <= quota.max;
}
