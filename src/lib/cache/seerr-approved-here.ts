import { getRedisClient } from '@/lib/redis';
import { logger } from '@/lib/logger';

// A request approved in Helprr reaches Seerr only then, already approved, and the next Seerr poll
// finds it as new. The approvers were told when the member sent it, so the poll skips these.
const key = (requestId: number) => `helprr:seerr:approved-here:${requestId}`;
// Outlasts a long Seerr outage between the approval and the next poll that works.
const TTL_SECONDS = 24 * 60 * 60;

/** Best-effort: without Redis the approvers get one notice too many. */
export async function rememberApprovedHere(requestId: number): Promise<void> {
  try {
    await (await getRedisClient()).set(key(requestId), '1', { EX: TTL_SECONDS });
  } catch (error) {
    logger.debug('Could not remember an approved request', { requestId, error }, { scope: 'seerr' });
  }
}

export async function wasApprovedHere(requestId: number): Promise<boolean> {
  try {
    return (await (await getRedisClient()).get(key(requestId))) !== null;
  } catch {
    return false;
  }
}
