import { expect, it } from 'vitest';
import { receivableEventTypes } from './requests';

const member = (permissions: Record<string, boolean>) => receivableEventTypes({ role: 'member', template: 'member', permissions } as never);

it('offers only the events whose senders would reach this person', () => {
  const all = member({});
  expect(all).toEqual(expect.arrayContaining(['watchingNewEpisode', 'imported', 'upgraded']));
  expect(all).not.toContain('requestCreated');
  expect(member({ 'notify.health': true })).not.toContain('databaseBackup');

  const moviesOnly = member({ 'series.view': false, 'music.view': false });
  expect(moviesOnly).toEqual(expect.arrayContaining(['imported', 'upgraded', 'watchlistAvailable']));
  expect(moviesOnly).not.toContain('watchingNewEpisode');

  const musicOnly = member({ 'series.view': false, 'movies.view': false, 'music.view': true });
  expect(musicOnly).toContain('imported');
  for (const type of ['upgraded', 'titleAdded', 'leavingSoon', 'watchlistAvailable', 'tonightPickInvite']) expect(musicOnly).not.toContain(type);

  expect(receivableEventTypes({ role: 'admin', template: 'admin', permissions: {} } as never)).toEqual(expect.arrayContaining(['requestCreated', 'watchingNewEpisode']));
});
