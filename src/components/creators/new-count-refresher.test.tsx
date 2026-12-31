// @vitest-environment jsdom

import { MutationObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const refreshBadges = vi.hoisted(() => vi.fn());
vi.mock('@/components/layout/badge-provider', () => ({ useBadgeActions: () => ({ refreshBadges }) }));

import { NewCountRefresher } from './new-count-refresher';

it('reads the count again after an action that worked, also one still on its way when the section is left', async () => {
  const client = new QueryClient();
  const view = render(<QueryClientProvider client={client}><NewCountRefresher /></QueryClientProvider>);
  const act = (mutationFn: () => Promise<unknown>) => new MutationObserver(client, { mutationFn }).mutate();

  await act(async () => {});
  expect(refreshBadges).toHaveBeenCalledTimes(1);
  await act(async () => { throw new Error('no'); }).catch(() => {});
  expect(refreshBadges).toHaveBeenCalledTimes(1);

  let finish = () => {};
  const last = act(() => new Promise<void>((resolve) => { finish = resolve; }));
  await vi.waitFor(() => expect(client.isMutating()).toBe(1));
  view.unmount();
  finish();
  await last;
  expect(refreshBadges).toHaveBeenCalledTimes(2);
  await act(async () => {});
  expect(refreshBadges).toHaveBeenCalledTimes(2);
});
