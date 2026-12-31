// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveFile, FileGroup } from './file-types';
import type { FileActions } from './use-file-actions';
import type { FileSelection } from './use-file-selection';

const onOpened = vi.fn();
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/media/fade-in-image', () => ({ FadeInImage: () => null }));
vi.mock('@/components/ui/app-link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => <a href={href} {...props}>{children}</a>,
}));

import { toast } from 'sonner';
import { FileGroups } from './file-groups';
import { CreatorPlatformProvider } from './platform';

const file = (id: string, title: string) => ({
  id, videoId: `v-${id}`, title, thumbnailUrl: null, sizeBytes: 100 * 1024 * 1024, durationSeconds: 600, videoCodec: 'h264',
  width: 1920, height: 1080, keepForever: false, jellyfinItemId: 'item', reencodedAt: null, reencodeSkippedAt: null,
  originalKept: false, clearsAt: null, watchedAt: null, activeJob: null,
  creator: { id: 'c1', displayName: 'Linus Tech Tips', profileImageUrl: null },
}) as unknown as ArchiveFile;

const group: FileGroup = {
  creator: { id: 'c1', displayName: 'Linus Tech Tips', profileImageUrl: null },
  total: 5,
  totalBytes: 2.1 * 1024 ** 3,
  files: [file('a', 'GTA 6 on PC'), file('b', 'I Doubled My GPU'), file('c', 'Pros Try AI Tools')],
};
const actions = { groupsFor: () => [], swipeFor: () => ({}), marks: { canWatch: () => true } } as unknown as FileActions;
const idle = { active: false, selectionFor: () => undefined, startWith: () => () => undefined, setMany: vi.fn() } as unknown as FileSelection;

let client: QueryClient;
const rerendered = (selection: FileSelection) => library([group], selection);

function show(groups: FileGroup[], selection = idle) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(library(groups, selection));
}

function library(groups: FileGroup[], selection: FileSelection) {
  return (
    <QueryClientProvider client={client}>
      <CreatorPlatformProvider platform="youtube">
        <FileGroups groups={groups} params="sort=newest" actions={actions} cleanupDue={new Set()} selection={selection} onOpened={onOpened} />
      </CreatorPlatformProvider>
    </QueryClientProvider>
  );
}

describe('FileGroups', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      files: ['a', 'b', 'c', 'd', 'e'].map((id) => file(id, `Video ${id}`)), total: 5, page: 1, pageSize: 30,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('heads each channel with its count and size, linking to its page', () => {
    show([group]);
    const header = screen.getByRole('link', { name: /Linus Tech Tips/ });
    expect(header.getAttribute('href')).toBe('/youtube/channels/c1');
    expect(header.textContent).toContain('5 videos · 2.1 GB');
  });

  it('shows the newest files as Library rows, then opens the rest in place', async () => {
    show([group]);
    expect(screen.getByText('GTA 6 on PC')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Linus Tech Tips' }).textContent?.match(/Linus Tech Tips/g)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: /Show all 5/ }));
    await waitFor(() => expect(screen.getByText('Video e')).toBeTruthy());
    const [url] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toContain('streamer=c1');
    expect(String(url)).toContain('sort=newest');
    expect(screen.getByRole('button', { name: /Show less/ }).getAttribute('aria-expanded')).toBe('true');
  });

  describe('while selecting', () => {
    const selecting = (picked: string[] = []) => ({
      active: true,
      selectionFor: (item: ArchiveFile) => ({ selected: picked.includes(item.id), onToggle: () => undefined }),
      startWith: () => () => undefined,
      setMany: vi.fn(),
    }) as unknown as FileSelection;
    const page = (ids: string[], number: number) => new Response(JSON.stringify({
      files: ids.map((id) => file(id, `Video ${id}`)), total: 5, page: number, pageSize: 3,
    }), { headers: { 'Content-Type': 'application/json' } });

    it('selects the whole channel, loading every page of it first', async () => {
      vi.mocked(fetch).mockImplementation(async (input) => (/page=2/.test(String(input)) ? page(['d', 'e'], 2) : page(['a', 'b', 'c'], 1)));
      const selection = selecting();
      show([group], selection);
      await userEvent.click(screen.getByRole('button', { name: 'Select all 5 from Linus Tech Tips' }));
      await waitFor(() => expect(selection.setMany).toHaveBeenCalledWith(['a', 'b', 'c', 'd', 'e'], true));
    });

    it('selects none of a channel it could not load in full', async () => {
      vi.mocked(fetch).mockImplementation(async (input) => (/page=2/.test(String(input)) ? new Response('{}', { status: 500 }) : page(['a', 'b', 'c'], 1)));
      const selection = selecting();
      show([group], selection);
      await userEvent.click(screen.getByRole('button', { name: /Select all 5/ }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't load every video from Linus Tech Tips, so none were selected"));
      expect(selection.setMany).not.toHaveBeenCalled();
    });

    it('selects nothing when selecting ended while the channel was loading', async () => {
      let finish: (response: Response) => void = () => undefined;
      vi.mocked(fetch).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      const selection = selecting();
      const view = show([group], selection);
      await userEvent.click(screen.getByRole('button', { name: /Select all 5/ }));
      view.rerender(rerendered(idle));
      finish(page(['a', 'b', 'c', 'd', 'e'], 2));
      await waitFor(() => expect(screen.getByText('Video e')).toBeTruthy());
      expect(selection.setMany).not.toHaveBeenCalled();
      expect(idle.setMany).not.toHaveBeenCalled();
    });

    it('picks a row instead of opening it, and clears a channel that is all picked', async () => {
      const selection = selecting(['a', 'b', 'c']);
      show([{ ...group, total: 3 }], selection);
      expect(screen.queryByRole('link')).toBeNull();
      expect(screen.getByRole('button', { name: 'Deselect GTA 6 on PC' }).getAttribute('aria-pressed')).toBe('true');
      await userEvent.click(screen.getByRole('button', { name: /Deselect all 3/ }));
      expect(selection.setMany).toHaveBeenCalledWith(['a', 'b', 'c'], false);
    });
  });

  it('offers no Show all when every file is already there', () => {
    show([{ ...group, total: 3 }]);
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });
});
