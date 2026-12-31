// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import type { CreatorVideoItem } from './types';
import type { VideoActions } from './use-video-actions';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useVideoSelection } from './use-video-selection';
import { CreatorPlatformProvider } from './platform';

const video = { id: 'new', downloaded: false, fileId: null, activeJob: null, availability: 'PUBLISHED' } as CreatorVideoItem;
const saved = { id: 'saved', downloaded: true, fileId: 'file-1', activeJob: null } as CreatorVideoItem;
const running = { id: 'running', downloaded: false, fileId: null, activeJob: { id: 'job-1' }, availability: 'PUBLISHED' } as CreatorVideoItem;

const deleteFiles = vi.fn();
const actions = (can: { download?: boolean; remove?: boolean } = {}) => ({
  isDownloadable: (item: CreatorVideoItem) => can.download === true && !item.downloaded && !item.activeJob,
  isDeletable: (item: CreatorVideoItem) => can.remove === true && item.downloaded && !item.activeJob,
  marks: { bulkActionsFor: () => [{ id: 'mark', label: 'Mark', icon: null }] },
  markTarget: (item: CreatorVideoItem) => item,
  deleteFiles,
}) as unknown as VideoActions;

function setup(can?: { download?: boolean; remove?: boolean }) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}><CreatorPlatformProvider platform="twitch">{children}</CreatorPlatformProvider></QueryClientProvider>;
  return renderHook(({ rows }) => useVideoSelection(rows, actions(can)), { wrapper, initialProps: { rows: [video, saved, running] } });
}

function bar(result: { current: ReturnType<typeof useVideoSelection> }) {
  cleanup();
  render(<>{result.current.bar}</>);
  return screen.queryAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent);
}

describe('useVideoSelection', () => {
  afterEach(cleanup);

  // Marking works on every video, so nothing is out of reach of a selection.
  it.each([['new', video], ['saved', saved], ['downloading', running]])('starts selecting with a %s video', (_name, item) => {
    const { result } = setup();
    act(() => result.current.startWith(item)());
    expect(result.current.active).toBe(true);
    expect(result.current.selectionFor(item)?.selected).toBe(true);
  });

  it('counts only what can be deleted or downloaded in each button', () => {
    const { result } = setup({ download: true, remove: true });
    act(() => { for (const item of [video, saved, running]) result.current.startWith(item)(); });
    expect(bar(result)).toEqual(['Mark 3 selected', 'Delete 1', 'Download 1']);
  });

  it('offers only marking to someone who may do neither', () => {
    const { result } = setup();
    act(() => { for (const item of [video, saved]) result.current.startWith(item)(); });
    expect(bar(result)).toEqual(['Mark 2 selected']);
  });

  it('keeps the selection while Delete is still asking', () => {
    const { result } = setup({ remove: true });
    act(() => result.current.startWith(saved)());
    render(<>{result.current.bar}</>);
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Delete 1' })));
    expect(result.current.selectionFor(saved)?.selected).toBe(true);

    const [videos, onDone] = deleteFiles.mock.calls[0] as [CreatorVideoItem[], () => void];
    expect(videos).toEqual([saved]);
    act(() => onDone());
    expect(result.current.active).toBe(false);
  });

  it.each([[500, true], [200, false]])('after a download answered %i, still selecting is %s', async (status, active) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    const { result } = setup({ download: true });
    act(() => result.current.startWith(video)());
    render(<>{result.current.bar}</>);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Download 1' })); });
    await vi.waitFor(() => expect(status === 200 ? toast.success : toast.error).toHaveBeenCalled());
    expect(result.current.active).toBe(active);
    vi.unstubAllGlobals();
  });

  it('stops offering a download once it has started', () => {
    const { result, rerender } = setup({ download: true });
    act(() => result.current.startWith(video)());
    rerender({ rows: [{ ...video, activeJob: running.activeJob }] });
    expect(bar(result)).toEqual(['Mark 1 selected']);
  });
});
