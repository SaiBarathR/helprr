// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import { useFavoriteToggle } from './use-favorite-toggle';

let client: QueryClient;
const setup = () => renderHook(({ saved }) => useFavoriteToggle('item-1', saved), {
  initialProps: { saved: false },
  wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
});

beforeEach(() => {
  client = new QueryClient();
  toast.error.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['refuses', async () => new Response('{}', { status: 502 })],
  ['cannot be reached', async () => { throw new TypeError('Load failed'); }],
])('answers the tap at once, and goes back with a message when Jellyfin %s', async (_name, answer) => {
  vi.stubGlobal('fetch', vi.fn(answer));
  const { result } = setup();
  act(() => result.current.toggle());
  expect(result.current.isFavorite).toBe(true);
  await waitFor(() => expect(result.current.isFavorite).toBe(false));
  expect(toast.error).toHaveBeenCalledWith('Could not change your list');
});

it('has Favorites read again when it is next opened', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  client.setQueryData(['jellyfin', 'catalog', 'favorites'], { items: [] });
  const { result } = setup();
  act(() => result.current.toggle());
  await waitFor(() => expect(client.getQueryState(['jellyfin', 'catalog', 'favorites'])?.isInvalidated).toBe(true));
  expect(result.current.isFavorite).toBe(true);
});

it('follows a newer read of the title', () => {
  const { result, rerender } = setup();
  rerender({ saved: true });
  expect(result.current.isFavorite).toBe(true);
});
