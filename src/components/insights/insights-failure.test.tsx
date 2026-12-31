// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import { DownloadSuccessCard } from './download-success-card';
import { JellyfinLibrariesCard } from './jellyfin-libraries-card';
import { TopIndexersCard } from './top-indexers-card';
import { WatchStatsSection } from './watch-stats-section';

let respond: () => Response;
beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => respond())));

const range = { from: '2026-12-01', to: '2026-12-31', days: 31 };
const show = (card: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{card}</QueryClientProvider>);

it('says the data could not be loaded, and can ask again', async () => {
  respond = () => Response.json({ error: 'No app answered' }, { status: 502 });
  show(<DownloadSuccessCard range={range} />);
  expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load this.");
  respond = () => Response.json({ perDay: [], totals: { grabbed: 0, imported: 0, failed: 0 }, successRate: null });
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No download history for this range.')).toBeTruthy();
});

it('does not claim nothing was watched when Jellyfin is down', async () => {
  respond = () => Response.json({ error: 'Failed to fetch' }, { status: 500 });
  show(<WatchStatsSection range={range} />);
  expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load this.");
  expect(screen.queryByText('No playback recorded in this range.')).toBeNull();
});

it('keeps the plain empty text for an app that was never added', async () => {
  respond = () => Response.json({ error: 'Prowlarr is not configured. Please add a Prowlarr connection in Settings.' }, { status: 500 });
  show(<TopIndexersCard range={range} />);
  expect(await screen.findByText('No Prowlarr indexer activity for this range.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('says which Jellyfin library could not be counted', async () => {
  const lib = { type: 'movies', paths: [], enabled: true };
  respond = () => Response.json({ totalItems: 12, libraries: [
    { ...lib, id: 'a', name: 'Films', itemCount: 12, metrics: [{ label: 'Movies', value: 12 }] },
    { ...lib, id: 'b', name: 'Shows', itemCount: null, metrics: [] },
  ] });
  show(<JellyfinLibrariesCard />);
  expect(await screen.findByText('12 movies')).toBeTruthy();
  expect(screen.getAllByText("Couldn't count this library")).toHaveLength(1);
});

it('asks Prowlarr for the days of this device, not of UTC', async () => {
  vi.stubEnv('TZ', 'Asia/Kolkata');
  respond = () => Response.json({ indexers: [] });
  show(<TopIndexersCard range={range} />);
  await screen.findByText('No Prowlarr indexer activity for this range.');
  expect(vi.mocked(fetch).mock.calls[0][0]).toContain(encodeURIComponent('2026-11-30T18:30:00.000Z'));
  vi.unstubAllEnvs();
});
