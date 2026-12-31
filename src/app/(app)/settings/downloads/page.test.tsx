// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BandwidthRule } from '@/lib/bandwidth-scheduler/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: vi.fn() }) }));

import { toast } from 'sonner';
import DownloadsSettingsPage from './page';

const rule: BandwidthRule = {
  id: 'rule-1', name: 'Evenings', enabled: true, daysOfWeek: [1, 2, 3, 4, 5],
  startHour: 18, startMinute: 0, endHour: 23, endMinute: 0, downloadLimitKbps: 5000, uploadLimitKbps: 1000, target: 'global',
};
let root: Root;
let client: QueryClient;

const nameInput = () => document.querySelector<HTMLInputElement>('input[placeholder="Rule name"]')!;
const unsaved = () => document.body.textContent?.includes('Unsaved changes') ?? false;
// Types into a controlled input the way a user does.
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(
    JSON.stringify({ schedule: { rules: [rule] }, timeZone: 'UTC', activeRuleId: null }),
    { status: 200 },
  )));
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <DownloadsSettingsPage />
    </QueryClientProvider>,
  ));
  await vi.waitFor(() => expect(nameInput()?.value).toBe('Evenings'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('is dirty after an edit and clean again once the edit is reverted', async () => {
  expect(unsaved()).toBe(false);

  await type(nameInput(), 'Evenings and weekends');
  expect(unsaved()).toBe(true);

  await type(nameInput(), 'Evenings');
  expect(unsaved()).toBe(false);
});

const save = () => act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save')!.click());
const puts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PUT');

it('drops the space a phone keyboard leaves after the name', async () => {
  await type(nameInput(), 'Weekends ');
  await save();
  expect(JSON.parse(String(puts()[0][1]!.body)).rules[0].name).toBe('Weekends');
});

it('asks for a name instead of sending a rule without one', async () => {
  await type(nameInput(), ' ');
  await save();
  expect(puts()).toHaveLength(0);
  expect(toast.error).toHaveBeenCalledWith('Give every rule a name');
});

const answer = (rules: BandwidthRule[], status = 200) => new Response(
  JSON.stringify(status === 200 ? { schedule: { rules }, timeZone: 'UTC', activeRuleId: null } : { error: 'Changed' }),
  { status },
);
const lastLoaded = () => JSON.parse(String(puts().at(-1)![1]!.body)).loaded;

it('a refetch while editing neither replaces the edit nor makes it look current', async () => {
  const theirs = { ...rule, name: 'Theirs' };
  await type(nameInput(), 'Mine');
  vi.mocked(fetch).mockImplementation(async (_url, init) => (init?.method === 'PUT' ? answer([], 409) : answer([theirs])));
  await act(async () => client.invalidateQueries());
  expect(nameInput().value).toBe('Mine');

  await save();
  expect(lastLoaded()).toEqual([rule]);
  expect(nameInput().value).toBe('Mine');
  const [, options] = vi.mocked(toast.error).mock.calls.at(-1) as unknown as [string, { action: { onClick: () => void } }];
  await act(async () => options.action.onClick());
  await vi.waitFor(() => expect(nameInput().value).toBe('Theirs'));
  expect(unsaved()).toBe(false);
});

it('sends what the last save stored with the next one', async () => {
  vi.mocked(fetch).mockImplementation(async (_url, init) => answer(init?.method === 'PUT' ? JSON.parse(String(init.body)).rules : [rule]));
  await type(nameInput(), 'First');
  await save();
  await type(nameInput(), 'Second');
  await save();
  expect(lastLoaded()).toEqual([{ ...rule, name: 'First' }]);
});
