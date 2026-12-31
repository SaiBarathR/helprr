// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('@/components/jellyfin/watch-status-provider', () => ({ hasWatchLookupIdentity: () => false, useWatchLookup: () => () => undefined }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import { MediaOverviewItem } from '@/components/media/media-overview';

// With several Radarrs a long title squeezed the name down to "R…". jsdom has no layout, so this checks the class.
it('lets a long title give way before the instance name', () => {
  render(<MediaOverviewItem title="A very long movie title" year={2008} images={[]} href="/movies/1" type="movie" monitored visibleFields={['title', 'year']} instanceLabel="Radarr" />);
  expect(screen.getByText('Radarr').classList.contains('shrink-0')).toBe(true);
  expect(screen.getByText('A very long movie title').classList.contains('truncate')).toBe(true);
});
