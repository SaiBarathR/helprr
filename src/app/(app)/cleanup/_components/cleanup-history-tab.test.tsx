// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ manage: true }));
vi.mock('@/components/permission-provider', () => ({ useCan: (cap: string) => cap === 'cleanup.manage' && mocks.manage }));

import { useUIStore } from '@/lib/store';
import { CleanupHistoryTab } from './cleanup-history-tab';

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ records: [], total: 3 }))));
const show = async () => {
  render(<QueryClientProvider client={new QueryClient()}><CleanupHistoryTab /></QueryClientProvider>);
  await screen.findByText('Records (3)');
};

it('offers Delete to those who may manage cleanup', async () => {
  mocks.manage = true;
  await show();
  expect(screen.getByRole('button', { name: /Delete/ })).toBeTruthy();
});

it('does not offer Delete to someone who may only look, as the server refuses it', async () => {
  mocks.manage = false;
  await show();
  expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
});

it('goes to a page of two digits typed into the box', async () => {
  const pages: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    pages.push(new URL(url, 'http://localhost').searchParams.get('page')!);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return Response.json({ records: [], total: 900 });
  }));
  render(<QueryClientProvider client={new QueryClient()}><CleanupHistoryTab /></QueryClientProvider>);
  await screen.findByText('Records (900)');
  const box = screen.getByLabelText('Page');
  await userEvent.clear(box);
  await userEvent.type(box, '25');
  await waitFor(() => expect(pages.at(-1)).toBe('25'));
  expect(screen.getByText('page 25 / 30')).toBeTruthy();
});

it('says how many records a filtered delete removes', async () => {
  mocks.manage = true;
  useUIStore.getState().setCleanupHistoryFilters({ cleaner: ['queue'] });
  await show();
  await userEvent.click(screen.getByRole('button', { name: /Delete/ }));
  expect(screen.getByText('This will delete the 3 history records matching the current filters. This cannot be undone.')).toBeTruthy();
  useUIStore.getState().resetCleanupHistoryFilters();
});
