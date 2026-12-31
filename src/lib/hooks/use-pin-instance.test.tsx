// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it } from 'vitest';
import { usePinInstance } from './use-pin-instance';

const keyFor = (instance?: string) => ['detail', 5, instance ?? 'default'];
let client: QueryClient;
const pin = (instance: string | undefined, answered: string | undefined) =>
  renderHook(({ a }: { a: string | undefined }) => usePinInstance(instance, a, keyFor), {
    initialProps: { a: answered },
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });

beforeEach(() => {
  client = new QueryClient();
  client.setQueryData(keyFor(), { id: 5, instanceId: 'one' }, { updatedAt: 1000 });
  window.history.replaceState({ __NA: true, kept: 'yes' }, '', '/movies/5?view=x#cast');
});

describe('usePinInstance', () => {
  it('names the instance that answered in the address, and keeps the rest and the loaded item', () => {
    const { rerender } = pin(undefined, undefined);
    expect(window.location.search).toBe('?view=x');
    rerender({ a: 'one' });
    expect(window.location.search).toBe('?view=x&instance=one');
    expect(window.location.hash).toBe('#cast');
    // Next follows the change only without its own marker.
    expect(window.history.state).toEqual({ kept: 'yes' });
    expect(client.getQueryData(keyFor('one'))).toEqual({ id: 5, instanceId: 'one' });
    expect(client.getQueryState(keyFor('one'))?.dataUpdatedAt).toBe(1000);
  });

  it('leaves an address that names one alone', () => {
    pin('two', 'one');
    expect(window.location.search).toBe('?view=x');
    window.history.replaceState(null, '', '/movies/5?instance=two');
    pin(undefined, 'one');
    expect(window.location.search).toBe('?instance=two');
  });
});
