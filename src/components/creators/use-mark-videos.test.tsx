// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveFile } from './file-types';

const mocks = vi.hoisted(() => ({ me: {} as { jellyfinLinked: boolean; capabilities: Record<string, boolean> } }));
vi.mock('@/components/permission-provider', () => ({
  useMe: () => mocks.me,
  hasCapability: (me: typeof mocks.me, capability: string) => me.capabilities[capability] === true,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from 'sonner';
import { CreatorPlatformProvider } from './platform';
import { fileTarget, markMessage, useMarkVideos, type MarkTarget } from './use-mark-videos';
import { useSeenOnOpen } from './use-video-states';

const saved: MarkTarget = { id: 'saved', jellyfinItemId: 'item', seen: false, watched: false };
const plain: MarkTarget = { id: 'plain', jellyfinItemId: null, seen: false, watched: false };
const file = (videoId: string) => ({ id: `f-${videoId}`, videoId, seen: false, watchedAt: null }) as ArchiveFile;

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [url, JSON.parse(String(init!.body))]);

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['twitch', 'files', 'list'], { pages: [{ files: [file('saved'), file('plain')] }], pageParams: [1] });
  client.setQueryData(['twitch', 'files', 'groups', 'x'], { pages: [{ groups: [{ files: [file('saved')] }] }], pageParams: [1] });
  client.setQueryData(['twitch', 'video-states', 'saved,plain'], { saved: { seen: false, watched: false }, plain: { seen: false, watched: false } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}><CreatorPlatformProvider platform="twitch">{children}</CreatorPlatformProvider></QueryClientProvider>
  );
  const row = (videoId: string) => client.getQueryData<{ pages: Array<{ files: ArchiveFile[] }> }>(['twitch', 'files', 'list'])!
    .pages[0].files.find((item) => item.videoId === videoId)!;
  return { client, wrapper, row, ...renderHook(() => useMarkVideos(), { wrapper }) };
}

beforeEach(() => {
  mocks.me = { jellyfinLinked: true, capabilities: { 'jellyfin.watchedState': true } };
  vi.stubGlobal('fetch', vi.fn(async () => answer({ results: [] })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('what the action is called', () => {
  it('says watched only where Jellyfin will be told', () => {
    const { result } = setup();
    expect(result.current.actionFor(saved).label).toBe('Mark as watched');
    expect(result.current.actionFor({ ...saved, watched: true }).label).toBe('Mark as unwatched');
    expect(result.current.actionFor(plain).label).toBe('Mark seen');
    expect(result.current.actionFor({ ...plain, seen: true }).label).toBe('Mark unseen');
    // Seen in Helprr is not watched in Jellyfin.
    expect(result.current.actionFor({ ...saved, seen: true }).label).toBe('Mark as watched');
  });

  it('only offers seen for a video the viewer cannot open in Jellyfin', () => {
    const { result } = setup();
    const hidden = fileTarget({ ...file('saved'), jellyfinItemId: 'item', hiddenInJellyfin: true });
    expect(result.current.actionFor(hidden).label).toBe('Mark seen');
  });

  it.each([
    ['without a linked account', { jellyfinLinked: false, capabilities: { 'jellyfin.watchedState': true } }],
    ['without the permission', { jellyfinLinked: true, capabilities: {} }],
  ])('only offers seen %s', async (_name, me) => {
    mocks.me = me;
    const { result } = setup();
    const action = result.current.actionFor(saved);
    expect(action.label).toBe('Mark seen');
    act(() => action.onSelect?.());
    await waitFor(() => expect(posts()).toEqual([['/api/twitch/videos/state', { value: true, watched: [], seen: ['saved'] }]]));
  });

  it('names both kinds for a mixed selection, and both ways round when it is mixed', () => {
    const { result } = setup();
    expect(result.current.bulkActionsFor([saved, plain]).map((action) => action.label)).toEqual(['Mark 1 as watched, 1 seen']);
    expect(result.current.bulkActionsFor([saved, { ...plain, seen: true }]).map((action) => action.label))
      .toEqual(['Mark 1 as watched, 1 seen', 'Mark 1 as unwatched, 1 unseen']);
  });
});

describe('marking', () => {
  it('shows it everywhere at once, before the server answers', async () => {
    vi.mocked(fetch).mockReturnValue(new Promise(() => undefined));
    const { client, row, result } = setup();
    act(() => result.current.actionFor(saved).onSelect?.());
    await waitFor(() => expect(row('saved').watchedAt).not.toBeNull());
    expect(row('saved').seen).toBe(true);
    expect(client.getQueryData(['twitch', 'video-states', 'saved,plain'])).toMatchObject({ saved: { seen: true, watched: true }, plain: { seen: false } });
    expect(client.getQueryData(['twitch', 'files', 'groups', 'x'])).toMatchObject({ pages: [{ groups: [{ files: [{ seen: true }] }] }] });
  });

  it('puts back only what did not work, and says so', async () => {
    vi.mocked(fetch).mockImplementation(async (_url, init) => (init?.method === 'POST'
      ? answer({ results: [{ id: 'saved', watched: false, seen: false }, { id: 'plain', seen: true }] })
      : answer({ states: {} })));
    const { row, result } = setup();
    act(() => result.current.bulkActionsFor([saved, plain])[0].onSelect?.());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('1 marked seen. Jellyfin could not update 1, so it was left as before'));
    expect(row('saved')).toMatchObject({ seen: false, watchedAt: null });
    expect(row('plain').seen).toBe(true);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('puts everything back when the request fails', async () => {
    vi.mocked(fetch).mockResolvedValue(answer({ error: 'Jellyfin account not linked' }, 409));
    const { row, result } = setup();
    act(() => result.current.actionFor(saved).onSelect?.());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('1 could not be changed: Jellyfin account not linked'));
    expect(row('saved')).toMatchObject({ seen: false, watchedAt: null });
  });

  it('keeps what else changed while a mark was failing', async () => {
    let refuse: (response: Response) => void = () => undefined;
    vi.mocked(fetch).mockReturnValueOnce(new Promise((resolve) => { refuse = resolve; }));
    const { client, row, result } = setup();
    act(() => result.current.actionFor(saved).onSelect?.());
    await waitFor(() => expect(row('saved').watchedAt).not.toBeNull());
    client.setQueryData<{ pages: Array<{ files: ArchiveFile[] }> }>(['twitch', 'files', 'list'], (data) => ({
      ...data!, pages: [{ files: data!.pages[0].files.map((item) => ({ ...item, keepForever: true })) }],
    }));
    refuse(answer({ error: 'No' }, 500));
    await waitFor(() => expect(row('saved').watchedAt).toBeNull());
    expect(row('saved').keepForever).toBe(true);
  });

  it('sends a hundred at a time, never one request a video', async () => {
    const { result } = setup();
    const many = Array.from({ length: 150 }, (_, index) => ({ ...plain, id: `v${index}` }));
    act(() => result.current.bulkActionsFor(many)[0].onSelect?.());
    await waitFor(() => expect(posts().map(([, body]) => body.seen.length)).toEqual([100, 50]));
  });
});

describe('a bulk mark that can start cleanup', () => {
  const withStates = (states: unknown) => vi.mocked(fetch).mockImplementation(async (_url, init) => (init?.method === 'POST'
    ? answer({ results: [{ id: 'saved', watched: true, seen: true }] })
    : answer({ states })));

  it('says so first, and marks only once agreed', async () => {
    withStates({ saved: { seen: false, watched: false, clearsAfterDays: 2 } });
    const { wrapper } = setup();
    const onStart = vi.fn();
    const Page = () => {
      const marks = useMarkVideos();
      return <><button type="button" onClick={() => marks.bulkActionsFor([saved, plain], onStart)[0].onSelect?.()}>go</button>{marks.dialog}</>;
    };
    render(<Page />, { wrapper });
    await userEvent.click(screen.getByText('go'));
    expect(await screen.findByText('Your cleanup rules can then delete 1 of them after 2 days.')).toBeTruthy();
    expect(posts()).toEqual([]);
    expect(onStart).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Mark' }));
    await waitFor(() => expect(posts()).toEqual([['/api/twitch/videos/state', { value: true, watched: ['saved'], seen: ['plain'] }]]));
    expect(onStart).toHaveBeenCalledOnce();
  });

  it('does not ask about a video that is already watched', async () => {
    withStates({ saved: { seen: true, watched: true, clearsAfterDays: 2 } });
    const { result } = setup();
    act(() => result.current.bulkActionsFor([saved])[0].onSelect?.());
    await waitFor(() => expect(posts()).toHaveLength(1));
  });
});

it('names the half that was not saved', () => {
  expect(markMessage({ results: [{ id: 'a', watched: true, seen: false }], unsent: null }, true)).toEqual({
    ok: false, text: '1 marked as watched. 1 changed in Jellyfin, but Helprr could not save it as seen',
  });
  expect(markMessage({ results: [{ id: 'a', watched: true, seen: true }], unsent: null }, false)).toEqual({ ok: true, text: 'Marked as unwatched' });
});

describe('useSeenOnOpen', () => {
  it('marks a video seen once, so that marking it unseen on its page lasts', () => {
    const { wrapper } = setup();
    const { rerender } = renderHook(({ video }) => useSeenOnOpen('youtube', video), { wrapper, initialProps: { video: { id: 'a', seenRecorded: false } } });
    expect(posts()).toEqual([['/api/youtube/videos/a/state', { seen: true }]]);
    rerender({ video: { id: 'a', seenRecorded: true } });
    rerender({ video: { id: 'a', seenRecorded: false } });
    expect(posts()).toHaveLength(1);
    rerender({ video: { id: 'b', seenRecorded: false } });
    expect(posts()).toHaveLength(2);
  });
});
