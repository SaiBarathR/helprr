// @vitest-environment jsdom
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ view: 'list', filter: '' }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock('@/lib/hooks/use-route-view-state', () => ({
  useRouteViewState: <T,>(name: string, initial: T) => useState(name === 'filter' ? mocks.filter as T : initial),
}));
vi.mock('@/components/creators/toolbar', () => ({ CreatorToolbar: () => null, ToolbarButton: () => null, toolbarButtonClass: () => '' }));
vi.mock('@/components/creators/use-feed-view', () => ({ useLibraryView: () => [mocks.view, vi.fn()] }));
vi.mock('@/components/creators/use-file-actions', () => ({ useFileActions: () => ({ canManage: false }) }));
vi.mock('@/components/creators/use-file-selection', () => ({ useFileSelection: () => ({ active: false, bar: null, selectionFor: () => undefined, startWith: () => undefined }) }));
vi.mock('@/components/creators/file-row', () => ({
  FileRow: ({ file }: { file: { id: string } }) => <p>Row {file.id}</p>,
  DeletedRow: ({ row }: { row: { id: string } }) => <p>Row {row.id}</p>,
}));

import { CreatorPlatformProvider } from '@/components/creators/platform';
import { CreatorLibraryPage } from './library-page';

afterEach(() => vi.unstubAllGlobals());

const group = (id: string) => ({ creator: { id, displayName: id, profileImageUrl: null }, total: 1, totalBytes: 1, files: [{ id }] });

it.each([
  ['list', 'list', ''],
  ['grouped', 'grouped', ''],
  ['deleted', 'list', 'deleted'],
])('shows a row once when a new one moved it onto the next page: %s', async (_name, view, filter) => {
  Object.assign(mocks, { view, filter });
  // One arrived after page 1 was read, so B, its last row, is also the first of page 2.
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (input.includes('/summary')) return Response.json({ streamers: [], count: 4, totalBytes: 1, savedBytes: 0, originalsKept: 0, originalsBytes: 0 });
    const page = /[?&]page=2/.test(input) ? 2 : 1;
    const ids = page === 2 ? ['B', 'C'] : ['A', 'B'];
    const rows = ids.map((id) => ({ id }));
    return Response.json({ files: rows, deletions: rows, groups: ids.map(group), total: 4, videoTotal: 4, page, pageSize: 2 });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CreatorPlatformProvider platform="youtube"><CreatorLibraryPage /></CreatorPlatformProvider>
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  await screen.findByText('Row C');
  expect(screen.getAllByText(/^Row /).map((row) => row.textContent)).toEqual(['Row A', 'Row B', 'Row C']);
});
