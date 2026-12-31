// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/movies/5' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

import { usePinInstance } from './use-pin-instance';

const keyFor = (instance?: string) => ['detail', 5, instance ?? 'default'];
let client: QueryClient;
const pin = (instance: string | undefined, answered: string | undefined) =>
  renderHook(({ a, i }: { a: string | undefined; i?: string }) => usePinInstance(i, a, keyFor), {
    initialProps: { a: answered, i: instance },
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });

beforeEach(() => {
  nav.pathname = '/movies/5';
  client = new QueryClient();
  client.setQueryData(keyFor(), { id: 5, instanceId: 'one' }, { updatedAt: 1000 });
  window.history.replaceState({ __NA: true, kept: 'yes' }, '', '/movies/5?view=x#cast');
});

describe('usePinInstance', () => {
  it('names the instance that answered in the address, and keeps the rest and the loaded item', () => {
    const { rerender } = pin(undefined, undefined);
    expect(window.location.search).toBe('?view=x');
    rerender({ a: 'one', i: undefined });
    expect(window.location.search).toBe('?view=x&instance=one');
    expect(window.location.hash).toBe('#cast');
    // Next follows the change only without its own marker.
    expect(window.history.state).toEqual({ kept: 'yes' });
    expect(client.getQueryData(keyFor('one'))).toEqual({ id: 5, instanceId: 'one' });
    expect(client.getQueryState(keyFor('one'))?.dataUpdatedAt).toBe(1000);
  });

  it('drops the copy without an instance once the page reads the pinned one', () => {
    const { rerender } = pin(undefined, 'one');
    expect(client.getQueryData(keyFor())).toBeDefined();
    rerender({ a: 'one', i: 'one' });
    expect(client.getQueryData(keyFor())).toBeUndefined();
    expect(client.getQueryData(keyFor('one'))).toBeDefined();
  });

  it('never replaces a newer copy', () => {
    client.setQueryData(keyFor('one'), { id: 5, monitored: false }, { updatedAt: 2000 });
    pin(undefined, 'one');
    expect(client.getQueryData(keyFor('one'))).toEqual({ id: 5, monitored: false });
  });

  it('tells the scroll restorer it is the same view, and leaves another page\'s address alone', () => {
    const started = vi.fn();
    window.addEventListener('helprr:navigation-start', started);
    pin(undefined, 'one');
    expect(started.mock.calls[0][0].detail).toEqual({ kind: 'replace', href: '/movies/5?view=x&instance=one#cast', preserveScroll: true });
    // Back moved the address before the page was gone.
    window.history.replaceState(null, '', '/series/9');
    pin(undefined, 'one');
    expect(window.location.search).toBe('');
    window.removeEventListener('helprr:navigation-start', started);
  });

  it('leaves an address that names one alone', () => {
    pin('two', 'one');
    expect(window.location.search).toBe('?view=x');
    window.history.replaceState(null, '', '/movies/5?instance=two');
    pin(undefined, 'one');
    expect(window.location.search).toBe('?instance=two');
  });
});
