// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countEnabledContextActions } from '@/components/ui/quick-context-menu';
import type { CreatorVideoItem, CreatorVideoPage } from './types';

const mocks = vi.hoisted(() => ({
  capabilities: {} as Record<string, boolean>,
  push: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/components/permission-provider', () => ({
  useMe: () => ({ role: 'member', capabilities: mocks.capabilities }),
  hasCapability: (_me: unknown, capability: string) => mocks.capabilities[capability] === true,
}));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: mocks.push }) }));
vi.mock('./download-sheet', () => ({ DownloadSheet: () => null }));
vi.mock('sonner', () => ({ toast: Object.assign(mocks.toast, { success: vi.fn(), error: vi.fn() }) }));

import { useVideoActions } from './use-video-actions';
import { CreatorPlatformProvider } from './platform';

const video: CreatorVideoItem = {
  id: 'video-1',
  externalId: '100',
  type: 'ARCHIVE',
  title: 'A stream',
  description: null,
  sourceCreatedAt: '2026-10-20T00:00:00.000Z',
  durationSeconds: 3600,
  thumbnailUrl: null,
  category: null,
  viewCount: 1,
  mutedSegments: null,
  chapters: null,
  availability: 'PUBLISHED',
  estimatedExpiresAt: null,
  creator: { id: 'streamer-1', login: 'gigguk', displayName: 'Gigguk', profileImageUrl: null, isLive: false },
  seen: true,
  downloaded: false,
  fileId: null,
  jellyfinItemId: null,
  activeJob: null,
};
const saved = { ...video, downloaded: true, fileId: 'file-1', jellyfinItemId: 'item-1' };
const downloading = { ...video, activeJob: { id: 'job-1', state: 'RUNNING', stage: null, progress: 0.4 } };

function setup(platform: 'twitch' | 'youtube' = 'twitch') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}><CreatorPlatformProvider platform={platform}>{children}</CreatorPlatformProvider></QueryClientProvider>;
  return { client, ...renderHook(() => useVideoActions([]), { wrapper }) };
}

const ids = (groups: ReturnType<ReturnType<typeof useVideoActions>['groupsFor']>) =>
  groups.flatMap((group) => group.actions.map((action) => action.id));

describe('useVideoActions', () => {
  beforeEach(() => {
    mocks.capabilities = { 'twitch.view': true, 'twitch.download': true, 'twitch.manage': true };
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  // QuickContextMenu switches itself off below two enabled actions.
  it.each([['new', video], ['saved', saved], ['downloading', downloading]])('gives a %s video a long-press menu', (_name, item) => {
    const { result } = setup();
    expect(countEnabledContextActions(result.current.groupsFor(item))).toBeGreaterThanOrEqual(2);
  });

  it('only offers a download to a user who may download', () => {
    const { result, rerender } = setup();
    expect(ids(result.current.groupsFor(video))).toContain('quick');
    expect(result.current.swipeFor(video).leftAction?.label).toBe('Download');

    mocks.capabilities = { 'twitch.view': true };
    rerender();
    expect(ids(result.current.groupsFor(video))).not.toContain('quick');
    expect(result.current.swipeFor(video).leftAction).toBeUndefined();
  });

  it('offers the Download sheet, as the video page does, for a YouTube rule download still waiting', () => {
    mocks.capabilities = { 'youtube.view': true, 'youtube.download': true };
    const { result, rerender } = setup('youtube');
    const runAfter = new Date(Date.now() + 60 * 60_000).toISOString();
    const waiting = { ...video, activeJob: { id: 'job-2', state: 'QUEUED', source: 'RULE', runAfter, stage: null, progress: null } };
    expect(ids(result.current.groupsFor(waiting))).toContain('download');
    // Quick download and the swipe stay for a video with nothing under way.
    expect(ids(result.current.groupsFor(waiting))).not.toContain('quick');
    expect(result.current.swipeFor(waiting).leftAction).toBeUndefined();

    expect(ids(result.current.groupsFor({ ...waiting, activeJob: { ...waiting.activeJob, source: 'MANUAL' } }))).not.toContain('download');
    expect(ids(result.current.groupsFor({ ...waiting, activeJob: { ...waiting.activeJob, state: 'RUNNING' } }))).not.toContain('download');

    mocks.capabilities = { 'youtube.view': true };
    rerender();
    expect(ids(result.current.groupsFor(waiting))).not.toContain('download');
  });

  it('never offers a Twitch download that is under way, waiting or not', () => {
    const runAfter = new Date(Date.now() + 60 * 60_000).toISOString();
    const { result } = setup();
    expect(ids(result.current.groupsFor({ ...video, activeJob: { id: 'job-2', state: 'QUEUED', source: 'RULE', runAfter, stage: null, progress: null } }))).not.toContain('download');
  });

  it('only offers deleting a settled file to a manager', () => {
    const { result, rerender } = setup();
    expect(ids(result.current.groupsFor(saved))).toContain('delete');
    expect(result.current.swipeFor(saved).rightAction.label).toBe('Delete');
    expect(ids(result.current.groupsFor({ ...saved, activeJob: downloading.activeJob }))).not.toContain('delete');

    mocks.capabilities = { 'twitch.view': true, 'twitch.download': true };
    rerender();
    expect(ids(result.current.groupsFor(saved))).not.toContain('delete');
    expect(result.current.swipeFor(saved).rightAction.label).toBe('Hide');
  });

  it.each([
    ['nothing could be deleted', { queued: [], busy: [], failed: ['file-1'] }, 0],
    ['it was', { queued: ['file-1'], busy: [], failed: [] }, 1],
  ])('gives up the selection only once something is deleted: %s', async (_name, answer, done) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(answer)));
    const { result } = setup();
    const onDone = vi.fn();
    act(() => result.current.deleteFiles([saved], onDone));
    const dialog = render(<>{result.current.sheet}</>);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); });
    await waitFor(() => {
      dialog.rerender(<>{result.current.sheet}</>);
      expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    });
    expect(onDone).toHaveBeenCalledTimes(done);
  });

  it('swipes to Play once the video is in Jellyfin', () => {
    const { result } = setup();
    result.current.swipeFor(saved).leftAction?.onAction();
    expect(mocks.push).toHaveBeenCalledWith('/jellyfin/library/item/item-1');
  });

  it('adds Select to the menu only where the page offers it', () => {
    const { result } = setup();
    expect(ids(result.current.groupsFor(video))).not.toContain('select');
    expect(ids(result.current.groupsFor(video, () => undefined))).toContain('select');
  });

  it('gives every hide its own Undo, even when two overlap', async () => {
    const { result } = setup();
    act(() => {
      result.current.swipeFor(video).rightAction.onAction();
      result.current.swipeFor({ ...video, id: 'video-2' }).rightAction.onAction();
    });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(2));
  });

  it('brings a video back when hiding it fails, with nothing to read the feed from', async () => {
    let lose: () => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((_resolve, reject) => { lose = () => reject(new TypeError('Load failed')); })));
    const { client, result } = setup();
    client.setQueryData(['twitch', 'feed', 'list'], { pages: [{ videos: [video], total: 1, page: 1, pageSize: 30 }], pageParams: [1] });
    const shown = () => client.getQueryData<{ pages: CreatorVideoPage[] }>(['twitch', 'feed', 'list'])?.pages[0].videos.length;

    act(() => result.current.swipeFor(video).rightAction.onAction());
    await waitFor(() => expect(shown()).toBe(0));
    act(() => lose());
    await waitFor(() => expect(shown()).toBe(1));
  });

  it('hides from the list by channel too', async () => {
    const { client, result } = setup();
    const group = { creator: { id: 'c', login: 'c', displayName: 'C', profileImageUrl: null }, total: 2, newCount: 0, videos: [video, { ...video, id: 'video-2' }] };
    client.setQueryData(['twitch', 'feed', 'groups', 'all'], { pages: [{ groups: [group], total: 1, videoTotal: 2, page: 1, pageSize: 8 }], pageParams: [1] });

    act(() => result.current.swipeFor(video).rightAction.onAction());

    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    const grouped = client.getQueryData<{ pages: Array<{ groups: Array<{ videos: CreatorVideoPage['videos'] }> }> }>(['twitch', 'feed', 'groups', 'all']);
    expect(grouped?.pages[0].groups[0].videos.map((item) => item.id)).toEqual(['video-2']);
  });

  it('hides from every cached feed list at once and can be undone', async () => {
    const { client, result } = setup();
    const page: CreatorVideoPage = { videos: [video, { ...video, id: 'video-2' }], total: 2, page: 1, pageSize: 30 };
    client.setQueryData(['twitch', 'feed', 'list'], { pages: [page], pageParams: [1] });
    client.setQueryData(['twitch', 'feed', 'expiring-shelf'], page);

    act(() => result.current.swipeFor(video).rightAction.onAction());

    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    const list = client.getQueryData<{ pages: CreatorVideoPage[] }>(['twitch', 'feed', 'list']);
    expect(list?.pages[0].videos.map((item) => item.id)).toEqual(['video-2']);
    expect(client.getQueryData<CreatorVideoPage>(['twitch', 'feed', 'expiring-shelf'])?.videos.map((item) => item.id)).toEqual(['video-2']);

    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    const undo = mocks.toast.mock.calls[0][1].action.onClick as () => void;
    act(() => undo());
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenLastCalledWith(
      '/api/twitch/videos/video-1/state',
      expect.objectContaining({ body: JSON.stringify({ hidden: false }) }),
    ));
  });
});
