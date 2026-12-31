// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), me: { role: 'member', capabilities: { 'twitch.view': true } } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/components/permission-provider', () => ({ useMe: () => mocks.me }));

import { ApiError } from '@/lib/query-fetch';
import { getQueryClient } from '@/lib/query-client';
import { AccessRefresh } from './access-refresh';

const answer = (twitch: boolean) => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ role: 'member', capabilities: { 'twitch.view': twitch }, displayName: 'New name' })));
const comeBack = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((r) => setTimeout(r, 0)); });
beforeEach(() => mocks.refresh.mockClear());
afterEach(() => vi.unstubAllGlobals());

it('renders the shell anew when the access changed while the app was away', async () => {
  answer(false);
  render(<AccessRefresh />);
  expect(fetch).not.toHaveBeenCalled();
  await comeBack();
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
  await comeBack();
  expect(fetch).toHaveBeenCalledTimes(1); // at most every ten seconds
});

it('leaves the shell alone when the access is the same', async () => {
  answer(true);
  render(<AccessRefresh />);
  await comeBack();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it.each([[403, 1], [500, 0]])('after a request is answered with a %i asks %i times', async (status, times) => {
  answer(false);
  const client = getQueryClient();
  render(<QueryClientProvider client={client}><AccessRefresh /></QueryClientProvider>);
  await act(async () => {
    await client.fetchQuery({ queryKey: ['x'], queryFn: () => Promise.reject(new ApiError(status, 'no')), retry: false }).catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(mocks.refresh).toHaveBeenCalledTimes(times);
});
