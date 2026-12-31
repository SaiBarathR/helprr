// @vitest-environment jsdom

import { render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PageAnnouncer } from './page-announcer';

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
