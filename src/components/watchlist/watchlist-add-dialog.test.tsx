// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { WatchlistAddDialog } from './watchlist-add-dialog';

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => Response.json([]))); });
afterEach(() => vi.unstubAllGlobals());

const client = new QueryClient();
// Built inline on each render, as the movie and series pages do.
const dialog = (externalId = '7', title = 'Film') => (
  <QueryClientProvider client={client}>
    <WatchlistAddDialog open onOpenChange={() => {}} draft={{ source: 'RADARR', externalId, mediaType: 'movie', title }} initialTags={[]} />
  </QueryClientProvider>
);

it('keeps what was typed when the page behind it renders again, and starts over for another title', () => {
  const view = render(dialog());
  const title = () => (screen.getByLabelText('Title') as HTMLInputElement).value;
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My film' } });
  view.rerender(dialog());
  expect(title()).toBe('My film');
  view.rerender(dialog('8', 'Other'));
  expect(title()).toBe('Other');
});
