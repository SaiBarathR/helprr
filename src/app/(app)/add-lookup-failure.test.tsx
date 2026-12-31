// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('term=alien') }));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: vi.fn(), back: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/layout/page-header', () => ({ PageHeader: () => null }));
vi.mock('@/components/media/search-input', () => ({ SearchInput: () => null }));

import AddMoviePage from './movies/add/page';
import AddArtistPage from './music/add/page';
import AddSeriesPage from './series/add/page';

it.each([
  ['Radarr', AddMoviePage],
  ['Sonarr', AddSeriesPage],
  ['Lidarr', AddArtistPage],
] as const)('adding with %s down: the search failed, it did not find nothing', async (app, Page) => {
  let up = false;
  vi.stubGlobal('fetch', vi.fn(async (input: string) => (
    input.includes('/lookup') && !up ? new Response(null, { status: 500 }) : Response.json([])
  )));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Page /></QueryClientProvider>);
  expect((await screen.findByRole('alert')).textContent).toContain(`Couldn't search. ${app} may be unreachable.`);
  expect(screen.queryByText(/No results for/)).toBeNull();
  up = true;
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No results for “alien”')).toBeTruthy();
});
