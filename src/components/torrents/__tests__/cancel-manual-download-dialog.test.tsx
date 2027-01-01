// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ canDelete: true }));
vi.mock('@/components/permission-provider', () => ({ useCan: () => mocks.canDelete }));

import { CancelManualDownloadDialog } from '../cancel-manual-download-dialog';
import type { ManualDownloadView } from '../manual-download-status';

const download = {
  id: 'd1', service: 'RADARR', instanceId: 'rad-1', mode: 'ARR', infoHash: 'A'.repeat(40), arrItemTitle: 'Film', instanceLabel: 'Radarr', releaseTitle: 'Film.2024',
  downloadClientName: 'qBittorrent', createdArrItem: false, arrItemId: 1,
} as unknown as ManualDownloadView;
const open = (onConfirm = vi.fn(), changes: Partial<ManualDownloadView> = {}) => render(
  <QueryClientProvider client={new QueryClient()}>
    <CancelManualDownloadDialog open onOpenChange={() => {}} download={{ ...download, ...changes }} busy={false} onConfirm={onConfirm} />
  </QueryClientProvider>,
);
afterEach(() => { mocks.canDelete = true; vi.unstubAllGlobals(); });

describe('CancelManualDownloadDialog', () => {
  it('warns about torrents using the same files, only while the data is to be deleted', async () => {
    const fetchMock = vi.fn(async (url: string) => { void url; return Response.json({ names: ['Film, other tracker'], complete: true }); });
    vi.stubGlobal('fetch', fetchMock);
    const onConfirm = vi.fn();
    open(onConfirm);
    expect((await screen.findByRole('alert')).textContent).toContain('Film, other tracker');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/qbittorrent/shared-files?instanceId=all');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel download' }));
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ removeFromClient: true }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Delete the torrent and its data/ }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('says it could not check when no known qBittorrent has the torrent', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ names: [], complete: false })));
    open();
    expect((await screen.findByText(/couldn.t check whether other torrents/))).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Cancel download' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('does not wait for a slow check once the data is to be kept', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    open();
    const cancel = screen.getByRole('button', { name: 'Cancel download' }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    await userEvent.click(screen.getByRole('checkbox', { name: /Delete the torrent and its data/ }));
    expect(cancel.disabled).toBe(false);
  });

  it.each([
    ['both settings are on', { removeCompletedDownloads: true, removeFailedDownloads: true }, true],
    ['one of them is off', { removeCompletedDownloads: true, removeFailedDownloads: false }, false],
  ])('blocklisting while keeping the data: %s', async (_name, settings, warns) => {
    const fetchMock = vi.fn(async (url: string) => Response.json(url.startsWith('/api/radarr/downloadclient')
      ? [{ id: 1, name: 'Other', removeCompletedDownloads: true, removeFailedDownloads: true }, { id: 2, name: 'qBittorrent', ...settings }]
      : { names: [], complete: true }));
    vi.stubGlobal('fetch', fetchMock);
    const onConfirm = vi.fn();
    open(onConfirm);
    await userEvent.click(screen.getByRole('checkbox', { name: /Blocklist this release/ }));
    expect(fetchMock.mock.calls.some(([url]) => url.includes('downloadclient'))).toBe(false);
    await userEvent.click(screen.getByRole('checkbox', { name: /Delete the torrent and its data/ }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Cancel download' }) as HTMLButtonElement).disabled).toBe(false));
    expect(fetchMock.mock.calls.at(-1)![0]).toBe('/api/radarr/downloadclient?instanceId=rad-1');
    if (warns) expect(screen.getByRole('alert').textContent).toContain('Radarr deletes it and its data');
    else expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/couldn.t check/)).toBeNull();
    expect(screen.getByText(/^Leave the torrent/).textContent).toBe(`Leave the torrent in qBittorrent${warns ? ', unless Radarr deletes it itself' : ''}.`);
    // What the person chose is sent as it was chosen.
    await userEvent.click(screen.getByRole('button', { name: 'Cancel download' }));
    expect(onConfirm).toHaveBeenCalledWith({ removeFromClient: false, blocklist: true, removeTitle: false });
  });

  it('says it could not check what the app does with the data', async () => {
    mocks.canDelete = false;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    open();
    await userEvent.click(screen.getByRole('checkbox', { name: /Blocklist this release/ }));
    expect(await screen.findByText(/couldn.t check whether Radarr deletes the data itself/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Cancel download' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('asks nothing when this person may not delete torrents', () => {
    mocks.canDelete = false;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    open();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([['RADARR', 'Radarr'], ['SONARR', 'Sonarr']] as const)('says that %s can pick the torrent up again, only when the torrent stays and the title goes', async (service, app) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ names: [], complete: true })));
    open(vi.fn(), { service, createdArrItem: true });
    const note = () => screen.queryByText(`Once the title is gone, ${app} can pick this torrent up again.`);
    const torrent = screen.getByRole('checkbox', { name: /Delete the torrent and its data/ });
    const title = screen.getByRole('checkbox', { name: /^Remove Film from/ });
    expect(note()).toBeNull();
    await userEvent.click(torrent);
    expect(note()).not.toBeNull();
    await userEvent.click(title);
    expect(note()).toBeNull();
    await userEvent.click(torrent);
    expect(note()).toBeNull();
  });

  it('does not say so when the app deletes the blocklisted torrent itself', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.startsWith('/api/radarr/downloadclient')
      ? [{ id: 2, name: 'qBittorrent', removeCompletedDownloads: true, removeFailedDownloads: true }]
      : { names: [], complete: true })));
    open(vi.fn(), { createdArrItem: true });
    await userEvent.click(screen.getByRole('checkbox', { name: /Delete the torrent and its data/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Blocklist this release/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Radarr deletes it'));
    expect(screen.queryByText(/pick this torrent up again/)).toBeNull();
  });

  it("does not say so for a torrent of Helprr's own, which the app never had", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ names: [], complete: true })));
    open(vi.fn(), { mode: 'QBIT_REVIEWED', createdArrItem: true });
    await userEvent.click(screen.getByRole('checkbox', { name: /Delete the torrent and its data/ }));
    expect(screen.queryByText(/pick this torrent up again/)).toBeNull();
  });
});
