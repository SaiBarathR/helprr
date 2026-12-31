// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/permission-provider', () => ({ useCan: () => true, useMe: () => ({ role: 'admin' }) }));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/ui/floating-action-bar', () => ({ FloatingActionBar: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@/app/(app)/cleanup/_components/use-scope-options', () => ({
  useScopeOptions: () => ({ categories: [], tags: [], trackerDomains: [], loading: false }),
}));

import { LibraryCleanupTab } from '@/app/(app)/cleanup/_components/library-cleanup-tab';
import { QueueCleanerTab } from '@/app/(app)/cleanup/_components/queue-cleaner-tab';
import TwitchRules from '@/app/(app)/settings/twitch/rules/page';
import YoutubeRules from '@/app/(app)/settings/youtube/rules/page';
import { DiskLowSpaceAlerts } from '@/components/settings/disk-low-space-alerts';
import { DEFAULT_LIBRARY_CLEANUP_SETTINGS } from '@/lib/library-cleanup/config';
import { YOUTUBE_BUILT_IN_POLICY } from '@/lib/youtube/policy';
import { toast } from 'sonner';

const queueConfig = {
  enabled: true, intervalMinutes: 5, ignoredDownloads: [], processNoContentId: false, downloadingMetadataMaxStrikes: 0, removeUnknownPrivacyMetadata: false,
  failedImport: { maxStrikes: 0, ignorePrivate: false, deletePrivate: false, skipIfNotFoundInClient: true, patternMode: 'exclude', patterns: [], changeCategory: false },
  reSearchAfterRemoval: true, autoRunMode: 'disabled', includeSonarr: true, includeRadarr: true, includeLidarr: true,
};
const rules = { policy: { conditions: { titleInclude: ['a'] } }, typePolicies: { UPLOAD: { notify: true } } };
const threshold = { diskId: 'd1', label: 'media', path: '/media', minFreeGb: 10, enabled: true };

let answers: Record<string, unknown>;
let sent: Array<Record<string, unknown>>;
let refuse: boolean;
let client: QueryClient;

const show = (page: ReactNode) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
};
const retype = async (label: string, value: string) => {
  const field = await screen.findByLabelText(label) as HTMLInputElement;
  await userEvent.clear(field);
  await userEvent.type(field, value);
  return field;
};

beforeEach(() => {
  vi.clearAllMocks();
  sent = [];
  refuse = true;
  answers = {
    '/api/cleanup/queue/config': queueConfig,
    '/api/cleanup/queue/stall-rules': [],
    '/api/cleanup/queue/slow-rules': [],
    '/api/cleanup/library/config': DEFAULT_LIBRARY_CLEANUP_SETTINGS,
    '/api/leaving-soon': { items: [] },
    '/api/settings/disk-thresholds': { thresholds: [threshold], disks: [{ diskId: 'd1', label: 'media', path: '/media', freeSpace: 5e11, totalSpace: 1e12 }] },
    '/api/twitch/policies': { defaultPolicy: rules.policy, typePolicies: rules.typePolicies },
    '/api/youtube/policies': { defaultPolicy: rules.policy, typePolicies: rules.typePolicies, builtIn: YOUTUBE_BUILT_IN_POLICY },
  };
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.body) {
      sent.push(JSON.parse(String(init.body)));
      return refuse ? Response.json({ error: 'Changed' }, { status: 409 }) : Response.json({ ok: true });
    }
    return Response.json(answers[String(url).split('?')[0]] ?? {});
  }));
});
afterEach(() => vi.unstubAllGlobals());

// Without `loaded` the server cannot refuse an older page, and nothing else would show it.
describe('a save names what the page was opened with, and a refused one keeps what was typed', () => {
  it.each([
    ['Queue Cleaner', <QueueCleanerTab key="q" />, 'Run every, in minutes', '30', { config: queueConfig, stallRules: [], slowRules: [] }],
    ['Library cleanup', <LibraryCleanupTab key="l" />, 'Countdown', '30', DEFAULT_LIBRARY_CLEANUP_SETTINGS],
    ['Twitch rules', <TwitchRules key="t" />, 'Longer than', '30', rules],
    ['YouTube rules', <YoutubeRules key="y" />, 'Longer than', '30', rules],
    ['Low-space alerts', <DiskLowSpaceAlerts key="d" onDirtyChange={() => {}} />, 'Alert below', '30', [threshold]],
  ])('%s', async (_name, page, label, value, loaded) => {
    show(page);
    const field = await retype(label, value);
    await userEvent.click(await screen.findByRole('button', { name: /^Save(?! first)/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Changed', expect.objectContaining({ action: expect.anything() })));
    expect(sent.at(-1)!.loaded).toEqual(loaded);
    expect(field.value).toBe(value);
  });
});

it('a word field follows words loaded meanwhile, so typing after them keeps them', async () => {
  show(<TwitchRules />);
  const field = await screen.findByLabelText('Title has any of') as HTMLInputElement;
  expect(field.value).toBe('a');
  answers['/api/twitch/policies'] = { defaultPolicy: { conditions: { titleInclude: ['a', 'b'] } }, typePolicies: {} };
  await act(() => client.invalidateQueries());
  await waitFor(() => expect(field.value).toBe('a, b'));
  await userEvent.type(field, ', c');
  expect(field.value).toBe('a, b, c');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0].defaultPolicy).toEqual({ conditions: { titleInclude: ['a', 'b', 'c'] } });
});
