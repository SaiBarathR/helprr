// @vitest-environment jsdom
import { Suspense, type ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A connection can be saved with a key its app refuses. Neither page may say "Connected" then.

const mocks = vi.hoisted(() => ({ search: '' }));
vi.mock('@/components/permission-provider', () => ({ useMe: () => ({ role: 'admin' }), useCan: () => true }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));
vi.mock('next/navigation', () => ({ notFound: vi.fn(), useSearchParams: () => new URLSearchParams(mocks.search) }));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/ui/app-link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock('@/components/settings/anilist-connection-card', () => ({ AnilistConnectionCard: () => null }));
vi.mock('@/components/settings/twitch-connection-card', () => ({ TwitchConnectionCard: () => null }));
vi.mock('@/components/settings/youtube-connection-card', () => ({ YoutubeConnectionCard: () => null }));
vi.mock('@/components/settings/import-found-apps', () => ({ ImportFoundApps: () => null }));
vi.mock('@/components/settings/find-apps-on-network', () => ({ FindAppsOnNetwork: () => null }));

import InstancesIndexPage from './page';
import ServiceDetailPage from './[service]/page';

type Connection = { id: string; type: string; label: string; url: string; apiKey: string; isDefault: boolean; keyAnswer?: string };
const connection = (type: string, label: string, keyAnswer?: string): Connection =>
  ({ id: label, type, label, url: 'http://app.lan:9696', apiKey: 'abcd****wxyz', isDefault: true, ...(keyAnswer && { keyAnswer }) });
let connections: Connection[];
let testAnswer: string;

beforeEach(() => {
  mocks.search = '';
  testAnswer = 'refused';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/services/test') {
      connections = connections.map((c) => ({ ...c, keyAnswer: testAnswer }));
      return Response.json({ success: testAnswer === 'accepted', error: 'The service rejected the API key' });
    }
    if (url === '/api/services' && init?.method === 'POST') {
      connections = connections.map((c) => ({ ...c, keyAnswer: undefined }));
      return Response.json(connections[0]);
    }
    return Response.json(url === '/api/services' ? connections : []);
  }));
});

function show(page: ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Suspense fallback={null}>{page}</Suspense>
    </QueryClientProvider>,
  );
}
function showDetail(service: string) {
  // Already settled, as React marks a promise it has read, so `use` does not suspend.
  show(<ServiceDetailPage params={Object.assign(Promise.resolve({ service }), { status: 'fulfilled', value: { service } })} />);
}

describe('the list of connections', () => {
  it('names a refused key in both kinds of rows, and leaves the others alone', async () => {
    connections = [
      connection('SONARR', 'Main', 'refused'), connection('SONARR', '4K', 'accepted'),
      connection('QBITTORRENT', 'Seedbox', 'refused'), connection('PROWLARR', 'Prowlarr', 'refused'), connection('SEERR', 'Seerr'),
    ];
    show(<InstancesIndexPage />);
    await waitFor(() => expect(screen.getAllByText('Key refused')).toHaveLength(2));
    const row = (name: string | RegExp) => screen.getByText(name, { selector: 'a *' }).closest('a')!.textContent;
    expect(row('Main')).toContain('Key refused');
    expect(row('4K')).not.toContain('refused');
    expect(row('Seedbox')).toContain('Sign-in refused');
    expect(row('Prowlarr')).toContain('Key refused');
    expect(row('Prowlarr')).not.toContain('Connected');
    expect(row('Seerr')).toContain('Connected');
  });
});

describe('the page of one connection', () => {
  it('says so at once after a test, and again "Connected" after one that works', async () => {
    connections = [connection('PROWLARR', 'Prowlarr')];
    showDetail('prowlarr');
    await screen.findByText('Connected');
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    await screen.findByText('Key refused');
    expect(screen.queryByText('Connected')).toBeNull();
    testAnswer = 'accepted';
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    await screen.findByText('Connected');
  });

  it('says a key saved without a test is not tested', async () => {
    connections = [connection('PROWLARR', 'Prowlarr', 'refused')];
    showDetail('prowlarr');
    await screen.findByText('Key refused');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved, not tested');
    expect(screen.queryByText('Connected')).toBeNull();
  });

  it('speaks of the sign-in for qBittorrent', async () => {
    mocks.search = 'instance=Seedbox';
    connections = [connection('QBITTORRENT', 'Seedbox', 'refused')];
    showDetail('qbittorrent');
    await screen.findByText('Sign-in refused');
  });
});
