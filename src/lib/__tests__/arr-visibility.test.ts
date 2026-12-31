import { describe, expect, it } from 'vitest';
import { hiddenArrKey, visibleArrSources } from '@/lib/arr-visibility';

const member = (permissions: Record<string, boolean>) => ({ role: 'member', template: 'member', permissions }) as never;

describe('visibleArrSources', () => {
  it('gives admins and default members every app, in one order, under the plain cache key', () => {
    for (const user of [{ role: 'admin', template: 'admin', permissions: { 'series.view': false } } as never, member({})]) {
      expect(visibleArrSources(user)).toEqual(['sonarr', 'radarr', 'lidarr']);
      expect(hiddenArrKey(visibleArrSources(user))).toBe('');
    }
  });

  it('leaves an app out without its library view, under a key of its own', () => {
    expect(visibleArrSources(member({ 'series.view': false }))).toEqual(['radarr', 'lidarr']);
    const hidden: Record<string, boolean>[] = [{ 'series.view': false }, { 'movies.view': false }, { 'music.view': false }, { 'series.view': false, 'movies.view': false }];
    const keys = hidden.map((permissions) => hiddenArrKey(visibleArrSources(member(permissions))));
    expect(keys).toEqual([':no-sonarr', ':no-radarr', ':no-lidarr', ':no-sonarr:no-radarr']);
  });
});
