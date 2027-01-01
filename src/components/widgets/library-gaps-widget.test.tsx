// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { LibraryGapsWidget } from './library-gaps-widget';

vi.mock('next/navigation', async (original) => ({ ...await original<object>(), useRouter: () => ({}) }));

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

const show = (extra: object) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ sections: [{ id: 'missingSeasons', available: true, count: 0, items: [] }], ...extra })));
  render(<QueryClientProvider client={new QueryClient()}><LibraryGapsWidget refreshInterval={0} /></QueryClientProvider>);
};

it('calls the library complete only when every instance answered', async () => {
  show({ partial: true });
  expect(await screen.findByText(/Some instances could not be reached/)).toBeTruthy();
  expect(screen.queryByText(/library is complete/)).toBeNull();
});

it('calls the library complete when nothing is missing', async () => {
  show({});
  expect(await screen.findByText(/library is complete/)).toBeTruthy();
});
