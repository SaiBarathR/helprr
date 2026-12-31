// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveFile } from './file-types';

const mocks = vi.hoisted(() => ({ capabilities: {} as Record<string, boolean> }));
vi.mock('@/components/permission-provider', () => ({
  useMe: () => ({ jellyfinLinked: false, capabilities: mocks.capabilities }),
  hasCapability: (_me: unknown, capability: string) => mocks.capabilities[capability] === true,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from 'sonner';
import { CreatorPlatformProvider } from './platform';
import { useFileActions } from './use-file-actions';
import { useFileSelection } from './use-file-selection';

const GB = 1024 ** 3;
const file = (id: string, extra: Partial<ArchiveFile> = {}) => ({
  id, videoId: `v-${id}`, title: id, sizeBytes: GB, keepForever: false, originalKept: false, originalSizeBytes: null,
  jellyfinItemId: null, hiddenInJellyfin: false, seen: false, watchedAt: null, activeJob: null, ...extra,
}) as ArchiveFile;
const job = { id: 'j', kind: 'REENCODE', state: 'RUNNING', stage: null, progress: null, priority: 0 } as ArchiveFile['activeJob'];
const files = [file('a'), file('b', { keepForever: true, originalKept: true, originalSizeBytes: 2 * GB }), file('busy', { activeJob: job })];

function Library({ total }: { total: number }) {
  const actions = useFileActions();
  const selection = useFileSelection(files, total, actions);
  return (
    <>
      <button type="button" onClick={selection.toggleMode}>mode</button>
      {files.map((item) => <button key={item.id} type="button" onClick={selection.selectionFor(item)?.onToggle}>{item.title}</button>)}
      {selection.bar}
      {actions.dialogs}
    </>
  );
}

function show(total = files.length) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}><CreatorPlatformProvider platform="twitch">{children}</CreatorPlatformProvider></QueryClientProvider>
  );
  render(<Library total={total} />, { wrapper });
}

describe('selecting in the Library', () => {
  beforeEach(() => {
    mocks.capabilities = { 'twitch.view': true, 'twitch.manage': true };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ queued: ['a'], busy: ['b'], failed: [] }), { status: 202 })));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('never suggests that more is selected than is loaded', async () => {
    show(40);
    await userEvent.click(screen.getByText('mode'));
    await userEvent.click(screen.getByRole('button', { name: 'Select 3 loaded' }));
    expect(screen.getByText('3 selected')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('0 selected')).toBeTruthy();
  });

  it('says all once everything is loaded', async () => {
    show();
    await userEvent.click(screen.getByText('mode'));
    expect(screen.getByRole('button', { name: 'Select all 3' })).toBeTruthy();
  });

  it('asks before deleting, with the size, what is kept forever and what stays', async () => {
    show();
    await userEvent.click(screen.getByText('mode'));
    await userEvent.click(screen.getByRole('button', { name: 'Select all 3' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete 2 selected' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('Delete 2 videos?');
    expect(dialog.textContent).toContain('2 GB, plus 2 GB of kept originals');
    expect(dialog.textContent).toContain('1 of them is set to Keep forever.');
    expect(dialog.textContent).toContain('1 more stays, as a job is on it.');
    expect(fetch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Deleting 1. 1 skipped, as a job is on it'));
    expect(fetch).toHaveBeenCalledWith('/api/twitch/files/delete', expect.objectContaining({ body: JSON.stringify({ fileIds: ['a', 'b'] }) }));
    expect(screen.queryByText(/ selected$/)).toBeNull();
  });

  it('offers a viewer marking, and no delete', async () => {
    mocks.capabilities = { 'twitch.view': true };
    show();
    await userEvent.click(screen.getByText('mode'));
    await userEvent.click(screen.getByText('a'));
    expect(screen.getByRole('button', { name: 'Mark 1 selected' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
  });
});
