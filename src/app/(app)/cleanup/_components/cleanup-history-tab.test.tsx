// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ manage: true }));
vi.mock('@/components/permission-provider', () => ({ useCan: (cap: string) => cap === 'cleanup.manage' && mocks.manage }));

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
