// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  me: null as null | { role: string; seerrUserId: string | null },
  tags: { defaultTags: [] as number[], tags: [] as { id: number; label: string }[] },
  service: {} as Record<string, unknown>,
  posts: [] as Array<{ url: string; body: Record<string, unknown> }>,
  mobile: false,
  gets: [] as string[],
  refuse: null as null | { status: number; error: string },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/permission-provider', () => ({ useMe: () => mocks.me }));
vi.mock('@/hooks/use-is-mobile', () => ({ useIsMobile: () => mocks.mobile }));

import { SeerrRequestModal } from '../seerr-request-modal';

let root: Root;
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
let queryClient: QueryClient;
const render = (
  mode: ComponentProps<typeof SeerrRequestModal>['mode'] = 'create',
  props: Partial<ComponentProps<typeof SeerrRequestModal>> = {},
) => act(async () => root.render(
  <QueryClientProvider client={queryClient}>
    <SeerrRequestModal open onOpenChange={() => {}} mode={mode} requestId={11} mediaType="movie" tmdbId={603} title="The Matrix" {...props} />
  </QueryClientProvider>,
));
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(() => {
  mocks.tags = { defaultTags: [], tags: [] };
  mocks.service = {};
  mocks.posts = [];
  mocks.mobile = false;
  mocks.gets = [];
  mocks.refuse = null;
  localStorage.clear();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (init?.method === 'POST' || init?.method === 'PUT') {
      mocks.posts.push({ url, body: JSON.parse(String(init.body)) });
      if (mocks.refuse) return new Response(JSON.stringify({ error: mocks.refuse.error }), { status: mocks.refuse.status });
      return json({});
    }
    mocks.gets.push(url);
    if (url.startsWith('/api/seerr/service/')) return json({ serverId: 1, defaultProfileId: 4, defaultRootFolder: '/movies', profiles: [], rootFolders: [], languageProfiles: [], ...mocks.tags, ...mocks.service });
    if (url.startsWith('/api/seerr/users')) return json({ results: [{ id: 3, displayName: 'Someone else' }, { id: 7, displayName: 'Owner' }] });
    return new Response(null, { status: 404 });
  }));
  queryClient = client();
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('requests as the signed-in user even when their identity arrives after the service data', async () => {
  mocks.me = null;
  await render();
  await settle();

  mocks.me = { role: 'admin', seerrUserId: '7' };
  await render();
  await vi.waitFor(() => expect(document.body.textContent).toContain('Request As'));
  await settle();

  expect(document.querySelector('[role="combobox"][data-placeholder]')).toBeNull();
  expect(document.body.textContent).toContain('Owner');
});

it('keeps default tags the user removed when their identity arrives', async () => {
  mocks.me = null;
  mocks.tags = { defaultTags: [5], tags: [{ id: 5, label: 'anime' }, { id: 6, label: '4k' }] };
  await render();
  await settle();
  const selectedTag = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'anime');
  await vi.waitFor(() => expect(selectedTag()).toBeTruthy());
  await act(async () => selectedTag()!.click());
  expect(selectedTag()).toBeUndefined();

  mocks.me = { role: 'admin', seerrUserId: '7' };
  await render();
  await settle();

  expect(selectedTag()).toBeUndefined();
  expect(document.body.textContent).toContain('Owner');
});

const submitButton = () => [...document.querySelectorAll('button')].find((b) => ['Request', 'Save'].includes(b.textContent ?? ''));
async function submitAndRead() {
  await vi.waitFor(() => expect(submitButton()?.disabled).toBe(false));
  await settle();
  await act(async () => submitButton()!.click());
  await vi.waitFor(() => expect(mocks.posts).toHaveLength(1));
  return mocks.posts[0];
}
const servers = {
  profiles: [{ id: 4, name: '4k Max OTT Quality' }, { id: 6, name: 'HD' }],
  rootFolders: [{ id: 1, path: '/movies' }, { id: 2, path: '/movies-kids' }],
};

it('remembers the last profile and folder requested on that Seerr server', async () => {
  mocks.me = { role: 'member', seerrUserId: null };
  mocks.service = servers;
  localStorage.setItem('helprr-add-defaults:seerr-radarr:1', JSON.stringify({ profileId: '6', rootFolder: '/movies-kids' }));
  await render();

  const post = await submitAndRead();
  expect(post.url).toBe('/api/seerr/requests');
  expect(post.body).toEqual(expect.objectContaining({ serverId: 1, profileId: 6, rootFolder: '/movies-kids' }));
  expect(JSON.parse(localStorage.getItem('helprr-add-defaults:seerr-radarr:1')!)).toEqual({ profileId: '6', rootFolder: '/movies-kids' });
});

it("falls back to Seerr's default when the remembered profile or folder is gone, or saved for another server", async () => {
  mocks.me = { role: 'member', seerrUserId: null };
  mocks.service = servers;
  localStorage.setItem('helprr-add-defaults:seerr-radarr:1', JSON.stringify({ profileId: '99', rootFolder: '/gone' }));
  localStorage.setItem('helprr-add-defaults:seerr-radarr:2', JSON.stringify({ profileId: '6', rootFolder: '/movies-kids' }));
  await render();

  const post = await submitAndRead();
  expect(post.body).toEqual(expect.objectContaining({ profileId: 4, rootFolder: '/movies' }));
});

it('does not apply the remembered choice when editing an existing request', async () => {
  mocks.me = { role: 'member', seerrUserId: null };
  mocks.service = servers;
  localStorage.setItem('helprr-add-defaults:seerr-radarr:1', JSON.stringify({ profileId: '6', rootFolder: '/movies-kids' }));
  await render('edit');

  const post = await submitAndRead();
  expect(post.url).toBe('/api/seerr/requests/11');
  expect(post.body).toEqual(expect.objectContaining({ profileId: 4, rootFolder: '/movies' }));
});

it('opens as a bottom drawer on a phone and as a dialog on wider screens (gap plan X1)', async () => {
  mocks.me = { role: 'member', seerrUserId: null };
  await render();
  await vi.waitFor(() => expect(submitButton()).toBeTruthy());
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeTruthy();
  expect(document.querySelector('[data-slot="drawer-content"]')).toBeNull();
  await act(async () => root.unmount());

  mocks.mobile = true;
  root = createRoot(document.getElementById('root')!);
  await render();
  await vi.waitFor(() => expect(submitButton()).toBeTruthy());
  const drawer = document.querySelector('[data-slot="drawer-content"]');
  expect(drawer).toBeTruthy();
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  expect(drawer!.textContent).toContain('Request Movie');
  expect(drawer!.textContent).toContain('The Matrix');

  const post = await submitAndRead();
  expect(post.url).toBe('/api/seerr/requests');
});

describe("approving a member's waiting request", () => {
  const approveButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Approve Request')!;
  const field = (name: string) => document.querySelector<HTMLElement>(`[role="combobox"][aria-label="${name}"]`);
  const noteOf = (name: string) => document.getElementById(field(name)?.getAttribute('aria-describedby') ?? '')?.textContent;
  async function pick(name: string, option: string) {
    await act(async () => {
      field(name)!.focus();
      field(name)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await vi.waitFor(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
    const item = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === option)!;
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  }
  const show = async (props: Partial<ComponentProps<typeof SeerrRequestModal>>, role = 'admin') => {
    mocks.me = { role, seerrUserId: '7' };
    await render('approve-pending', { pendingId: 'p1', ...props });
    await vi.waitFor(() => expect(approveButton()).toBeTruthy());
    if (role === 'admin') await vi.waitFor(() => expect(document.body.textContent).toContain('Request As'));
    await settle();
  };
  const approveAndRead = async () => {
    await act(async () => approveButton().click());
    await vi.waitFor(() => expect(mocks.posts).toHaveLength(1));
    return mocks.posts[0];
  };

  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  });

  it('sends choices Seerr offers as they are, and says nothing about them', async () => {
    mocks.service = servers;
    await show({ initialServerId: 1, initialProfileId: 6, initialRootFolder: '/movies-kids', initialTags: [] });
    expect(document.body.textContent).not.toContain('does not offer');
    expect((await approveAndRead()).body).toMatchObject({ serverId: 1, profileId: 6, rootFolder: '/movies-kids', languageProfileId: null });
  });

  it('shows each choice Seerr does not offer, and approves only once the admin has chosen for all of them', async () => {
    // One folder, whose select is hidden as a rule.
    mocks.service = { ...servers, rootFolders: [{ id: 1, path: '/movies' }], tags: [{ id: 5, label: 'anime' }] };
    await show({ initialServerId: 1, initialProfileId: 99, initialRootFolder: '/etc/made-up', initialLanguageProfileId: 3, initialTags: [5, 77] });
    expect(noteOf('Quality Profile')).toBe('Requested with profile 99, which Seerr does not offer. Choose again.');
    expect(noteOf('Root Folder')).toBe('Requested with /etc/made-up, which Seerr does not offer. Choose again.');
    expect(noteOf('Language Profile')).toBe('Requested with language profile 3, which Seerr does not offer. Choose again.');
    expect(field('Root Folder')!.textContent).toBe('Choose a folder');
    expect(approveButton().disabled).toBe(true);

    await pick('Quality Profile', 'HD');
    await pick('Root Folder', '/movies');
    await pick('Language Profile', "Seerr's default");
    expect(approveButton().disabled).toBe(true);
    await act(async () => document.querySelector<HTMLElement>('[aria-label^="Remove tag 77"]')!.click());
    expect(approveButton().disabled).toBe(false);
    // What the member asked for stays readable.
    expect(noteOf('Root Folder')).toBe('Requested with /etc/made-up, which Seerr does not offer.');

    expect((await approveAndRead()).body).toMatchObject({ serverId: 1, profileId: 6, rootFolder: '/movies', languageProfileId: null, tags: [5] });
  });

  it("sends none for Seerr's default, so the member's folder is not used after all", async () => {
    mocks.service = servers;
    await show({ initialRootFolder: '/etc/made-up' });
    await pick('Root Folder', "Seerr's default");
    expect(field('Root Folder')!.textContent).toBe("Seerr's default");
    expect((await approveAndRead()).body).toMatchObject({ rootFolder: null });
  });

  it('asks for every choice again when Seerr no longer offers the server, even for an id the new one has too', async () => {
    mocks.service = servers;
    await show({ initialServerId: 9, initialProfileId: 6, initialTags: [] });
    expect(mocks.gets).toContain('/api/seerr/service/radarr?serverId=9');
    expect(document.body.textContent).toContain('Requested on a server Seerr does not offer. Approving sends it to the default server.');
    expect(noteOf('Quality Profile')).toBe('Requested with profile 6 on that server. Choose again.');
    expect(approveButton().disabled).toBe(true);
    await pick('Quality Profile', 'HD');
    expect((await approveAndRead()).body).toMatchObject({ serverId: 1, profileId: 6 });
  });

  describe('already in Seerr', () => {
    const options = async (name: string) => {
      await act(async () => {
        field(name)!.focus();
        field(name)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await vi.waitFor(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
      return [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    };

    it('marks what it has when its server is gone, and offers only what can be sent instead', async () => {
      mocks.service = { ...servers, rootFolders: [{ id: 1, path: '/movies' }], languageProfiles: [{ id: 2, name: 'English' }], tags: [{ id: 5, label: 'anime' }] };
      await show({
        mode: 'approve', initialServerId: 9, initialProfileId: 6, initialRootFolder: '/old', initialLanguageProfileId: 3, initialTags: [5],
      }, 'member');
      expect(document.body.textContent).toContain('Requested on a server Seerr does not offer. Approving sends it to the default server.');
      expect(noteOf('Quality Profile')).toBe('Requested with profile 6 on that server. Choose again.');
      expect(noteOf('Root Folder')).toBe('Requested with /old on that server. Choose again.');
      expect(approveButton().disabled).toBe(true);

      // An edit cannot empty a choice in Seerr, so there is no default to send.
      expect(await options('Root Folder')).toEqual(['/movies']);
      const folder = document.querySelector<HTMLElement>('[role="option"]')!;
      await act(async () => {
        folder.focus();
        folder.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await pick('Quality Profile', 'HD');
      await pick('Language Profile', 'English');
      await act(async () => document.querySelector<HTMLElement>('[aria-label^="Remove tag 5"]')!.click());
      const sent = await approveAndRead();
      expect(sent.url).toBe('/api/seerr/requests/11/approve');
      expect(sent.body).toMatchObject({ serverId: 1, profileId: 6, rootFolder: '/movies', languageProfileId: 2, tags: [] });
    });

    it('asks for no language profile where the new server has none', async () => {
      mocks.service = servers;
      await show({ mode: 'approve', initialServerId: 9, initialLanguageProfileId: 3, initialTags: [] });
      expect(field('Language Profile')).toBeNull();
      expect((await approveAndRead()).body).not.toHaveProperty('languageProfileId');
    });

    it('leaves what it has alone on its own server, offered or not', async () => {
      mocks.service = servers;
      await show({ mode: 'approve', initialServerId: 1, initialProfileId: 99, initialRootFolder: '/old', initialLanguageProfileId: 3, initialTags: [77] });
      expect(document.body.textContent).not.toContain('Requested with');
      expect(field('Language Profile')).toBeNull();
      expect((await approveAndRead()).body).toMatchObject({ serverId: 1, profileId: 99, rootFolder: '/old', tags: [77] });
    });
  });

  it('loads the options of a 4K server for a 4K request', async () => {
    mocks.service = servers;
    await show({ is4k: true });
    expect(mocks.gets).toContain('/api/seerr/service/radarr?is4k=true');
  });

  it('shows which choice is gone when Seerr changed while the sheet was open', async () => {
    mocks.service = servers;
    await show({ initialRootFolder: '/movies-kids' });
    mocks.service = { ...servers, rootFolders: [{ id: 1, path: '/movies' }] };
    mocks.refuse = { status: 409, error: 'Seerr does not offer the root folder chosen for this request.' };
    await approveAndRead();
    await vi.waitFor(() => expect(noteOf('Root Folder')).toContain('Requested with /movies-kids'));
    expect(approveButton().disabled).toBe(true);
  });

  it("starts over from the new server's options when the member's server is dropped meanwhile", async () => {
    mocks.service = { ...servers, serverId: 2, defaultRootFolder: '/kids', rootFolders: [{ id: 1, path: '/kids' }], defaultTags: [9], tags: [{ id: 9, label: 'kids' }] };
    await show({ initialServerId: 2, initialProfileId: 6 });
    expect(approveButton().disabled).toBe(false);
    mocks.service = { ...servers, serverId: 1 };
    mocks.refuse = { status: 409, error: 'Seerr does not offer the server chosen for this request.' };
    await approveAndRead();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Requested on a server Seerr does not offer'));
    expect(approveButton().disabled).toBe(true);

    mocks.refuse = null;
    mocks.posts = [];
    await pick('Quality Profile', 'HD');
    expect((await approveAndRead()).body).toMatchObject({ serverId: 1, profileId: 6, rootFolder: '/movies', tags: [] });
  });

  it("asks again when Seerr drops the admin's own pick too, and not for a tag the admin removed", async () => {
    mocks.service = { ...servers, tags: [{ id: 5, label: 'anime' }] };
    await show({ initialRootFolder: '/etc/made-up', initialTags: [5] });
    await pick('Root Folder', '/movies-kids');
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'anime')!.click());
    mocks.service = { ...servers, rootFolders: [{ id: 1, path: '/movies' }] };
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['seerr', 'service'] }); });
    await settle();
    expect(noteOf('Root Folder')).toContain('Choose again.');
    expect(document.querySelector('[aria-label^="Remove tag"]')).toBeNull();
    await pick('Root Folder', '/movies');
    expect(approveButton().disabled).toBe(false);
  });

  it('keeps what the admin picked through a refetch that changes nothing of it', async () => {
    mocks.service = { ...servers, defaultTags: [5], tags: [{ id: 5, label: 'anime' }] };
    await show({ initialProfileId: 4 });
    await pick('Quality Profile', 'HD');
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'anime')!.click());
    mocks.service = { ...mocks.service, rootFolders: [{ id: 1, path: '/movies', freeSpace: 7 }, { id: 2, path: '/movies-kids' }] };
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['seerr', 'service'] }); });
    await settle();
    expect((await approveAndRead()).body).toMatchObject({ profileId: 6, tags: [] });
  });
});

it('drops what Seerr stopped offering when a new request is refused for it, so the next try can pass', async () => {
  mocks.me = { role: 'member', seerrUserId: null };
  mocks.service = { ...servers, tags: [{ id: 5, label: 'anime' }], defaultTags: [5] };
  localStorage.setItem('helprr-add-defaults:seerr-radarr:1', JSON.stringify({ profileId: '6', rootFolder: '/movies-kids' }));
  await render();
  mocks.refuse = { status: 400, error: 'Seerr does not offer the chosen root folder and tag. Choose again.' };
  await vi.waitFor(() => expect(submitButton()?.disabled).toBe(false));
  // One folder left: its select is hidden, so the member could not change it.
  mocks.service = { ...servers, rootFolders: [{ id: 1, path: '/movies' }], tags: [], defaultTags: [] };
  expect((await submitAndRead()).body).toMatchObject({ rootFolder: '/movies-kids', tags: [5] });
  await settle();

  mocks.refuse = null;
  mocks.posts = [];
  expect((await submitAndRead()).body).toMatchObject({ profileId: 6, rootFolder: '/movies', tags: [] });
});

it("asks for the 4K version's season status for a 4K series request", async () => {
  await render('approve', { mediaType: 'tv', tmdbId: 1399, is4k: true, initialServerId: 2 });
  await settle();
  expect(mocks.gets).toContain('/api/seerr/tv/1399?is4k=true');
  expect(mocks.gets).toContain('/api/seerr/service/sonarr?is4k=true&serverId=2');
});
