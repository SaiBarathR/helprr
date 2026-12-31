// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { sessionEndedResponse } from '@/lib/server/session-ended-response';

const { warning, dismiss } = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock('sonner', () => ({ toast: { warning, dismiss } }));

const assign = vi.fn();
let answer: () => Promise<Response>;

// A fresh page: the watch is installed once per load.
async function load(pathname = '/twitch') {
  vi.resetModules();
  vi.stubGlobal('location', { pathname, search: '?tab=clips', hash: '', assign });
  window.fetch = vi.fn(() => answer());
  const client = await import('@/lib/query-client');
  client.watchForEndedSession();
  client.watchForEndedSession();
  return client;
}

function type(html: string, value: string): HTMLInputElement {
  document.body.innerHTML = html;
  const field = document.body.firstElementChild as HTMLInputElement;
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  return field;
}

beforeEach(() => {
  vi.clearAllMocks();
  let shown = 0;
  warning.mockImplementation(() => (shown += 1));
  document.body.innerHTML = '';
  answer = async () => sessionEndedResponse();
});
afterEach(() => vi.unstubAllGlobals());

describe('watchForEndedSession', () => {
  it('sends a plain fetch to Login once, back to this page, and still hands over the response', async () => {
    await load();
    const response = await fetch('/api/twitch/rules', { method: 'PUT' });
    await fetch('/api/badges');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(assign).toHaveBeenCalledExactlyOnceWith('/login?next=%2Ftwitch%3Ftab%3Dclips');
    expect(warning).not.toHaveBeenCalled();
  });

  it.each([
    ['a wrong password', () => Response.json({ error: 'Invalid Jellyfin username or password' }, { status: 401 })],
    ['a step-up', () => Response.json({ error: 'Enter your password', needsStepUp: true }, { status: 403 })],
    ['Redis or the database down', () => Response.json({ error: 'Service unavailable' }, { status: 503 })],
    ['a restarting server behind a proxy', () => new Response('Bad gateway', { status: 502 })],
  ])('stays on %s', async (_what, response) => {
    await load();
    answer = async () => response();
    await fetch('/api/x');
    expect(assign).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });

  it('stays, and rejects as before, when nothing answers', async () => {
    await load();
    answer = async () => { throw new TypeError('Failed to fetch'); };
    await expect(fetch('/api/x')).rejects.toThrow('Failed to fetch');
    expect(assign).not.toHaveBeenCalled();
  });

  it('leaves once a dialog that closes on the refused request has left the history', async () => {
    await load();
    const { useCloseOnBack } = await import('@/lib/overlay-history');
    let open = true;
    const Dialog = () => { useCloseOnBack(open, () => {}); return null; };
    const root = createRoot(document.createElement('div'));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const back = vi.spyOn(window.history, 'go');
    await act(async () => root.render(createElement(Dialog)));
    await fetch('/api/x');
    open = false;
    await act(async () => root.render(createElement(Dialog)));
    // A step back after this would stop the page load.
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
    expect(back).toHaveBeenCalledOnce();
    expect(back.mock.invocationCallOrder[0]).toBeLessThan(assign.mock.invocationCallOrder[0]);
    await new Promise((done) => setTimeout(done, 50));
    expect(back).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
  });

  it('tries again when something stopped the page load', async () => {
    vi.useFakeTimers();
    await load();
    await fetch('/api/x');
    await fetch('/api/x');
    expect(assign).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(5000);
    await fetch('/api/x');
    expect(assign).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it.each(['/login', '/setup', '/invite'])('never leaves %s', async (path) => {
    await load(path);
    await fetch('/api/settings');
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('something entered on the page', () => {
  it('asks once instead of leaving, and Sign in goes to Login', async () => {
    await load();
    type('<input type="text">', 'My rule');
    await fetch('/api/twitch/rules', { method: 'PUT' });
    await fetch('/api/badges');
    expect(assign).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledOnce();

    const event = { preventDefault: vi.fn() };
    warning.mock.calls[0][1].action.onClick(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(assign).toHaveBeenCalledOnce();
  });

  it('comes back on the next refused request once closed', async () => {
    await load();
    type('<input type="text">', 'My rule');
    await fetch('/api/x');
    const { action, onDismiss } = warning.mock.calls[0][1];
    // Sign in, then "Stay" on the page's "Leave site?", then closed (Sonner says so twice).
    action.onClick({ preventDefault: vi.fn() });
    onDismiss({ id: 1 });
    await fetch('/api/x');
    onDismiss({ id: 1 });
    await fetch('/api/x');
    expect(warning).toHaveBeenCalledTimes(2);
    expect(assign).toHaveBeenCalledOnce();
  });

  it('leaves once the form is closed or emptied', async () => {
    await load();
    const field = type('<textarea></textarea>', 'Notes');
    await fetch('/api/x');
    expect(assign).not.toHaveBeenCalled();
    field.remove();
    await fetch('/api/x');
    expect(assign).toHaveBeenCalledOnce();
  });

  it.each(['<input type="search">', '<input type="password">', '<input type="text" role="combobox">'])('does not count %s', async (html) => {
    await load();
    type(html, 'abc');
    await fetch('/api/x');
    expect(assign).toHaveBeenCalledOnce();
  });

  it('counts a page that says it is dirty, until it is not', async () => {
    await load();
    const { markPageDirty } = await import('@/lib/unsaved-input');
    const release = markPageDirty();
    await fetch('/api/x');
    expect(assign).not.toHaveBeenCalled();
    release();
    await fetch('/api/x');
    expect(assign).toHaveBeenCalledOnce();
  });

  it('keeps a tap on the message from the dialog the text is in', async () => {
    await load();
    const outside = vi.fn();
    document.addEventListener('pointerdown', outside);
    type('<input type="text">', 'My rule');
    await fetch('/api/x');
    const { className, style } = warning.mock.calls[0][1];
    expect(style).toEqual({ pointerEvents: 'auto' });
    document.body.insertAdjacentHTML('beforeend', `<ol><li class="${className}"><button>Sign in</button></li></ol>`);
    const press = (selector: string) => document.querySelector(selector)!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    press('li button');
    expect(outside).not.toHaveBeenCalled();
    press('ol');
    expect(outside).toHaveBeenCalledOnce();
    document.removeEventListener('pointerdown', outside);
  });

  it('works again for the next session when the person stayed on "Leave site?" and signed in another way', async () => {
    const client = await load();
    type('<input type="text">', 'My rule');
    await fetch('/api/x');
    warning.mock.calls[0][1].action.onClick({ preventDefault: vi.fn() });
    client.dismissSessionEndedMessage();
    document.body.innerHTML = '';
    await fetch('/api/x');
    expect(assign).toHaveBeenCalledTimes(2);
  });

  it('takes the message away when the app leaves the screen', async () => {
    const client = await load();
    client.dismissSessionEndedMessage();
    expect(dismiss).not.toHaveBeenCalled();
    type('<input type="text">', 'My rule');
    await fetch('/api/x');
    client.dismissSessionEndedMessage();
    expect(dismiss).toHaveBeenCalledWith(1);
  });
});
