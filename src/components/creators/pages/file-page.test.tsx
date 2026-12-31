// @vitest-environment jsdom
import { Suspense, type ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/layout/page-header', () => ({ PageHeader: ({ title }: { title: ReactNode }) => <header>{title}</header> }));
vi.mock('@/components/ui/app-link', () => ({ default: (props: React.ComponentProps<'a'>) => <a {...props} /> }));
vi.mock('@/components/creators/use-file-actions', () => ({
  useFileActions: () => ({
    groupsFor: () => [], sheet: null, canReencode: () => false, canManage: true, idle: () => true,
    canDelete: () => false, marks: { actionFor: () => ({ label: 'Mark as watched', icon: null, run: () => {} }), canWatch: () => false },
  }),
}));

import { getQueryClient } from '@/lib/query-client';
import { CreatorPlatformProvider } from '@/components/creators/platform';
import { CreatorFilePage } from './file-page';

// The app's own client, so the page is held to the app's retry rule.
async function renderWithAppClient() {
  await act(async () => {
    render(
      <QueryClientProvider client={getQueryClient()}>
        <CreatorPlatformProvider platform="youtube">
          <Suspense fallback={null}><CreatorFilePage params={Promise.resolve({ id: 'f1' })} /></Suspense>
        </CreatorPlatformProvider>
      </QueryClientProvider>,
    );
  });
}

afterEach(() => {
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

describe('CreatorFilePage retries (the app rule)', () => {
  it('does not ask again after a refusal', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    await renderWithAppClient();
    expect(await screen.findByText("Couldn't load this file")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says a deleted file is deleted, after one request', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    await renderWithAppClient();
    expect(await screen.findByText('This file has been deleted.')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks once more after a server error', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    await renderWithAppClient();
    expect(await screen.findByText("Couldn't load this file", {}, { timeout: 4_000 })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

it('offers the kept original of a video that was downloaded again, which is not re-encoded itself', async () => {
  const at = '2026-12-01T10:00:00.000Z';
  const file = {
    id: 'f1', videoId: 'v1', externalId: 'x1', type: 'UPLOAD', title: 'A video', thumbnailUrl: null, streamedAt: at,
    creator: { id: 'c1', displayName: 'Someone', profileImageUrl: null }, sizeBytes: 1000, durationSeconds: 60,
    videoCodec: 'h264', width: 1920, height: 1080, downloadedAt: at, keepForever: false, jellyfinItemId: null, watchedAt: null,
    seen: false, hiddenInJellyfin: false, chatArchived: false, reencodedAt: null, reencodeQuality: null, reencodeSkippedAt: null,
    reencodeSkippedBytes: null, originalKept: true, originalDeleteAfter: null, originalDeletedAt: null, originalSizeBytes: 2000,
    originalVideoCodec: 'h264', activeJob: null, typicalSaving: null, timeline: { jobs: [], deletions: [] },
    cleanup: { keepLatest: null, deleteAfterDays: null, deleteAfterWatchedDays: null, deleteAfter: null, reason: null },
  };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(file)));
  await renderWithAppClient();
  expect(await screen.findByText('Restore original')).toBeTruthy();
  expect(screen.getByText('Delete original now')).toBeTruthy();
});
