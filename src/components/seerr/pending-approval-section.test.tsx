// @vitest-environment jsdom

import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextActionGroup } from '@/components/ui/quick-context-menu';

const mocks = vi.hoisted(() => ({
  me: null as { role: string; tmdbConfigured: boolean; capabilities: Record<string, boolean> } | null,
  sheet: null as Record<string, unknown> | null,
  search: '',
  refreshBadges: vi.fn(),
}));

vi.mock('@/components/permission-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/permission-provider')>()),
  useMe: () => mocks.me,
  useCan: (cap: string) => mocks.me?.role === 'admin' || mocks.me?.capabilities[cap] === true,
}));
vi.mock('@/components/layout/badge-provider', () => ({ useBadgeActions: () => ({ refreshBadges: mocks.refreshBadges }) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mocks.search) }));
vi.mock('@/components/seerr/seerr-request-modal', () => ({
  SeerrRequestModal: (props: Record<string, unknown>) => {
    // Like the real one, it takes its starting values from the first render.
    const [start] = useState(props);
    mocks.sheet = start;
    return null;
  },
}));
// eslint-disable-next-line @next/next/no-img-element
vi.mock('@/components/media/fade-in-image', () => ({ FadeInImage: () => <img alt="" data-poster="" /> }));
// The long-press menu renders its actions inline, or nothing when the real
// menu would not open (fewer than two actions).
vi.mock('@/components/ui/quick-context-menu', () => ({
  QuickContextMenu: ({ label, groups, children }: { label: string; groups: ContextActionGroup[]; children: ReactNode }) => {
    const actions = groups.flatMap((group) => group.actions);
    return (
      <div>
        {children}
        {actions.length < 2 ? null : (
          <ul aria-label={label}>
            {actions.map((action) => (
              <li key={action.id}>{action.href ? <a href={action.href}>{action.label}</a> : action.label}</li>
            ))}
          </ul>
        )}
      </div>
    );
  },
}));

import { PendingApprovalSection } from './pending-approval-section';

const rows = [
  { id: 'p1', mediaType: 'movie', tmdbId: 1001, title: 'Whalefall', year: 2026 },
  { id: 'p2', mediaType: 'tv', tmdbId: 1002, title: 'Pending Show', year: 2026 },
].map((row) => ({
  ...row,
  posterUrl: null, is4k: false, seasons: null, profileId: null, rootFolder: null, tags: null,
  seerrUserId: null, createdAt: '2026-10-20T00:00:00.000Z', requester: null,
}));

function renderSection(onCountChange?: (count: number) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => <QueryClientProvider client={client}><PendingApprovalSection onCountChange={onCountChange} /></QueryClientProvider>;
  const { rerender } = render(ui());
  return { rerender: () => rerender(ui()) };
}

const menuItems = async (title: string) => {
  const menu = await screen.findByRole('list', { name: `Actions for ${title}` });
  return [...menu.querySelectorAll('li')].map((item) => [item.textContent, item.querySelector('a')?.getAttribute('href') ?? null]);
};

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ results: rows, pageInfo: { results: rows.length } })));
});
afterEach(() => {
  cleanup();
  mocks.search = '';
  vi.unstubAllGlobals();
});

describe('PendingApprovalSection opened from a notification', () => {
  it('asks for a page that failed once, and goes on looking after Load more', async () => {
    mocks.me = { role: 'admin', tmdbConfigured: true, capabilities: {} };
    mocks.sheet = null;
    mocks.search = 'focus=p2';
    let failing = true;
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes('skip=0')) return Response.json({ results: rows.slice(0, 1), pageInfo: { results: 2 } });
      await new Promise((resolve) => setTimeout(resolve, 5));
      return failing ? new Response(null, { status: 500 }) : Response.json({ results: rows.slice(1), pageInfo: { results: 2 } });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Load more (1 of 2)' }));
    await waitFor(() => expect(mocks.sheet?.pendingId).toBe('p2'));
  });

  it('looks again for another notification after a page failed', async () => {
    mocks.me = { role: 'admin', tmdbConfigured: true, capabilities: {} };
    mocks.sheet = null;
    mocks.search = 'focus=gone';
    let failing = true;
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes('skip=0')) return Response.json({ results: rows.slice(0, 1), pageInfo: { results: 2 } });
      await new Promise((resolve) => setTimeout(resolve, 5));
      return failing ? new Response(null, { status: 500 }) : Response.json({ results: rows.slice(1), pageInfo: { results: 2 } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 30));

    failing = false;
    mocks.search = 'focus=p2';
    rerender();
    await waitFor(() => expect(mocks.sheet?.pendingId).toBe('p2'));
  });
});

describe('PendingApprovalSection 4K requests', () => {
  it('tells a request for the 4K version apart from one for the normal version', async () => {
    mocks.me = { role: 'admin', tmdbConfigured: true, capabilities: {} };
    const results = [rows[0], { ...rows[0], id: 'p3', is4k: true }];
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ results, pageInfo: { results: 2 } })));
    renderSection();
    expect(await screen.findByText('4K · Movie')).toBeTruthy();
    expect(screen.getByText('Movie')).toBeTruthy();
  });
});

describe('PendingApprovalSection Open in Helprr', () => {
  it('lets an approver open a pending title on its Discover page', async () => {
    mocks.me = { role: 'admin', tmdbConfigured: true, capabilities: {} };
    renderSection();
    expect(await menuItems('Whalefall')).toEqual([
      ['Open in Helprr', '/discover/movie/1001'],
      ['Approve…', null],
      ['Decline', null],
    ]);
    expect((await menuItems('Pending Show'))[0]).toEqual(['Open in Helprr', '/discover/tv/1002']);
  });

  it('gives a member who may open title pages Open in Helprr and Cancel', async () => {
    mocks.me = { role: 'member', tmdbConfigured: true, capabilities: { 'requests.view': true, 'discover.view': true } };
    renderSection();
    expect(await menuItems('Whalefall')).toEqual([
      ['Open in Helprr', '/discover/movie/1001'],
      ['Cancel', null],
    ]);
  });

  it('gives a member who may not open title pages no menu, as before', async () => {
    mocks.me = { role: 'member', tmdbConfigured: true, capabilities: { 'requests.view': true } };
    renderSection();
    await screen.findByText('Whalefall (2026)');
    expect(screen.queryByRole('list', { name: 'Actions for Whalefall' })).toBeNull();
  });

  it('offers no Discover page without a TMDB connection', async () => {
    mocks.me = { role: 'admin', tmdbConfigured: false, capabilities: {} };
    renderSection();
    expect(await menuItems('Whalefall')).toEqual([
      ['Approve…', null],
      ['Decline', null],
    ]);
  });
});

describe('PendingApprovalSection row count', () => {
  it('tells the requests list how many rows wait for approval', async () => {
    mocks.me = { role: 'admin', tmdbConfigured: true, capabilities: {} };
    const onCountChange = vi.fn();
    renderSection(onCountChange);
    await screen.findByText('Whalefall (2026)');
    // The count is reported in an effect after the rows render.
    await waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith(2));
  });
});

describe('PendingApprovalSection approve sheet', () => {
  it('opens with every choice the member made', async () => {
    mocks.me = { role: 'admin', tmdbConfigured: true, capabilities: {} };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      results: [{ ...rows[0], is4k: true, serverId: 2, profileId: 6, rootFolder: '/kids', languageProfileId: 3, tags: [1] }],
      pageInfo: { results: 1 },
    })));
    renderSection();
    fireEvent.click(await screen.findByRole('button', { name: /Approve/ }));
    expect(mocks.sheet).toMatchObject({
      is4k: true, initialServerId: 2, initialProfileId: 6, initialRootFolder: '/kids', initialLanguageProfileId: 3, initialTags: [1],
    });
  });

  it("starts from the other request's choices when that one is opened over it, as a second notification tap does", async () => {
    mocks.me = { role: 'admin', tmdbConfigured: true, capabilities: {} };
    renderSection();
    const [first, second] = await screen.findAllByRole('button', { name: /Approve/ });
    fireEvent.click(first);
    expect(mocks.sheet).toMatchObject({ pendingId: 'p1' });
    fireEvent.click(second);
    expect(mocks.sheet).toMatchObject({ pendingId: 'p2' });
  });

  // The picture's placeholder fills its nearest positioned parent: without one
  // it covered the whole page, buttons included, until the poster arrived.
  it("keeps a poster's placeholder inside the poster", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ results: [{ ...rows[0], posterUrl: '/p.jpg' }], pageInfo: { results: 1 } })));
    renderSection();
    await screen.findByRole('list', { name: 'Actions for Whalefall' });
    expect(document.querySelector('[data-poster]')?.parentElement?.className.split(' ')).toContain('relative');
  });
});

it('refreshes the menu badge once a request is declined', async () => {
  mocks.me = { role: 'admin', tmdbConfigured: false, capabilities: {} };
  mocks.refreshBadges.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'DELETE'
    ? Response.json({ ok: true })
    : Response.json({ results: rows, pageInfo: { results: rows.length } }))));
  renderSection();
  fireEvent.click((await screen.findAllByRole('button', { name: /^Decline/ }))[0]);
  await waitFor(() => expect(mocks.refreshBadges).toHaveBeenCalledOnce());
});
