// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useParams: () => ({ id: '603' }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/' }));
const me = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('@/components/permission-provider', async (original) => ({ ...(await original<object>()), useMe: () => ({ id: 'u', role: me.role, capabilities: {} }) }));
vi.mock('@/components/layout/page-header', () => ({ PageHeader: ({ title }: { title: string }) => <header>{title}</header> }));
vi.mock('@/lib/hooks/use-route-view-state', async () => {
  const { useState } = await import('react');
  return { useRouteViewState: <T,>(_name: string, initial: T) => useState(initial) };
});

import MoviePage from './movie/[id]/page';
import PersonPage from './person/[id]/page';
import TvPage from './tv/[id]/page';

const show = (Page: () => ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Page /></QueryClientProvider>,
);

describe.each([['Movie', MoviePage], ['TV Show', TvPage], ['Person', PersonPage]])('%s details', (title, Page) => {
  afterEach(() => {
    cleanup();
    onlineManager.setOnline(true);
    vi.unstubAllGlobals();
  });

  it('says offline, not that it does not exist, and keeps the way back', () => {
    onlineManager.setOnline(false);
    show(Page);
    expect(screen.getByRole('alert').textContent).toContain("You're offline");
    expect(screen.getByRole('banner').textContent).toBe(title);
  });

  it.each([[502, true], [404, false]])('answered %i, offers Retry: %s', async (status, retry) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'x' }, { status })));
    show(Page);
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Retry' }) !== null).toBe(retry);
  });

  it.each([['admin', 'Add it in Settings.'], ['member', 'Ask an admin to add it.']])('tells a %s that TMDB is not connected, without a Retry', async (role, help) => {
    me.role = role;
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'TMDB is not configured.' }, { status: 409 })));
    show(Page);
    expect((await screen.findByRole('alert')).textContent).toBe(`TMDB is not connected. ${help}`);
  });
});
