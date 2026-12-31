// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/movies/5' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

import { usePinInstance } from './use-pin-instance';

let client: QueryClient;
let loads: string[];
let states: string[];
/** How long each request takes. */
let delays: Record<string, number>;

const load = <T,>(name: string, value: T) => async () => {
  loads.push(name);
  await new Promise((done) => setTimeout(done, delays[name] ?? 0));
  return value;
};

// Next re-renders the page when the address is replaced.
const listeners = new Set<() => void>();
const replaceState = window.history.replaceState.bind(window.history);
window.history.replaceState = (...args) => { replaceState(...args); queueMicrotask(() => listeners.forEach((listener) => listener())); };
const useAddress = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => window.location.search);

/** A detail page: the item, a list that loads beside it, and one the item enables. */
function Page() {
  const instance = new URLSearchParams(useAddress()).get('instance') ?? undefined;
  const at = instance ?? 'default';
  const item = useQuery({ queryKey: ['radarr', 'detail', at, 5], queryFn: load('item', { id: 5, instanceId: 'one' }) });
  usePinInstance(instance, item.data?.instanceId);
  const list = useQuery({ queryKey: ['radarr', 'files', at, 5], queryFn: load('list', ['a file']) });
  const later = useQuery({ queryKey: ['queue', 5, at], queryFn: load('later', ['queued']), enabled: !!item.data });
  useQuery({ queryKey: ['radarr', 'library', 'slim', 'default'], queryFn: load('library', ['every instance']) });
  const state = `${instance ? 'pinned' : 'open'} ${item.isLoading ? 'loading' : 'item'} ${list.isLoading ? 'loading' : 'list'} ${later.isLoading ? 'loading' : 'later'}`;
  if (states.at(-1) !== state) states.push(state);
  return <p>{state}</p>;
}
const open = () => render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
const pinnedPage = () => screen.findByText('pinned item list later');

beforeEach(() => {
  nav.pathname = '/movies/5';
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  loads = [];
  states = [];
  delays = {};
  window.history.replaceState({ __NA: true, kept: 'yes' }, '', '/movies/5?view=x#cast');
});

describe('usePinInstance', () => {
  it('names the instance that answered in the address, and keeps the rest', async () => {
    open();
    await pinnedPage();
    expect(window.location.search).toBe('?view=x&instance=one');
    expect(window.location.hash).toBe('#cast');
    // Next follows the change only without its own marker.
    expect(window.history.state).toEqual({ kept: 'yes' });
  });

  it('loads nothing twice and shows no loading state again, whichever request is the slowest', async () => {
    for (const slowest of ['item', 'list', 'later']) {
      client.clear();
      loads = [];
      states = [];
      delays = { [slowest]: 60 };
      window.history.replaceState(null, '', '/movies/5');
      const view = open();
      await pinnedPage();
      await new Promise((done) => setTimeout(done, 80));
      expect(loads.toSorted()).toEqual(['item', 'later', 'library', 'list']);
      expect(states.filter((state) => state.startsWith('pinned'))).toEqual(['pinned item list later']);
      view.unmount();
    }
  });

  it('waits only a second for a slow request', async () => {
    delays = { list: 60_000 };
    open();
    await new Promise((done) => setTimeout(done, 300));
    expect(window.location.search).toBe('?view=x');
    await waitFor(() => expect(window.location.search).toBe('?view=x&instance=one'), { timeout: 2000 });
    expect(client.getQueryData(['radarr', 'detail', 'one', 5])).toBeDefined();
  });

  it('names the instance at once when the user presses something, but not when they scroll', async () => {
    delays = { list: 60_000 };
    open();
    const page = await screen.findByText(/^open item/);
    fireEvent.pointerDown(page);
    expect(window.location.search).toBe('?view=x');
    const button = document.body.appendChild(document.createElement('button'));
    fireEvent.pointerDown(button);
    button.remove();
    expect(window.location.search).toBe('?view=x&instance=one');
  });

  it('leaves the address alone while another page is on its way, until that is given up', async () => {
    delays = { list: 40 };
    open();
    await screen.findByText(/^open item/);
    window.dispatchEvent(new CustomEvent('helprr:navigation-start', { detail: { kind: 'push', href: '/movies/5/edit', preserveScroll: false } }));
    await new Promise((done) => setTimeout(done, 1200));
    expect(window.location.search).toBe('?view=x');
    window.dispatchEvent(new Event('helprr:navigation-cancel'));
    await pinnedPage();
  });

  it('drops the copies without an instance, and leaves the list of every instance alone', async () => {
    open();
    await pinnedPage();
    await waitFor(() => {
      expect(client.getQueryData(['radarr', 'detail', 'default', 5])).toBeUndefined();
      expect(client.getQueryData(['radarr', 'files', 'default', 5])).toBeUndefined();
    });
    expect(client.getQueryData(['radarr', 'files', 'one', 5])).toEqual(['a file']);
    expect(client.getQueryData(['radarr', 'library', 'slim', 'default'])).toEqual(['every instance']);
    expect(client.getQueryData(['radarr', 'library', 'slim', 'one'])).toBeUndefined();
  });

  it('never replaces a newer copy', async () => {
    client.setQueryData(['radarr', 'detail', 'one', 5], { id: 5, monitored: false }, { updatedAt: Date.now() + 5000 });
    open();
    await pinnedPage();
    expect(client.getQueryData(['radarr', 'detail', 'one', 5])).toEqual({ id: 5, monitored: false });
  });

  it('tells the scroll restorer it is the same view', async () => {
    const started = vi.fn();
    window.addEventListener('helprr:navigation-start', started);
    open();
    await pinnedPage();
    window.removeEventListener('helprr:navigation-start', started);
    expect(started.mock.calls.map(([event]) => event.detail)).toEqual([{ kind: 'replace', href: '/movies/5?view=x&instance=one#cast', preserveScroll: true }]);
  });

  it("leaves another page's address, one that names an instance, and a page that was left alone", async () => {
    delays = { item: 20 };
    const view = open();
    // Back moved the address before the page was gone.
    window.history.replaceState(null, '', '/series/9');
    await new Promise((done) => setTimeout(done, 60));
    expect(window.location.search).toBe('');
    view.unmount();

    window.history.replaceState(null, '', '/movies/5?instance=two');
    const named = open();
    await pinnedPage();
    expect(window.location.search).toBe('?instance=two');
    named.unmount();

    client.clear();
    window.history.replaceState(null, '', '/movies/5');
    delays = { list: 40 };
    const left = open();
    await screen.findByText(/^open item/);
    left.unmount();
    await new Promise((done) => setTimeout(done, 80));
    expect(window.location.search).toBe('');
  });
});
