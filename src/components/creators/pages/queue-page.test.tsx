// @vitest-environment jsdom
import { useState, type ComponentProps, type ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const access = vi.hoisted(() => ({ canManage: true }));
vi.mock('@/components/permission-provider', () => ({
  useMe: () => ({}),
  hasCapability: (_me: unknown, cap: string) => access.canManage || !cap.endsWith('.manage'),
}));
vi.mock('@/components/layout/page-header', () => ({ PageHeader: ({ rightContent }: { rightContent?: ReactNode }) => <header>{rightContent}</header> }));
vi.mock('@/components/ui/app-link', () => ({ default: (props: ComponentProps<'a'>) => <a {...props} /> }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/lib/hooks/use-route-view-state', () => ({ useRouteViewState: <T,>(_name: string, initial: T) => useState(initial) }));

import { TooltipProvider } from '@/components/ui/tooltip';
import { CreatorPlatformProvider } from '@/components/creators/platform';
import { CreatorQueuePage } from './queue-page';

function renderQueue(tools: Record<string, string | null>, platform: 'twitch' | 'youtube' = 'twitch', jobs: unknown[] = []) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
    url.endsWith('/worker') ? { online: true, seen: true, tools } : { jobs },
  )));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider><CreatorPlatformProvider platform={platform}><CreatorQueuePage /></CreatorPlatformProvider></TooltipProvider>
    </QueryClientProvider>,
  );
}
afterEach(() => { access.canManage = true; vi.unstubAllGlobals(); });

describe('a tool the worker could not install', () => {
  it('says why downloads wait when there is no other version', async () => {
    renderQueue({ ytdlp: null, td: '1.56.5', ytdlpFailed: '1900.01.01', tdFailed: null });
    expect((await screen.findByText(/Downloads wait/)).textContent).toContain('could not install yt-dlp 1900.01.01.');
  });

  it("names it only in the worker's details while an older version still works", async () => {
    renderQueue({ ytdlp: '2026.12.12', td: '1.56.5', ytdlpFailed: '1900.01.01', tdFailed: null });
    await userEvent.click(await screen.findByRole('button', { name: 'Online' }));
    expect(await screen.findByText('2026.12.12, could not install 1900.01.01')).toBeTruthy();
    expect(screen.getByText('1.56.5')).toBeTruthy();
    expect(screen.queryByText(/Downloads wait/)).toBeNull();
  });
});

describe('a download that needs the spare account', () => {
  const failed = (id: string, errorClass: string) => ({
    id, kind: 'DOWNLOAD', state: 'FAILED', source: 'MANUAL', errorClass, attempts: 1, updatedAt: '2026-12-31T10:00:00Z', createdAt: '2026-12-31T10:00:00Z',
    video: { id: `v-${id}`, title: `Video ${id}`, thumbnailUrl: null, streamer: { id: 'c1', displayName: 'Channel' }, creator: { id: 'c1', displayName: 'Channel' } },
  });
  const jobs = [failed('a', 'ageRestricted'), failed('b', 'cookiesExpired')];

  it('sends who can set it up to the settings', async () => {
    renderQueue({}, 'youtube', jobs);
    expect(await screen.findAllByText(/Settings → YouTube/)).toHaveLength(2);
  });

  it('lets the reason wrap, so a phone shows all of it', async () => {
    access.canManage = true;
    renderQueue({}, 'youtube', jobs);
    expect((await screen.findByText(/Add your spare account/)).className).not.toContain('truncate');
  });

  it('sends anyone else to an admin, not to a page they cannot open', async () => {
    access.canManage = false;
    renderQueue({}, 'youtube', jobs);
    expect(await screen.findAllByText(/Ask an admin/)).toHaveLength(2);
    expect(screen.queryByText(/Settings →/)).toBeNull();
  });
});
