import { describe, expect, it } from 'vitest';
import { ADMIN_ONLY_EVENT_TYPES } from '@/lib/capabilities';
import { historyScope } from '@/lib/notification-scope';

describe('historyScope', () => {
  // A playback row is stamped with the person streaming, so it would otherwise be in their list.
  it('leaves admin-only events out of a member\'s own notifications', () => {
    expect(historyScope({ id: 'm1', role: 'member' })).toEqual({ userId: 'm1', eventType: { notIn: [...ADMIN_ONLY_EVENT_TYPES] } });
    expect([...ADMIN_ONLY_EVENT_TYPES]).toContain('jellyfinPlaybackStart');
  });

  it('keeps them for an admin', () => {
    expect(JSON.stringify(historyScope({ id: 'a1', role: 'admin' }))).not.toContain('jellyfinPlaybackStart');
  });

  // An admin gets the full digest; the ones built for members are the same day again, with less in it.
  it('leaves the digests built for members out of an admin\'s list', () => {
    expect(historyScope({ id: 'a1', role: 'admin' })).toMatchObject({ NOT: { eventType: 'activityDigest', dedupeKey: { contains: '-without-' } } });
  });
});
