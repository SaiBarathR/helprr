// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DownloadCleanerConfigShape, SeedingRuleShape } from '@/lib/cleanup/types';
import { DownloadCleanerTab } from './download-cleaner-tab';

vi.mock('./use-scope-options', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useScopeOptions: () => ({ categories: [], tags: [], trackerDomains: [], loading: false }),
}));
vi.mock('@/components/permission-provider', () => ({ useCan: () => true, useMe: () => ({ role: 'admin' }) }));

const config: DownloadCleanerConfigShape = {
  enabled: true, intervalMinutes: 5, ignoredDownloads: [], autoRemoveImportedEnabled: false, autoRemoveImportedCategories: [],
  autoRemoveImportedDeleteFiles: false, autoRemoveImportedPrivacyType: 'both', autoRunMode: 'disabled',
};
const rule: SeedingRuleShape = {
  id: 'rule-a', name: 'Seeded', enabled: true, priority: 0, categories: ['sonarr'], trackerPatterns: [], tagsAny: [], tagsAll: [], privacyType: 'both',
  maxRatio: 2, minSeedTimeHours: 0, maxSeedTimeHours: -1, deleteSourceFiles: true, requireImportedConfirmation: false, isSystem: false,
};
let saved: Array<{ config: DownloadCleanerConfigShape; seedingRules: SeedingRuleShape[] }>;

beforeEach(() => {
  saved = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.body) {
      saved.push(JSON.parse(String(init.body)));
      return Response.json(saved.at(-1));
    }
    if (String(url).includes('rules')) return Response.json(saved.at(-1)?.seedingRules ?? [rule]);
    return Response.json(saved.at(-1)?.config ?? config);
  }));
});

it('clearing a seeding rule\'s Max ratio does not turn it into 0, which removes at once', async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DownloadCleanerTab /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: /Edit/ }));
  const ratio = await screen.findByLabelText('Max ratio') as HTMLInputElement;
  await userEvent.clear(ratio);
  await userEvent.tab();
  expect(ratio.value).toBe('2');
  const every = screen.getByLabelText('Run every, in minutes');
  await userEvent.clear(every);
  await userEvent.type(every, '30');
  await userEvent.click(await screen.findByRole('button', { name: /^Save/ }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0].config.intervalMinutes).toBe(30);
  expect(saved[0].seedingRules[0].maxRatio).toBe(2);
});

it('a refetch after a save does not take away what is typed since', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><DownloadCleanerTab /></QueryClientProvider>);
  const every = await screen.findByLabelText('Run every, in minutes') as HTMLInputElement;
  await userEvent.clear(every);
  await userEvent.type(every, '30');
  await userEvent.click(await screen.findByRole('button', { name: /^Save/ }));
  await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
  await userEvent.clear(every);
  await userEvent.type(every, '60');
  await act(() => client.invalidateQueries({ queryKey: ['cleanup'] }));
  expect(every.value).toBe('60');
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
});

it('a save refused because the settings changed keeps what was typed, and loads the current ones when asked', async () => {
  const error = vi.spyOn(toast, 'error');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><DownloadCleanerTab /></QueryClientProvider>);
  const every = await screen.findByLabelText('Run every, in minutes') as HTMLInputElement;
  await userEvent.clear(every);
  await userEvent.type(every, '30');

  let stored = { config: { ...config, intervalMinutes: 90 }, seedingRules: [rule] };
  const sent: Array<{ loaded: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.body) {
      const body = JSON.parse(String(init.body));
      sent.push(body);
      if (JSON.stringify(body.loaded) !== JSON.stringify(stored)) return Response.json({ error: 'Changed' }, { status: 409 });
      stored = { config: body.config, seedingRules: body.seedingRules };
      return Response.json(stored);
    }
    return Response.json(String(url).includes('rules') ? stored.seedingRules : stored.config);
  }));
  const save = async () => userEvent.click(await screen.findByRole('button', { name: /^Save/ }));
  await save();
  await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
  expect(sent[0].loaded).toEqual({ config, seedingRules: [rule] });
  expect(every.value).toBe('30');

  const [message, options] = error.mock.calls[0] as unknown as [string, { action: { label: string; onClick: () => void } }];
  expect([message, options.action.label]).toEqual(['Changed', 'Load current']);
  act(() => options.action.onClick());
  await waitFor(() => expect(every.value).toBe('90'));

  // Twice in a row: the second save starts from what the first one stored.
  for (const minutes of ['30', '45']) {
    await userEvent.clear(every);
    await userEvent.type(every, minutes);
    await save();
    await waitFor(() => expect(stored.config.intervalMinutes).toBe(Number(minutes)));
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
  }
  expect(error).toHaveBeenCalledTimes(1);
});
