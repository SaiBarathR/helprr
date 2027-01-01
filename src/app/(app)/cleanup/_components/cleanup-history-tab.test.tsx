// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ manage: true }));
vi.mock('@/components/permission-provider', () => ({ useCan: (cap: string) => cap === 'cleanup.manage' && mocks.manage }));

// The drawer's library asks for these on every press; jsdom has neither.
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};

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

it('keeps the calendar open until both ends of the range are picked', async () => {
  await show();
  await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Any time' }));
  await userEvent.click(screen.getByRole('button', { name: /Previous Month/ }));
  const day = (n: string) => screen.getAllByRole('button', { name: new RegExp(`, \\w+ ${n}th`) })[0];
  await userEvent.click(day('10'));
  await userEvent.click(day('14'));
  const picked = () => [useUIStore.getState().cleanupHistoryFilters.dateFrom, useUIStore.getState().cleanupHistoryFilters.dateTo].map((date) => date?.slice(-2));
  expect(picked()).toEqual(['10', '14']);
  expect(screen.queryByRole('grid')).toBeNull();

  // A new range starts at the day tapped, whatever range was there, and may be picked backwards.
  await userEvent.click(screen.getByRole('button', { name: /→/ }));
  await userEvent.click(screen.getByRole('button', { name: /Previous Month/ }));
  await userEvent.click(day('12'));
  expect(picked()).toEqual(['12', '12']);
  await userEvent.click(day('6'));
  expect(picked()).toEqual(['06', '12']);
  expect(screen.queryByRole('grid')).toBeNull();
  useUIStore.getState().resetCleanupHistoryFilters();
});
