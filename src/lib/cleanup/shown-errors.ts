import { withoutAddress } from '@/lib/connection-hints';
import { can, type PermissionUser } from '@/lib/permissions';

/**
 * A cleanup answer as this user may read it: an error of a removal can name the app's
 * address, which is only for those who manage the connections (as in the health check).
 */
export function cleanupAnswerFor<T>(user: PermissionUser, answer: T): T {
  if (can(user, 'settings.instances')) return answer;
  return JSON.parse(JSON.stringify(answer), (key, value) => (
    key === 'errorMessage' && typeof value === 'string' ? withoutAddress(value) : value
  ));
}
