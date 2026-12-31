// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreflightResult } from '@/lib/manual-downloads/preflight';

const mocks = vi.hoisted(() => ({
  caps: new Set<string>(),
  push: vi.fn(),
  preflight: [] as Array<() => Response>,
  send: [] as Array<() => Response | Promise<Response>>,
  bodies: [] as Array<{ url: string; request: Record<string, unknown>; torrent: unknown }>,
  year: 1968 as number | undefined,
  instances: [] as unknown[],
}));
vi.mock('@/components/permission-provider', () => ({ useCan: (cap: string) => mocks.caps.has(cap) }));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: mocks.push, replace: mocks.push }) }));
vi.mock('@/components/media/tag-selector', () => ({ TagSelector: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { ManualDownloadForm, type LinkPrefill, type ReleaseInput } from '../manual-download-form';

const MAGNET = 'magnet:?xt=urn:btih:382CC016FF22946008ECDDCB0DDA820F42B0CD5A&dn=Night.of.the.Living.Dead.1968.1080p.BluRay.x264-GRP';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function plan(overrides: Partial<PreflightResult> = {}): PreflightResult {
  return {
    ok: true, errors: [], warnings: [],
    plan: {
      service: 'RADARR', instance: { id: 'r1', label: 'radarr-4k' },
      target: { externalId: 10331, title: 'Night of the Living Dead', year: 1968, existingId: null },
      release: { title: 'Night.of.the.Living.Dead.1968.1080p.BluRay.x264-GRP', name: 'x', infoHash: 'H', source: 'MAGNET' },
      parsed: { quality: 'Bluray-1080p', year: 1968 }, episodes: [], downloadClient: { id: 1, name: 'qBittorrent' }, downloadClientChoices: [],
    },
    ...overrides,
  };
}

beforeEach(() => {
  mocks.caps = new Set(['movies.view', 'series.view', 'movies.add', 'series.add', 'movies.editMonitoring', 'series.editMonitoring']);
  mocks.push.mockReset();
  mocks.preflight = [];
  mocks.send = [];
  mocks.bodies = [];
  mocks.year = 1968;
  mocks.instances = [{ id: 'r1', type: 'RADARR', label: 'radarr-4k', isDefault: true }, { id: 's1', type: 'SONARR', label: 'sonarr', isDefault: true }];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (init?.body instanceof FormData) {
      mocks.bodies.push({ url, request: JSON.parse(String(init.body.get('request'))), torrent: init.body.get('torrent') });
      return (url.endsWith('/preflight') ? mocks.preflight.shift()! : mocks.send.shift()!)();
    }
    if (url.startsWith('/api/instances')) return json(mocks.instances);
    if (/\/api\/(radarr|sonarr)\/qualityprofiles/.test(url)) return json([{ id: 4, name: 'HD-1080p' }]);
    if (/\/api\/(radarr|sonarr)\/rootfolders/.test(url)) return json([{ path: '/data/Movies' }]);
    if (/\/api\/(radarr|sonarr)\/lookup/.test(url)) return json([{ title: 'Night of the Living Dead', year: mocks.year, tmdbId: 10331, tvdbId: 10331, library: { exists: false } }]);
    throw new Error(`unexpected ${url}`);
  }));
});
afterEach(() => vi.unstubAllGlobals());

function renderForm(release: ReleaseInput = { kind: 'magnet', magnet: MAGNET }, prefill: LinkPrefill | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (next: ReleaseInput) => (
    <QueryClientProvider client={client}>
      <ManualDownloadForm release={next} suggestedName="Night.of.the.Living.Dead.1968.1080p.BluRay.x264-GRP" prefill={prefill} />
    </QueryClientProvider>
  );
  const result = render(view(release));
  return { ...result, changeRelease: (next: ReleaseInput) => result.rerender(view(next)) };
}

async function chooseFilm() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Movie'), 'night of the living dead');
  await user.click(screen.getByRole('button', { name: 'Search Radarr' }));
  await user.click(await screen.findByRole('button', { name: /Night of the Living Dead \(1968\)/ }));
  // The instance's first profile and folder are chosen once they load.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check' }).hasAttribute('disabled')).toBe(false));
  return user;
}

describe('sending a release to Sonarr/Radarr', () => {
  it.each(['RADARR', 'SONARR'] as const)('sends a title that is not in %s with its add options', async (service) => {
    const app = service === 'RADARR' ? 'Radarr' : 'Sonarr';
    const instanceId = service === 'RADARR' ? 'r1' : 's1';
    const checked = plan();
    checked.plan.service = service;
    checked.plan.instance = { id: instanceId, label: app };
    mocks.preflight.push(() => json(checked));
    mocks.send.push(() => json({ download: { id: 'md2', status: 'QUEUED' } }, 201));
    renderForm({ kind: 'magnet', magnet: MAGNET }, {
      service, instanceId, externalId: 10331, title: 'Night of the Living Dead', release: checked.plan.release.title,
    });
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check' }).hasAttribute('disabled')).toBe(false));
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText(`Night of the Living Dead (1968), will be added to ${app}`)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: `Send to ${app}` }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/torrents/linked/md2'));
    expect(mocks.bodies.map(({ request }) => request)).toEqual([
      expect.objectContaining({ service, instanceId, externalId: 10331, add: expect.objectContaining({ qualityProfileId: 4, rootFolderPath: '/data/Movies' }) }),
      expect.objectContaining({ service, instanceId, externalId: 10331, add: expect.objectContaining({ qualityProfileId: 4, rootFolderPath: '/data/Movies' }), clientRequestId: expect.any(String) }),
    ]);
    expect(mocks.bodies.every(({ request }) => !('arrItemId' in request))).toBe(true);
  });

  it('sends a Prowlarr search result by its token only, starting on the library the search was for', async () => {
    mocks.preflight.push(() => json(plan()));
    const onCancel = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ManualDownloadForm release={{ kind: 'prowlarr', token: 'tok-1' }} suggestedName="Night.of.the.Living.Dead.1968.720p" prefill={null} defaultService="SONARR" onCancel={onCancel} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    // The title field is for a series: the form starts on Sonarr.
    expect(screen.getByLabelText('Series')).toBeTruthy();
    await user.type(screen.getByLabelText('Series'), 'night of the living dead');
    await user.click(screen.getByRole('button', { name: 'Search Sonarr' }));
    await user.click(await screen.findByRole('button', { name: /Night of the Living Dead \(1968\)/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check' }).hasAttribute('disabled')).toBe(false));
    await user.click(screen.getByRole('button', { name: 'Check' }));

    await waitFor(() => expect(mocks.bodies).toHaveLength(1));
    expect(mocks.bodies[0].request).toEqual(expect.objectContaining({
      service: 'SONARR', instanceId: 's1', prowlarrRelease: 'tok-1', releaseTitle: 'Night.of.the.Living.Dead.1968.720p',
    }));
    expect(mocks.bodies[0].request).not.toHaveProperty('magnetUrl');
    expect(mocks.bodies[0].torrent).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it.each(['Radarr', 'Sonarr'])('omits zero and missing years in %s results and the chosen title', async (app) => {
    mocks.year = app === 'Radarr' ? 0 : undefined;
    renderForm();
    const user = userEvent.setup();
    if (app === 'Sonarr') await user.click(screen.getByRole('button', { name: 'Series (Sonarr)' }));
    await user.type(screen.getByLabelText(app === 'Radarr' ? 'Movie' : 'Series'), 'night');
    await user.click(screen.getByRole('button', { name: `Search ${app}` }));
    await user.click(await screen.findByRole('button', { name: 'Night of the Living Dead' }));
    expect(screen.getByText('Night of the Living Dead').textContent).toBe('Night of the Living Dead');
    expect(screen.queryByText(/\(0\)|\(\)/)).toBeNull();
  });

  it('does not promise the app will take a release for a title that has a file', async () => {
    mocks.preflight.push(() => json(plan({ warnings: [{ code: 'TARGET_HAS_FILE', message: 'It already has a file.' }] as PreflightResult['warnings'] })));
    renderForm();
    const user = await chooseFilm();
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Ready to send')).toBeTruthy();
    expect(screen.queryByText('Ready: Radarr will take it')).toBeNull();
  });

  it('checks first, then sends exactly what was checked and opens the linked download', async () => {
    mocks.preflight.push(() => json(plan()));
    mocks.send.push(() => json({ download: { id: 'md1', status: 'QUEUED' } }, 201));
    renderForm();
    const user = await chooseFilm();

    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Ready: Radarr will take it')).toBeTruthy();
    expect(screen.getByText('Bluray-1080p · 1968')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Send to Radarr' }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/torrents/linked/md1'));
    const [checked, sent] = mocks.bodies;
    expect(checked.request).toEqual({
      service: 'RADARR', instanceId: 'r1', externalId: 10331, magnetUrl: MAGNET,
      releaseTitle: 'Night.of.the.Living.Dead.1968.1080p.BluRay.x264-GRP',
      add: { qualityProfileId: 4, rootFolderPath: '/data/Movies', tags: [], minimumAvailability: 'released' },
    });
    const { clientRequestId, ...rest } = sent.request;
    expect(rest).toEqual(checked.request);
    expect(clientRequestId).toMatch(/^[0-9a-f]{32}$/);
  });

  it('checks with the keyboard\'s Go in the release name, and Go never sends', async () => {
    mocks.preflight.push(() => json(plan()));
    renderForm();
    const user = await chooseFilm();
    const name = screen.getByLabelText('Release name') as HTMLInputElement;
    // Check is the field's form's submit button: what a sheet keeps above the iOS keyboard.
    expect(name.form?.querySelector('[type="submit"]')?.textContent).toBe('Check');
    await user.type(name, '{Enter}');
    expect(await screen.findByText('Ready: Radarr will take it')).toBeTruthy();
    expect(mocks.bodies).toHaveLength(1);

    await user.type(name, '{Enter}');
    expect(screen.getByRole('button', { name: 'Send to Radarr' })).toBeTruthy();
    expect(mocks.bodies).toHaveLength(1);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('offers to monitor an unmonitored title, and a changed choice must be checked again', async () => {
    mocks.preflight.push(() => json(plan({ ok: false, errors: [{ code: 'TARGET_UNMONITORED', message: 'Night of the Living Dead is not monitored.' }] })));
    renderForm();
    const user = await chooseFilm();
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Night of the Living Dead is not monitored.')).toBeTruthy();

    await user.click(screen.getByRole('checkbox', { name: /Monitor Night of the Living Dead/ }));
    // The result belonged to the old choices: it is gone, and sending is not offered.
    expect(screen.queryByText('Night of the Living Dead is not monitored.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send to Radarr' })).toBeNull();
    mocks.preflight.push(() => json(plan()));
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText('Ready: Radarr will take it');
    expect(mocks.bodies[1].request.monitorTarget).toBe(true);
  });

  it('shows a refusal from the send itself, and a retry of the same submission keeps its id', async () => {
    mocks.preflight.push(() => json(plan()));
    mocks.send.push(() => { throw new TypeError('Failed to fetch'); });
    mocks.send.push(() => json({ error: 'This release is already being sent.', ...plan({ ok: false, errors: [{ code: 'ALREADY_ACTIVE', message: 'This release is already being sent to radarr-4k.' }] }) }, 409));
    renderForm();
    const user = await chooseFilm();
    await user.click(screen.getByRole('button', { name: 'Check' }));
    await user.click(await screen.findByRole('button', { name: 'Send to Radarr' }));
    await user.click(await screen.findByRole('button', { name: 'Send to Radarr' }));

    expect(await screen.findByText('This release is already being sent to radarr-4k.')).toBeTruthy();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.bodies[1].request.clientRequestId).toBe(mocks.bodies[2].request.clientRequestId);
  });

  it('sends a .torrent file with the request, leaving the name to the torrent', async () => {
    mocks.preflight.push(() => json(plan()));
    const file = new File([new Uint8Array([100, 101])], 'release.torrent');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ManualDownloadForm release={{ kind: 'file', file }} suggestedName="" prefill={null} />
      </QueryClientProvider>,
    );
    const user = await chooseFilm();
    await user.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('Ready: Radarr will take it');
    expect(mocks.bodies[0].torrent).toBeInstanceOf(File);
    expect(mocks.bodies[0].request).not.toHaveProperty('magnetUrl');
    expect(mocks.bodies[0].request).not.toHaveProperty('releaseTitle');
  });

  it('keeps a late answer with the release it checked, not the one on screen when it arrives', async () => {
    let answer!: (response: Response) => void;
    mocks.preflight.push(() => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response);
    const { changeRelease } = renderForm();
    const user = await chooseFilm();
    await user.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(mocks.bodies).toHaveLength(1));

    // The release changes (on the add page, outside this form) while the check runs.
    changeRelease({ kind: 'magnet', magnet: MAGNET.replace('382CC016', '482CC016') });
    answer(json(plan({ ok: false, errors: [{ code: 'TARGET_UNMONITORED', message: 'Night of the Living Dead is not monitored.' }] })));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' }).hasAttribute('disabled')).toBe(false));
    expect(screen.queryByText('Night of the Living Dead is not monitored.')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Monitor/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send to Radarr' })).toBeNull();
  });

  it('treats a different .torrent file as a new release even with the same name, size and date', async () => {
    mocks.preflight.push(() => json(plan()));
    const picked = (bytes: number[]) => new File([new Uint8Array(bytes)], 'release.torrent', { lastModified: 1_700_000_000_000 });
    const { changeRelease } = renderForm({ kind: 'file', file: picked([1, 2]) });
    const user = await chooseFilm();
    await user.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('Ready: Radarr will take it');

    changeRelease({ kind: 'file', file: picked([3, 4]) });
    expect(screen.queryByText('Ready: Radarr will take it')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send to Radarr' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
  });

  it('does not offer to monitor the title to someone who may not change monitoring', async () => {
    mocks.caps.delete('movies.editMonitoring');
    mocks.preflight.push(() => json(plan({ ok: false, errors: [{ code: 'TARGET_UNMONITORED', message: 'Night of the Living Dead is not monitored.' }] })));
    renderForm();
    const user = await chooseFilm();
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Night of the Living Dead is not monitored.')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Monitor/ })).toBeNull();
    expect(screen.getByText(/this account may not change monitoring/)).toBeTruthy();
  });

  it('asks nothing of an app that is not connected', async () => {
    mocks.instances = [{ id: 's1', type: 'SONARR', label: 'sonarr', isDefault: true }];
    renderForm();
    expect(await screen.findByText('No Radarr instance is connected.')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/radarr/'))).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Series (Sonarr)' }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toContain('/api/sonarr/qualityprofiles?instanceId=s1'));
  });

  it('asks for the release before anything can be checked', async () => {
    renderForm({ kind: 'magnet', magnet: '' });
    expect(await screen.findByText('Paste a magnet link first.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check' }).hasAttribute('disabled')).toBe(true);
  });

  it('offers choosing files first, handing over the title and add options instead of checking a release', async () => {
    const onChooseFiles = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ManualDownloadForm release={{ kind: 'magnet', magnet: MAGNET }} suggestedName="x" prefill={null} onChooseFiles={onChooseFiles} />
      </QueryClientProvider>,
    );
    const user = await chooseFilm();
    await user.click(screen.getByRole('checkbox', { name: /Choose files before download/ }));
    expect(screen.queryByLabelText('Release name')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Next: choose files' }));
    expect(onChooseFiles).toHaveBeenCalledWith({
      service: 'RADARR', instanceId: 'r1', externalId: 10331, title: 'Night of the Living Dead',
      add: { qualityProfileId: 4, rootFolderPath: '/data/Movies', tags: [], minimumAvailability: 'released' },
    });
    expect(mocks.bodies).toEqual([]);
  });
});
