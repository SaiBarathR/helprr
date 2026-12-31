// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  permissions: { template: 'member', effective: { 'movies.add': false } as Record<string, boolean> },
  me: null as { id: string } | null,
}));
vi.mock('@/components/permission-provider', () => ({ useMe: () => mocks.me }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/ui/app-link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import { toast } from 'sonner';
import UsersAdminPage from './page';
import { getQueryClient, resetLoginRedirect } from '@/lib/query-client';

// Radix Select needs these, which jsdom lacks.
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};

const member = {
  id: 'u2', username: 'iso', displayName: 'Iso', role: 'member', status: 'active', template: 'member',
  jellyfinUserId: null, seerrUserId: null, createdAt: '2026-10-01T00:00:00.000Z', lastLoginAt: null,
};

beforeEach(() => {
  mocks.permissions = { template: 'member', effective: { 'movies.add': false } };
  mocks.me = null;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/users') return new Response(JSON.stringify([member]));
    if (url === '/api/users/u2/permissions') return new Response(JSON.stringify(mocks.permissions));
    return new Response(JSON.stringify([]));
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('editing a user', () => {
  it("shows the server's permissions, and follows them when they change on the server (a role change realigns them)", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><UsersAdminPage /></QueryClientProvider>);
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));

    const toggle = await screen.findByRole('switch', { name: 'Add movies to library' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    mocks.permissions = { template: 'admin', effective: { 'movies.add': true } };
    await client.invalidateQueries({ queryKey: ['users', 'permissions', 'u2'] });
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Add movies to library' }).getAttribute('aria-checked')).toBe('true'));
  });

  it('warns when the user can request but not browse Discover', async () => {
    mocks.permissions = { template: 'member', effective: { 'requests.create': true, 'discover.view': false } };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><UsersAdminPage /></QueryClientProvider>);
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    expect(await screen.findByText(/Can request, but can.t browse Discover/)).toBeTruthy();

    mocks.permissions = { template: 'member', effective: { 'requests.create': true, 'discover.view': true } };
    await client.invalidateQueries({ queryKey: ['users', 'permissions', 'u2'] });
    await waitFor(() => expect(screen.queryByText(/Can request, but can.t browse Discover/)).toBeNull());
  });

  it('shows Prowlarr search as on, and fixed, while Manage Prowlarr includes it', async () => {
    mocks.permissions = { template: 'member', effective: { 'prowlarr.view': true, 'prowlarr.search': false, 'prowlarr.manage': true } };
    render(<QueryClientProvider client={new QueryClient()}><UsersAdminPage /></QueryClientProvider>);
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));

    const search = await screen.findByRole('switch', { name: /^Search Prowlarr indexers/ });
    expect(search.getAttribute('aria-checked')).toBe('true');
    expect((search as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Included in Manage Prowlarr.')).toBeTruthy();
  });

  it('warns when the user can search Prowlarr but not open its page', async () => {
    mocks.permissions = { template: 'member', effective: { 'prowlarr.view': false, 'prowlarr.search': true } };
    render(<QueryClientProvider client={new QueryClient()}><UsersAdminPage /></QueryClientProvider>);
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));

    expect(await screen.findByText(/Can search, but can.t open the Prowlarr page/)).toBeTruthy();
    expect((screen.getByRole('switch', { name: /^Search Prowlarr indexers/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('permissions another admin changes meanwhile', () => {
  const caps = { 'movies.add': true, 'series.add': true, 'music.view': true };
  const names = { movies: 'Add movies to library', series: /Add series/ };
  let stored: { template: string; effective: Record<string, boolean> };
  let sent: Array<{ loaded: unknown; permissions: Record<string, boolean> }>;
  const toggle = (name: string | RegExp) => screen.findByRole('switch', { name });
  const isOn = async (name: string | RegExp) => (await toggle(name)).getAttribute('aria-checked') === 'true';

  beforeEach(async () => {
    vi.mocked(toast.error).mockClear();
    stored = { template: 'member', effective: { ...caps } };
    sent = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/users') return Response.json([member]);
      if (url !== '/api/users/u2/permissions') return Response.json([]);
      if (init?.method !== 'PUT') return Response.json(stored);
      const body = JSON.parse(String(init.body));
      sent.push(body);
      if (JSON.stringify(body.loaded) !== JSON.stringify(stored)) return Response.json({ error: 'Changed' }, { status: 409 });
      stored = { template: stored.template, effective: body.permissions };
      return Response.json(stored);
    }));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><UsersAdminPage /></QueryClientProvider>);
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    await toggle(names.movies);
  });

  it('are not given back: the switch goes back, the current ones appear, and the next one saves', async () => {
    stored = { template: 'member', effective: { ...caps, 'series.add': false } };
    await userEvent.click(await toggle(names.movies));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Changed'));
    expect(stored.effective).toEqual({ ...caps, 'series.add': false });
    await waitFor(async () => expect(await isOn(names.series)).toBe(false));
    expect(await isOn(names.movies)).toBe(true);

    await userEvent.click(await toggle(names.movies));
    await waitFor(() => expect(stored.effective).toEqual({ ...caps, 'series.add': false, 'movies.add': false }));
  });

  it('two switches in a row both save', async () => {
    await userEvent.click(await toggle(names.movies));
    await waitFor(async () => expect(await toggle(names.series)).toHaveProperty('disabled', false));
    await userEvent.click(await toggle(names.series));
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() => expect(stored.effective).toEqual({ 'movies.add': false, 'series.add': false, 'music.view': true }));
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('invite and reset links', () => {
  const TOKEN = 'c'.repeat(43);
  const expiresAt = '2026-11-14T12:00:00.000Z';

  function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><UsersAdminPage /></QueryClientProvider>);
  }

  it('creates an invited user and shows the link once', async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
      if (url === '/api/users' && init?.method === 'POST') {
        return new Response(JSON.stringify({
          ...member, id: 'u3', username: 'newbie', status: 'pending', hasPassword: false,
          passwordLink: { purpose: 'invite', expiresAt }, linkToken: TOKEN,
        }), { status: 201 });
      }
      if (url === '/api/users') return new Response(JSON.stringify([member]));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.type(screen.getByLabelText('Username'), 'newbie');
    await userEvent.type(screen.getByLabelText('Display name'), 'New');
    // Invite is the default, so there is no password to invent.
    expect(screen.queryByLabelText('Password')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Create and get link' }));

    const field = await screen.findByLabelText('Invite link for @newbie');
    expect((field as HTMLInputElement).value).toBe(`${window.location.origin}/invite#${TOKEN}`);
    const sent = calls.find((c) => c.url === '/api/users' && c.body)?.body;
    expect(sent).toMatchObject({ invite: true });
    expect(sent).not.toHaveProperty('password');
  });

  it('goes to sign in when the session ended while the form was open', async () => {
    resetLoginRedirect();
    const assign = vi.fn();
    vi.stubGlobal('location', { pathname: '/settings/users', search: '', hash: '', origin: 'http://localhost', assign });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({ error: 'Unauthorized' }, { status: 401 });
      return Response.json(url === '/api/users' ? [member] : []);
    }));
    render(<QueryClientProvider client={getQueryClient()}><UsersAdminPage /></QueryClientProvider>);
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    expect(screen.getByLabelText('Username').getAttribute('autocapitalize')).toBe('none');
    await userEvent.type(screen.getByLabelText('Username'), 'newbie');
    await userEvent.type(screen.getByLabelText('Display name'), 'New');
    await userEvent.click(screen.getByRole('button', { name: 'Create and get link' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/login?next=%2Fsettings%2Fusers'));
    getQueryClient().clear();
    resetLoginRedirect();
  });

  it('builds the invite link on APP_ORIGIN when the server sends one', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/users' && init?.method === 'POST') {
        return new Response(JSON.stringify({
          ...member, id: 'u3', username: 'newbie', status: 'pending', hasPassword: false,
          passwordLink: { purpose: 'invite', expiresAt }, linkToken: TOKEN, linkOrigin: 'https://helprr.example.com',
        }), { status: 201 });
      }
      if (url === '/api/users') return new Response(JSON.stringify([member]));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.type(screen.getByLabelText('Username'), 'newbie');
    await userEvent.type(screen.getByLabelText('Display name'), 'New');
    await userEvent.click(screen.getByRole('button', { name: 'Create and get link' }));
    const field = await screen.findByLabelText('Invite link for @newbie');
    expect((field as HTMLInputElement).value).toBe(`https://helprr.example.com/invite#${TOKEN}`);
  });

  it('turns the invite link off when a Jellyfin account is picked', async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
      if (url === '/api/jellyfin/users') return new Response(JSON.stringify({ users: [{ Id: 'jf-7', Name: 'Jelly Seven' }] }));
      if (url === '/api/users' && init?.method === 'POST') {
        return new Response(JSON.stringify({ ...member, id: 'u3', username: 'jelly', passwordLink: null }), { status: 201 });
      }
      if (url === '/api/users') return new Response(JSON.stringify([member]));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.type(screen.getByLabelText('Username'), 'jelly');
    await userEvent.type(screen.getByLabelText('Display name'), 'Jelly');
    expect(screen.getByRole('switch', { name: 'Invite link' }).getAttribute('aria-checked')).toBe('true');

    // Role, Jellyfin account, Seerr account.
    await userEvent.click(screen.getAllByRole('combobox')[1]);
    await userEvent.click(await screen.findByRole('option', { name: 'Jelly Seven' }));
    expect(screen.getByRole('switch', { name: 'Invite link' }).getAttribute('aria-checked')).toBe('false');

    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/users' && c.body)).toBe(true));
    expect(calls.find((c) => c.url === '/api/users' && c.body)?.body).toMatchObject({ invite: false, jellyfinUserId: 'jf-7' });
  });

  it('makes and revokes a reset link for an active local user', async () => {
    const local = { ...member, hasPassword: true, passwordLink: null };
    const methods: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/users/u2/password-link') {
        methods.push(init?.method ?? 'GET');
        return init?.method === 'POST'
          ? new Response(JSON.stringify({ token: TOKEN, purpose: 'reset', expiresAt, origin: 'https://helprr.example.com' }), { status: 201 })
          : new Response(JSON.stringify({ revoked: true }));
      }
      if (url === '/api/users') return new Response(JSON.stringify([local]));
      if (url === '/api/users/u2/permissions') return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Make link' }));

    expect(((await screen.findByLabelText('Password reset link for @iso')) as HTMLInputElement).value)
      .toBe(`https://helprr.example.com/invite#${TOKEN}`);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(screen.queryByLabelText('Password reset link for @iso')).toBeNull());
    expect(methods).toEqual(['POST', 'DELETE']);
  });
});

describe('two-step sign-in', () => {
  function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><UsersAdminPage /></QueryClientProvider>);
  }

  it('shows it in the list, and turns it off for a member after a confirm', async () => {
    let on = true;
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/users/u2/totp') {
        calls.push(init?.method ?? 'GET');
        on = false;
        return new Response(JSON.stringify({ ok: true, revokedSessions: 2 }));
      }
      if (url === '/api/users') return new Response(JSON.stringify([{ ...member, hasPassword: true, passwordLink: null, twoStepEnabled: on }]));
      if (url === '/api/users/u2/permissions') return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    expect(await screen.findByText(/two-step on/)).toBeDefined();
    await userEvent.click(screen.getByRole('button', { name: /Iso/ }));

    await userEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm.textContent).toContain('Turn off two-step sign-in for Iso?');
    expect(calls).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Turn off' }));

    await waitFor(() => expect(calls).toEqual(['DELETE']));
    await waitFor(() => expect(screen.queryByText(/two-step on/)).toBeNull());
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
  });

  it('says two-step off for an account with a Helprr password, and nothing for a Jellyfin-only one', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/users') {
        return new Response(JSON.stringify([
          { ...member, hasPassword: true, passwordLink: null, twoStepEnabled: false },
          { ...member, id: 'u3', username: 'jelly', displayName: 'Jelly', hasPassword: false, hasJellyfinLink: true, passwordLink: null, twoStepEnabled: false },
        ]));
      }
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    const local = await screen.findByRole('button', { name: /Iso/ });
    expect(local.textContent).toContain('two-step off');
    const jellyfinOnly = screen.getByRole('button', { name: /Jelly @jelly/ });
    expect(jellyfinOnly.textContent).not.toContain('two-step');
  });

  it("says your own reset link turns your two-step sign-in off too", async () => {
    mocks.me = { id: 'u2' };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/users') return new Response(JSON.stringify([{ ...member, hasPassword: true, passwordLink: null, twoStepEnabled: true }]));
      if (url === '/api/users/u2/permissions') return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    expect(await screen.findByText(/signs them out everywhere and turns off two-step sign-in/)).toBeDefined();
  });

  it('asks for your password and a code before making your own reset link while your two-step sign-in is on', async () => {
    mocks.me = { id: 'u2' };
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/users/u2/password-link' && init?.method === 'POST') {
        sent.push(JSON.parse(init.body as string));
        return new Response(JSON.stringify({ token: 'c'.repeat(43), purpose: 'reset', expiresAt: '2026-11-08T12:00:00.000Z' }), { status: 201 });
      }
      if (url === '/api/users') return new Response(JSON.stringify([{ ...member, hasPassword: true, passwordLink: null, twoStepEnabled: true }]));
      if (url === '/api/users/u2/permissions') return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    const make = await screen.findByRole('button', { name: 'Make link' });
    expect(make.hasAttribute('disabled')).toBe(true);
    await userEvent.type(screen.getByLabelText('Your current password'), 'my password');
    await userEvent.type(screen.getByLabelText('Authenticator or recovery code'), '123456');
    await userEvent.click(make);
    await screen.findByLabelText('Password reset link for @iso');
    expect(sent).toEqual([{ currentPassword: 'my password', code: '123456' }]);
  });

  it("asks for nothing extra on someone else's reset link", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/users/u2/password-link' && init?.method === 'POST') {
        sent.push(JSON.parse(init.body as string));
        return new Response(JSON.stringify({ token: 'c'.repeat(43), purpose: 'reset', expiresAt: '2026-11-08T12:00:00.000Z' }), { status: 201 });
      }
      if (url === '/api/users') return new Response(JSON.stringify([{ ...member, hasPassword: true, passwordLink: null, twoStepEnabled: true }]));
      if (url === '/api/users/u2/permissions') return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    expect(screen.queryByLabelText('Your current password')).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Make link' }));
    await screen.findByLabelText('Password reset link for @iso');
    expect(sent).toEqual([{}]);
  });

  it('offers no turn-off for your own account', async () => {
    mocks.me = { id: 'u2' };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/users') return new Response(JSON.stringify([{ ...member, hasPassword: true, passwordLink: null, twoStepEnabled: true }]));
      if (url === '/api/users/u2/permissions') return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    expect(await screen.findByRole('link', { name: 'Account → Two-step sign-in' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
  });
});

describe('API tokens in the editor', () => {
  const token = {
    id: 'tok-1', name: 'Homepage', scopes: ['activity.view'], activeScopes: ['activity.view'],
    expiresAt: null, createdAt: '2026-11-01T00:00:00.000Z', lastUsedAt: null,
  };

  function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><UsersAdminPage /></QueryClientProvider>);
  }

  it("lists a user's tokens and turns one off after a confirm", async () => {
    let tokens = [token];
    const deletes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/users/u2/api-tokens/tok-1' && init?.method === 'DELETE') {
        deletes.push(url);
        tokens = [];
        return new Response(JSON.stringify({ revoked: true }));
      }
      if (url === '/api/users/u2/api-tokens') return new Response(JSON.stringify({ tokens, allowed: true }));
      if (url === '/api/users') return new Response(JSON.stringify([{ ...member, hasPassword: true, passwordLink: null }]));
      if (url === '/api/users/u2/permissions') return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    expect(await screen.findByText('Homepage')).toBeDefined();
    expect(screen.getByText(/Made .* · not used yet · no expiry/)).toBeDefined();
    expect(screen.getByText('Download queue (size and items)')).toBeDefined();

    await userEvent.click(screen.getByRole('button', { name: 'Turn off Homepage' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm.textContent).toContain('Turn off “Homepage” for Iso?');
    expect(deletes).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(deletes).toEqual(['/api/users/u2/api-tokens/tok-1']));
    await waitFor(() => expect(screen.queryByText('Homepage')).toBeNull());
  });

  it('says when their tokens do not work because api.tokens is off for them', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/users/u2/api-tokens') return new Response(JSON.stringify({ tokens: [token], allowed: false }));
      if (url === '/api/users') return new Response(JSON.stringify([{ ...member, hasPassword: true, passwordLink: null }]));
      if (url === '/api/users/u2/permissions') return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    expect(await screen.findByText(/These don.t work: “Make personal API tokens” is off for them/)).toBeDefined();
  });
});

describe('giving admin asks for your password, and a code while your two-step sign-in is on', () => {
  const me = { ...member, id: 'me', username: 'boss', displayName: 'Boss', role: 'admin', hasPassword: true, passwordLink: null };

  function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><UsersAdminPage /></QueryClientProvider>);
  }

  function stubUsers(list: unknown[], sent: Array<{ url: string; body: unknown }>) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' || init?.method === 'PATCH') {
        sent.push({ url, body: JSON.parse(init.body as string) });
        if (url.endsWith('/password-link')) {
          return new Response(JSON.stringify({ token: 'c'.repeat(43), purpose: 'reset', expiresAt: '2026-11-08T12:00:00.000Z' }), { status: 201 });
        }
        return new Response(JSON.stringify({ ...member, id: 'u3' }), { status: url === '/api/users' ? 201 : 200 });
      }
      if (url === '/api/users') return new Response(JSON.stringify(list));
      if (url.endsWith('/permissions')) return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
  }

  it('adds an admin only with your password and code, and a member with neither', async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; body: unknown }> = [];
    stubUsers([{ ...me, twoStepEnabled: true }, member], sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.type(screen.getByLabelText('Username'), 'newbie');
    await userEvent.type(screen.getByLabelText('Display name'), 'New');
    expect(screen.queryByLabelText('Your current password')).toBeNull();

    await userEvent.click(screen.getAllByRole('combobox')[0]);
    await userEvent.click(await screen.findByRole('option', { name: 'Admin' }));
    const create = screen.getByRole('button', { name: 'Create and get link' });
    expect(create.hasAttribute('disabled')).toBe(true);
    await userEvent.type(screen.getByLabelText('Your current password'), 'my password');
    expect(create.hasAttribute('disabled')).toBe(true);
    await userEvent.type(screen.getByLabelText('Authenticator or recovery code'), ' 123456 ');
    await userEvent.click(create);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ role: 'admin', currentPassword: 'my password', code: '123456' });
  });

  it('makes a member admin with your password alone while your two-step sign-in is off', async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; body: unknown }> = [];
    stubUsers([{ ...me, twoStepEnabled: false }, { ...member, hasPassword: true, passwordLink: null }], sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    expect(screen.queryByLabelText('Your current password')).toBeNull();
    await userEvent.click(screen.getAllByRole('combobox')[0]);
    await userEvent.click(await screen.findByRole('option', { name: 'Admin' }));
    expect(screen.queryByLabelText('Authenticator or recovery code')).toBeNull();
    const save = screen.getByRole('button', { name: 'Save details' });
    expect(save.hasAttribute('disabled')).toBe(true);
    await userEvent.type(screen.getByLabelText('Your current password'), 'my password');
    await userEvent.click(save);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: '/api/users/u2', body: { role: 'admin', currentPassword: 'my password' } });
    expect(sent[0].body).not.toHaveProperty('code');
  });

  it("asks before another admin's reset link, but not before a member's edit", async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; body: unknown }> = [];
    const other = { ...member, role: 'admin', hasPassword: true, passwordLink: null, twoStepEnabled: false };
    stubUsers([{ ...me, twoStepEnabled: true }, other], sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    const make = await screen.findByRole('button', { name: 'Make link' });
    expect(make.hasAttribute('disabled')).toBe(true);
    await userEvent.type(screen.getByLabelText('Your current password'), 'my password');
    await userEvent.type(screen.getByLabelText('Authenticator or recovery code'), '123456');
    await userEvent.click(make);
    await screen.findByLabelText('Password reset link for @iso');
    expect(sent).toEqual([{ url: '/api/users/u2/password-link', body: { currentPassword: 'my password', code: '123456' } }]);
  });

  it('shows the fields when the server asks, though the list said member (made admin elsewhere)', async () => {
    mocks.me = { id: 'me' };
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/users/u2/password-link' && init?.method === 'POST') {
        const body = JSON.parse(init.body as string);
        sent.push(body);
        if (!body.currentPassword) {
          return new Response(JSON.stringify({ error: 'Giving admin access needs your current password.', needsStepUp: true, needsCode: false }), { status: 403 });
        }
        return new Response(JSON.stringify({ token: 'c'.repeat(43), purpose: 'reset', expiresAt: '2026-11-08T12:00:00.000Z' }), { status: 201 });
      }
      if (url === '/api/users') return new Response(JSON.stringify([{ ...me, twoStepEnabled: false }, { ...member, hasPassword: true, passwordLink: null }]));
      if (url.endsWith('/permissions')) return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    expect(screen.queryByLabelText('Your current password')).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Make link' }));
    await userEvent.type(await screen.findByLabelText('Your current password'), 'my password');
    expect(screen.queryByLabelText('Authenticator or recovery code')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Make link' }));
    await screen.findByLabelText('Password reset link for @iso');
    expect(sent).toEqual([{}, { currentPassword: 'my password' }]);
  });
});

describe('round 10: the Admin template, turning an admin back on, and another admin’s two-step', () => {
  const me = { ...member, id: 'me', username: 'boss', displayName: 'Boss', role: 'admin', hasPassword: true, passwordLink: null, twoStepEnabled: true };

  function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><UsersAdminPage /></QueryClientProvider>);
  }

  function stub(target: Record<string, unknown>, sent: Array<{ url: string; method: string; body: unknown }>) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET') {
        sent.push({ url, method: init.method, body: init.body ? JSON.parse(init.body as string) : undefined });
        if (url.endsWith('/permissions')) {
          const body = JSON.parse(init.body as string);
          return new Response(JSON.stringify({ template: body.template, effective: { 'movies.add': true } }));
        }
        return new Response(JSON.stringify({ ok: true, ...member }));
      }
      if (url === '/api/users') return new Response(JSON.stringify([me, target]));
      if (url.endsWith('/permissions')) return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
  }

  it('the Admin template waits for your password and code; the Member template applies at once', async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; method: string; body: unknown }> = [];
    stub({ ...member, hasPassword: true, passwordLink: null, twoStepEnabled: false }, sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    await screen.findByRole('switch', { name: 'Add movies to library' });

    await userEvent.click(screen.getAllByRole('combobox').at(-1)!);
    await userEvent.click(await screen.findByRole('option', { name: 'Admin template' }));
    expect(sent).toEqual([]);
    const apply = screen.getByRole('button', { name: 'Apply Admin template' });
    expect(apply.hasAttribute('disabled')).toBe(true);
    await userEvent.type(screen.getByLabelText('Your current password'), 'my password');
    await userEvent.type(screen.getByLabelText('Authenticator or recovery code'), '123456');
    await userEvent.click(apply);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      url: '/api/users/u2/permissions', method: 'PUT',
      body: { template: 'admin', currentPassword: 'my password', code: '123456' },
    });
    await waitFor(() => expect(screen.queryByLabelText('Your current password')).toBeNull());

    await userEvent.click(screen.getAllByRole('combobox').at(-1)!);
    await userEvent.click(await screen.findByRole('option', { name: 'Member template' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toEqual({ template: 'member', loaded: expect.anything() });
  });

  it('backing out of the Admin template through the menu sends nothing (it would clear their overrides)', async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; method: string; body: unknown }> = [];
    stub({ ...member, hasPassword: true, passwordLink: null, twoStepEnabled: false }, sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    await screen.findByRole('switch', { name: 'Add movies to library' });
    await userEvent.click(screen.getAllByRole('combobox').at(-1)!);
    await userEvent.click(await screen.findByRole('option', { name: 'Admin template' }));
    await userEvent.click(screen.getAllByRole('combobox').at(-1)!);
    await userEvent.click(await screen.findByRole('option', { name: 'Member template' }));
    expect(screen.queryByRole('button', { name: 'Apply Admin template' })).toBeNull();
    expect(sent).toEqual([]);
  });

  it('a toggle the server refuses for every capability shows the fields, and the next one sends them', async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(init.body as string);
        sent.push({ url, method: 'PUT', body });
        if (!body.currentPassword) {
          return new Response(JSON.stringify({ error: 'Giving every capability needs your current password.', needsStepUp: true, needsCode: false }), { status: 403 });
        }
        return new Response(JSON.stringify({ template: 'member', effective: { 'movies.add': true } }));
      }
      if (url === '/api/users') return new Response(JSON.stringify([{ ...me, twoStepEnabled: false }, { ...member, hasPassword: true, passwordLink: null, twoStepEnabled: false }]));
      if (url.endsWith('/permissions')) return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    const toggle = await screen.findByRole('switch', { name: 'Add movies to library' });
    await userEvent.click(toggle);
    await userEvent.type(await screen.findByLabelText('Your current password'), 'my password');
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    await userEvent.click(toggle);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toMatchObject({ permissions: { 'movies.add': true }, currentPassword: 'my password' });
    await waitFor(() => expect(screen.queryByLabelText('Your current password')).toBeNull());
  });

  it('turning a disabled admin back on asks for your password and code; a disabled member does not', async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; method: string; body: unknown }> = [];
    stub({ ...member, role: 'admin', status: 'disabled', hasPassword: true, passwordLink: null, twoStepEnabled: false }, sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    expect(screen.queryByLabelText('Your current password')).toBeNull();
    await userEvent.click(screen.getAllByRole('combobox')[1]);
    await userEvent.click(await screen.findByRole('option', { name: 'Active' }));
    const save = screen.getByRole('button', { name: 'Save details' });
    expect(save.hasAttribute('disabled')).toBe(true);
    await userEvent.type(screen.getByLabelText('Your current password'), 'my password');
    await userEvent.type(screen.getByLabelText('Authenticator or recovery code'), '123456');
    await userEvent.click(save);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ status: 'active', currentPassword: 'my password', code: '123456' });
  });

  it("renaming another admin asks for your password and code (a proxy sign-in finds them by name)", async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; method: string; body: unknown }> = [];
    stub({ ...member, role: 'admin', hasPassword: true, passwordLink: null, twoStepEnabled: false }, sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    // The reset-link section asks on its own; the details form asks once the name changes.
    const asked = () => screen.queryAllByLabelText('Your current password');
    const before = asked().length;
    const name = screen.getAllByLabelText('Username').at(-1)!;
    await userEvent.clear(name);
    await userEvent.type(name, 'eve');
    expect(asked()).toHaveLength(before + 1);
    await userEvent.type(asked()[0], 'my password');
    await userEvent.type(screen.getAllByLabelText('Authenticator or recovery code')[0], '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ username: 'eve', currentPassword: 'my password', code: '123456' });
  });

  it('a disabled member turns back on with no password asked', async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; method: string; body: unknown }> = [];
    stub({ ...member, status: 'disabled', hasPassword: true, passwordLink: null, twoStepEnabled: false }, sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    await userEvent.click(screen.getAllByRole('combobox')[1]);
    await userEvent.click(await screen.findByRole('option', { name: 'Active' }));
    expect(screen.queryByLabelText('Your current password')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).not.toHaveProperty('currentPassword');
  });

  it("turning off another admin's two-step sends your password and code; a member's sends nothing", async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; method: string; body: unknown }> = [];
    stub({ ...member, role: 'admin', hasPassword: true, passwordLink: null, twoStepEnabled: true }, sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    const turnOff = await screen.findByRole('button', { name: 'Turn off' });
    expect(turnOff.hasAttribute('disabled')).toBe(true);
    // The two-step section's own fields (the reset link asks for its own too).
    const passwords = screen.getAllByLabelText('Your current password');
    const codes = screen.getAllByLabelText('Authenticator or recovery code');
    await userEvent.type(passwords.at(-1)!, 'my password');
    await userEvent.type(codes.at(-1)!, '123456');
    await userEvent.click(turnOff);
    const confirm = await screen.findByRole('alertdialog');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ url: '/api/users/u2/totp', method: 'DELETE', body: { currentPassword: 'my password', code: '123456' } });
  });

  it("a member's two-step turns off with no body", async () => {
    mocks.me = { id: 'me' };
    const sent: Array<{ url: string; method: string; body: unknown }> = [];
    stub({ ...member, hasPassword: true, passwordLink: null, twoStepEnabled: true }, sent);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ url: '/api/users/u2/totp', method: 'DELETE', body: undefined });
  });
});

describe('saving details on a page that is out of date', () => {
  const me = { ...member, id: 'me', username: 'boss', displayName: 'Boss', role: 'admin', hasPassword: true, passwordLink: null, twoStepEnabled: false };
  const other = { ...me, ...member, jellyfinUserId: 'jf-1', seerrUserId: 'se-1' };
  let stored: Record<string, unknown>;
  let sent: Array<Record<string, unknown>>;
  let client: QueryClient;

  /** Stores what a save names, as the route does, and asks for the password where the route would. */
  function openPage(target: Record<string, unknown>) {
    mocks.me = { id: 'me' };
    stored = { ...target };
    sent = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(init.body as string);
        sent.push(body);
        const { currentPassword, ...fields } = body;
        const intoAdmin = stored.role === 'admin' && ['username', 'jellyfinUserId'].some((key) => key in fields && fields[key] !== stored[key]);
        if (!currentPassword && (intoAdmin || (fields.role === 'admin' && stored.role !== 'admin'))) {
          return new Response(JSON.stringify({ error: 'This needs your current password.', needsStepUp: true, needsCode: false }), { status: 403 });
        }
        Object.assign(stored, fields);
        return new Response(JSON.stringify({ ...stored, passwordLink: undefined }));
      }
      if (url === '/api/users') return new Response(JSON.stringify([me, stored]));
      if (url === '/api/jellyfin/users') return new Response(JSON.stringify({ users: [{ Id: 'jf-1', Name: 'Jelly one' }, { Id: 'jf-2', Name: 'Jelly two' }] }));
      if (url.endsWith('/permissions')) return new Response(JSON.stringify(mocks.permissions));
      return new Response(JSON.stringify([]));
    }));
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><UsersAdminPage /></QueryClientProvider>);
  }
  const openDialog = async () => userEvent.click(await screen.findByRole('button', { name: /Iso/ }));
  const type = async (label: string, value: string) => {
    await userEvent.clear(screen.getByLabelText(label));
    if (value) await userEvent.type(screen.getByLabelText(label), value);
  };
  const pick = async (label: string, option: string) => {
    await userEvent.click(screen.getByRole('combobox', { name: label }));
    await userEvent.click(await screen.findByRole('option', { name: option }));
  };
  /** The upper part: the reset link of another admin asks for a password of its own. */
  const details = () => within(screen.getByRole('button', { name: 'Save details' }).parentElement!);
  const save = async () => {
    const before = sent.length;
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(sent).toHaveLength(before + 1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save details' }).querySelector('.animate-spin')).toBeNull());
  };
  /** Another admin's save, which this page has not heard of. */
  const elsewhere = (fields: Record<string, unknown>) => Object.assign(stored, fields);
  const refetch = () => client.refetchQueries({ queryKey: ['users'] });

  it.each([
    ['', false],
    [' after the list was read again', true],
  ])('a new display name does not undo what another admin saved%s', async (_when, listReadAgain) => {
    openPage(other);
    await openDialog();
    const changed = { username: 'iso2', role: 'admin', status: 'disabled', jellyfinUserId: 'jf-2', seerrUserId: 'se-2' };
    elsewhere(changed);
    if (listReadAgain) {
      await refetch();
      await waitFor(() => expect((screen.getByLabelText('Username') as HTMLInputElement).value).toBe('iso2'));
      expect(screen.getByRole('combobox', { name: 'Role' }).textContent).toBe('Admin');
    }
    await type('Display name', 'Isolde');
    await save();
    expect(sent).toEqual([{ displayName: 'Isolde' }]);
    expect(stored).toMatchObject({ ...changed, displayName: 'Isolde' });
    // The dialog then shows what is stored.
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Role' }).textContent).toBe('Admin'));
    expect((screen.getByLabelText('Display name') as HTMLInputElement).value).toBe('Isolde');
  });

  it('keeps what was typed when the list is read again', async () => {
    openPage(other);
    await openDialog();
    await type('Display name', 'Isolde');
    await pick('Jellyfin account', 'Not linked');
    elsewhere({ displayName: 'Other', jellyfinUserId: 'jf-2', role: 'admin' });
    await refetch();
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Role' }).textContent).toBe('Admin'));
    expect((screen.getByLabelText('Display name') as HTMLInputElement).value).toBe('Isolde');
    expect(screen.getByRole('combobox', { name: 'Jellyfin account' }).textContent).toBe('Not linked');
  });

  it('sends a role that was picked, also a demotion', async () => {
    openPage({ ...other, role: 'admin' });
    await openDialog();
    await pick('Role', 'Member');
    expect(details().queryByLabelText('Your current password')).toBeNull();
    await save();
    expect(sent).toEqual([{ role: 'member' }]);
    expect(stored.role).toBe('member');
  });

  it('sends a cleared link as null, and leaves the other one out', async () => {
    openPage(other);
    await openDialog();
    await pick('Jellyfin account', 'Not linked');
    await save();
    await pick('Seerr account', 'Not linked');
    await save();
    expect(sent).toEqual([{ jellyfinUserId: null }, { seerrUserId: null }]);
    expect(stored).toMatchObject({ jellyfinUserId: null, seerrUserId: null });
  });

  it('sends a cleared username, which the server refuses, and keeps it cleared', async () => {
    openPage(other);
    await openDialog();
    const answer = fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return answer(url, init);
      sent.push(JSON.parse(init.body as string));
      return new Response(JSON.stringify({ error: 'Username is required' }), { status: 400 });
    }));
    await type('Username', '');
    await save();
    expect(sent).toEqual([{ username: '' }]);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Username is required'));
    expect((screen.getByLabelText('Username') as HTMLInputElement).value).toBe('');
  });

  it('leaves out a field that was put back', async () => {
    openPage(other);
    await openDialog();
    await pick('Role', 'Admin');
    expect(details().getByLabelText('Your current password')).toBeDefined();
    await pick('Role', 'Member');
    expect(details().queryByLabelText('Your current password')).toBeNull();
    await type('Username', 'iso');
    await type('Display name', 'Isolde');
    await save();
    expect(sent).toEqual([{ displayName: 'Isolde' }]);
  });

  it('locks the fields while a save runs, so putting one back is not lost', async () => {
    openPage(other);
    await openDialog();
    const answer = fetch;
    let finish = () => {};
    const waiting = new Promise<void>((resolve) => { finish = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') await waiting;
      return answer(url, init);
    }));
    await type('Display name', 'Isolde');
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await userEvent.type(screen.getByLabelText('Display name'), 'x');
    for (const name of ['Role', 'Status', 'Jellyfin account', 'Seerr account']) {
      await userEvent.click(screen.getByRole('combobox', { name }));
      expect(screen.queryAllByRole('option')).toEqual([]);
    }
    expect((screen.getByLabelText('Display name') as HTMLInputElement).value).toBe('Isolde');
    finish();
    await waitFor(() => expect(screen.getByLabelText('Display name').matches(':disabled')).toBe(false));
    await type('Display name', 'Iso');
    await save();
    expect(sent).toEqual([{ displayName: 'Isolde' }, { displayName: 'Iso' }]);
  });

  it('a second save sends only the second change', async () => {
    openPage(other);
    await openDialog();
    await pick('Role', 'Admin');
    await userEvent.type(details().getByLabelText('Your current password'), 'my password');
    await save();
    await waitFor(() => expect(details().queryByLabelText('Your current password')).toBeNull());
    await type('Display name', 'Isolde');
    await save();
    expect(sent).toEqual([{ role: 'admin', currentPassword: 'my password' }, { displayName: 'Isolde' }]);
  });

  it.each([
    ['username', () => type('Username', 'iso3'), { username: 'iso3' }],
    ['cleared Jellyfin link', () => pick('Jellyfin account', 'Not linked'), { jellyfinUserId: null }],
  ])("asks for the password before another admin's %s", async (_field, change, body) => {
    openPage({ ...other, role: 'admin' });
    await openDialog();
    await type('Display name', 'Isolde');
    expect(details().queryByLabelText('Your current password')).toBeNull();
    await change();
    const button = screen.getByRole('button', { name: 'Save details' });
    expect(button.hasAttribute('disabled')).toBe(true);
    await userEvent.type(details().getByLabelText('Your current password'), 'my password');
    await save();
    expect(sent).toEqual([{ displayName: 'Isolde', ...body, currentPassword: 'my password' }]);
  });

  it('asks when the server does, though the page still says member, and keeps the change', async () => {
    openPage(other);
    await openDialog();
    elsewhere({ role: 'admin' });
    await type('Username', 'iso3');
    await save();
    await userEvent.type(await details().findByLabelText('Your current password'), 'my password');
    await save();
    expect(sent).toEqual([{ username: 'iso3' }, { username: 'iso3', currentPassword: 'my password' }]);
    expect(stored).toMatchObject({ role: 'admin', username: 'iso3' });
  });
});
