// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAnnounceResults } from '@/lib/announce';
import { PageAnnouncer } from './page-announcer';

afterEach(cleanup);

const path = vi.hoisted(() => ({ now: '/movies' }));
vi.mock('next/navigation', () => ({ usePathname: () => path.now }));

const Page = ({ heading, loading }: { heading?: string; loading?: string }) => (
  <>
    <main id="main">
      {loading && <div data-navigation-loading><h1>{loading}</h1></div>}
      {heading !== undefined && <h1>{heading}</h1>}
    </main>
    <PageAnnouncer />
  </>
);

it('says the heading of the page moved to, once it is there', async () => {
  path.now = '/movies';
  const { rerender } = render(<Page heading="Movies" />);
  // The first page: the screen reader reads it anyway.
  expect(screen.getByRole('status').textContent).toBe('');

  path.now = '/movies/1';
  rerender(<Page loading="Movies" heading="" />);
  expect(screen.getByRole('status').textContent).toBe('');
  rerender(<Page heading="Movie" />);
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Movie'));
  rerender(<Page heading="Heat" />);
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Heat'));

  path.now = '/series';
  rerender(<Page heading="Series" />);
  expect(screen.getByRole('status').textContent).toBe('Series');
});

it('says how many results a search found, once it has stopped changing', async () => {
  vi.useFakeTimers();
  path.now = '/movies';
  const Search = ({ count }: { count: number | null }) => {
    useAnnounceResults(count);
    return <PageAnnouncer />;
  };
  const { rerender } = render(<Search count={null} />);
  const settle = () => act(() => vi.advanceTimersByTime(700));
  settle();
  expect(screen.getByRole('status').textContent).toBe('');
  rerender(<Search count={12} />);
  act(() => vi.advanceTimersByTime(300));
  rerender(<Search count={1} />);
  act(() => vi.advanceTimersByTime(600));
  expect(screen.getByRole('status').textContent).toBe('');
  settle();
  expect(screen.getByRole('status').textContent).toBe('1 result');
  rerender(<Search count={0} />);
  settle();
  expect(screen.getByRole('status').textContent).toBe('No results');
  vi.useRealTimers();
});
