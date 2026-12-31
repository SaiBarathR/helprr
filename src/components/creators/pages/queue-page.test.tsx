// @vitest-environment jsdom
import { useState, type ComponentProps, type ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/permission-provider', () => ({ useMe: () => ({}), hasCapability: () => true }));
vi.mock('@/components/layout/page-header', () => ({ PageHeader: ({ rightContent }: { rightContent?: ReactNode }) => <header>{rightContent}</header> }));
vi.mock('@/components/ui/app-link', () => ({ default: (props: ComponentProps<'a'>) => <a {...props} /> }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/lib/hooks/use-route-view-state', () => ({ useRouteViewState: <T,>(_name: string, initial: T) => useState(initial) }));

import { TooltipProvider } from '@/components/ui/tooltip';
import { CreatorPlatformProvider } from '@/components/creators/platform';
import { CreatorQueuePage } from './queue-page';

function renderQueue(tools: Record<string, string | null>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
    url.endsWith('/worker') ? { online: true, seen: true, tools } : { jobs: [] },
  )));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider><CreatorPlatformProvider platform="twitch"><CreatorQueuePage /></CreatorPlatformProvider></TooltipProvider>
    </QueryClientProvider>,
  );
}
afterEach(() => vi.unstubAllGlobals());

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
