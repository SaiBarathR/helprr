// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ search: '', flow: vi.fn() }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '5' }),
  useSearchParams: () => new URLSearchParams(mocks.search),
  usePathname: () => '/movies/5/manage',
}));
vi.mock('@/components/layout/page-header', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('@/components/media/manage-media-flow', () => ({ ManageMediaFlow: (props: { instanceId?: string }) => { mocks.flow(props.instanceId); return <p>flow</p>; } }));

import MovieManagePage from './page';

let answer: () => Response;
const page = () => <QueryClientProvider client={client}><MovieManagePage /></QueryClientProvider>;
let client: QueryClient;
beforeEach(() => {
  mocks.search = '';
  mocks.flow.mockClear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  window.history.replaceState(null, '', '/movies/5/manage');
  vi.stubGlobal('fetch', vi.fn(async () => answer()));
});
afterEach(() => vi.unstubAllGlobals());

describe('manage files page without an instance', () => {
  it('scans the folder only once the instance is known', async () => {
    answer = () => Response.json({ id: 5, instanceId: 'rad-1' });
    const view = render(page());
    expect(screen.getByText('Manage Files')).toBeTruthy();
    await vi.waitFor(() => expect(window.location.search).toBe('?instance=rad-1'));
    expect(mocks.flow).not.toHaveBeenCalled();
    mocks.search = 'instance=rad-1';
    view.rerender(page());
    expect(mocks.flow.mock.calls).toEqual([['rad-1']]);
  });

  it('still opens when the title could not be read', async () => {
    answer = () => new Response('{}', { status: 502 });
    render(page());
    expect(await screen.findByText('flow')).toBeTruthy();
  });
});
