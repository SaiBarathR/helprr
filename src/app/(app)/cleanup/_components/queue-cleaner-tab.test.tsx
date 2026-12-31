// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueueCleanerTab } from './queue-cleaner-tab';

vi.mock('./use-scope-options', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useScopeOptions: () => ({ categories: [], tags: [], trackerDomains: [], loading: false }),
}));
vi.mock('@/components/permission-provider', () => ({ useCan: () => true, useMe: () => ({ role: 'admin' }) }));

const NAME = 'Also remove when it may be private';
const config = {
  enabled: true, intervalMinutes: 5, ignoredDownloads: [], processNoContentId: false, downloadingMetadataMaxStrikes: 3, removeUnknownPrivacyMetadata: false,
  failedImport: { maxStrikes: 0, ignorePrivate: false, deletePrivate: false, skipIfNotFoundInClient: true, patternMode: 'exclude', patterns: [], changeCategory: false },
  reSearchAfterRemoval: true, autoRunMode: 'disabled', includeSonarr: true, includeRadarr: true, includeLidarr: true,
};
let saved: Array<{ config: typeof config }>;
let current: typeof config;

beforeEach(() => {
  saved = [];
  current = config;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.body) saved.push(JSON.parse(String(init.body)));
    if (String(url).includes('rules')) return Response.json([]);
    if (String(url).endsWith('/config')) return Response.json(current);
    return Response.json({ config: current, stallRules: [], slowRules: [] });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><QueueCleanerTab /></QueryClientProvider>);

it('offers removing magnets of unknown privacy, off by default, with the risk in plain words, and saves it', async () => {
  show();
  const toggle = await screen.findByRole('switch', { name: NAME });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText(/can't tell yet whether such a torrent is private, so a private one could be removed too/)).toBeTruthy();
  await userEvent.click(toggle);
  await userEvent.click(await screen.findByRole('button', { name: /^Save/ }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0].config.removeUnknownPrivacyMetadata).toBe(true);
});

it('can still be turned off while the metadata rule itself is off, but not on', async () => {
  current = { ...config, downloadingMetadataMaxStrikes: 0 };
  show();
  expect((await screen.findByRole('switch', { name: NAME }) as HTMLButtonElement).disabled).toBe(true);
  cleanup();
  current = { ...current, removeUnknownPrivacyMetadata: true };
  show();
  const toggle = await screen.findByRole('switch', { name: NAME });
  await userEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
});
