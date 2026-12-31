// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/components/jellyfin-streaming/playback-provider', () => ({ useJellyfinPlaybackState: () => ({ playItem: vi.fn() }) }));
vi.mock('@/components/jellyfin-streaming/watch-top-bar', () => ({ WatchTopBar: () => null }));
vi.mock('@/lib/date-format', () => ({ formatTime: (date: Date) => date.toISOString().slice(11, 16) }));

import LiveTvPage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = (time: string) => `2026-12-31T${time}:00.000Z`;
const show = (Name: string, start: string, end: string) => ({ Id: Name, Name, ChannelId: 'c1', StartDate: at(start), EndDate: at(end) });
const answer = (programs: unknown[], current: unknown) => ({
  linked: true, recordings: [], programs, channels: [{ Id: 'c1', Name: 'One', Type: 'TvChannel', CurrentProgram: current }],
});

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const fetchMock = vi.fn();
const reply = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(at('10:10')));
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function open() {
  await act(async () => root.render(<QueryClientProvider client={client}><LiveTvPage /></QueryClientProvider>));
  await pass(10);
}

const news = show('News', '10:00', '10:12');

it('moves to the next show when the current one ends, without asking the server', async () => {
  reply(answer([news, show('Film', '10:12', '12:00'), show('Late', '12:00', '13:00')], news));
  await open();
  expect(host.textContent).toContain('10:00 News');
  expect(host.textContent).toContain('Next 10:12 · Film');
  await pass(3 * 60_000);
  expect(host.textContent).toContain('10:12 Film');
  expect(host.textContent).toContain('Next 12:00 · Late');
  expect(host.textContent).not.toContain('News');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('does not call a show that already ended the current one', async () => {
  reply(answer([show('Old', '09:00', '10:00'), show('Film', '11:00', '12:00')], undefined));
  await open();
  expect(host.textContent).toContain('Live channel');
  expect(host.textContent).toContain('Next 11:00 · Film');
});

it('asks for a new guide while open, and keeps the list when that fails', async () => {
  reply(answer([news], news));
  await open();
  reply({ error: 'down' }, 502);
  await pass(5 * 60_000 + 1000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('One');
  expect(host.textContent).not.toContain("Couldn't load");
  reply(answer([show('Fresh', '10:12', '11:00')], undefined));
  await pass(5 * 60_000);
  expect(host.textContent).toContain('10:12 Fresh');
});
