// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { FileExplorerCard } from './file-explorer-card';

const file = (page: number, q: string) => ({
  id: `movie:r:${page}`, kind: 'movie', title: `File on page ${page}${q}`, subtitle: null, instanceLabel: 'Radarr', size: 1,
  href: null, resolution: null, videoCodec: null, videoBitrate: null, dynamicRange: null, audioCodec: null, audioChannels: null, score: null,
});

it('goes to a page of two digits typed into the box, and shows no old rows for a new search', async () => {
  const pages: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const params = new URL(url, 'http://localhost').searchParams;
    pages.push(params.get('page')!);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return Response.json({
      rows: [file(Number(params.get('page')), params.get('q') ?? '')], total: 900, page: Number(params.get('page')), pageSize: 25,
      options: { videoCodec: [], resolution: [], dynamicRange: [], audioCodec: [] }, available: { movies: true, series: true },
    });
  }));
  render(<QueryClientProvider client={new QueryClient()}><FileExplorerCard kind="all" /></QueryClientProvider>);
  const box = await screen.findByLabelText('Page');
  await userEvent.clear(box);
  await userEvent.type(box, '25');
  await waitFor(() => expect(pages.at(-1)).toBe('25'));
  expect(await screen.findByText('File on page 25')).toBeTruthy();
  expect((screen.getByLabelText('Page') as HTMLInputElement).value).toBe('25');

  await userEvent.type(screen.getByPlaceholderText(/Search title/), 'x');
  await waitFor(() => expect(screen.queryByText('File on page 25')).toBeNull());
  expect(await screen.findByText('File on page 1x')).toBeTruthy();
});
