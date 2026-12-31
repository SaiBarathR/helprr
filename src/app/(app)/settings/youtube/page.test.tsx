// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/app-link', () => ({ default: () => null }));
vi.mock('@/components/creators/jellyfin-library-section', () => ({ JellyfinLibrarySection: () => null }));
vi.mock('@/components/settings/youtube-connection-card', () => ({ YoutubeConnectionCard: () => null }));
vi.mock('@/components/youtube/cleanup-section', () => ({ CleanupSection: () => null }));

import YoutubeSettingsPage from './page';

const puts: unknown[] = [];

function show(pinnedYtdlp: string | null, worker: unknown, mounted = true, refuse = false) {
  puts.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      puts.push(JSON.parse(String(init.body)));
      if (refuse) return Response.json({ error: 'Invalid yt-dlp version' }, { status: 400 });
    }
    if (url.endsWith('/worker')) return Response.json(worker);
    if (url.endsWith('/settings')) return Response.json({ autoDownloadEnabled: false, pollVideosSecs: 600, pinnedYtdlp });
    if (url.endsWith('/setup')) {
      return Response.json({ apiKey: true, quota: { used: 0, limit: 1, searches: 0, searchLimit: 1 }, worker: { online: true, supportsYoutube: mounted }, library: { mounted, jellyfinLibrary: true }, account: false, cleanup: false });
    }
    return new Response(null, { status: 500 });
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><YoutubeSettingsPage /></QueryClientProvider>);
  return screen.findByLabelText<HTMLInputElement>('yt-dlp version');
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the YouTube yt-dlp pin', () => {
  it('saves a version, and an empty field clears it', async () => {
    const field = await show('2026.10.26', { online: true, tools: { ytdlp: '2026.10.26' }, toolFailed: null });
    expect(field.value).toBe('2026.10.26');
    fireEvent.blur(field);
    expect(puts).toEqual([]);
    fireEvent.blur(field, { target: { value: ' 2026.12.12 ' } });
    await waitFor(() => expect(puts).toEqual([{ pinnedYtdlp: '2026.12.12' }]));
    fireEvent.blur(field, { target: { value: '' } });
    await waitFor(() => expect(puts[1]).toEqual({ pinnedYtdlp: null }));
  });

  it('Return saves, and a refused version leaves the field as it was', async () => {
    const field = await show('2026.10.26', { online: true, tools: { ytdlp: '2026.10.26' }, toolFailed: null }, true, true);
    await userEvent.clear(field);
    await userEvent.type(field, 'not a version{Enter}');
    await waitFor(() => expect(puts).toEqual([{ pinnedYtdlp: 'not a version' }]));
    await waitFor(() => expect(field.value).toBe('2026.10.26'));
  });

  it.each([
    ['could not be installed', { online: true, tools: { ytdlp: '2026.12.12' }, toolFailed: '2020.1.1' }, 'Could not install 2020.1.1. Helprr keeps using 2026.12.12.'],
    ['could not be installed and there is no other', { online: true, tools: { ytdlp: null }, toolFailed: '2020.1.1' }, 'YouTube downloads wait until one is installed.'],
    ['is still to be installed', { online: true, tools: { ytdlp: '2026.12.12' }, toolFailed: '2019.1.1' }, 'Installs 2020.1.1 once no download is running.'],
    ['waits for the worker', { online: false }, 'The worker is off.'],
  ])('says when the version %s', async (_label, worker, text) => {
    await show('2020.1.1', worker);
    expect((await screen.findByRole('status')).textContent).toContain(text);
  });

  it('says when a cleared pin could not move to the tested version', async () => {
    await show(null, { online: true, tools: { ytdlp: '2026.10.26' }, toolFailed: '2026.12.12' });
    expect((await screen.findByRole('status')).textContent).toBe('Could not install 2026.12.12. Helprr keeps using 2026.10.26. It tries again by itself.');
  });

  it('says when the worker has no YouTube folder to install it for', async () => {
    await show('2026.10.26', { online: true, tools: { ytdlp: null }, toolFailed: null }, false);
    expect((await screen.findByText(/once it has a YouTube folder/)).textContent).toContain('2026.10.26');
  });

  it('says nothing once the worker runs the version', async () => {
    await show('2026.10.26', { online: true, tools: { ytdlp: '2026.10.26' }, toolFailed: null });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/youtube/worker', expect.anything()));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
