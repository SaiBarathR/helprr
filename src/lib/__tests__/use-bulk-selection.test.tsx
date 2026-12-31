// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetOverlayHistoryForTests } from '@/lib/overlay-history';
import { useBulkSelection } from '@/lib/use-bulk-selection';

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
const back = async () => {
  act(() => window.history.back());
  await settle();
};

beforeEach(() => {
  resetOverlayHistoryForTests();
  window.history.pushState({ __NA: true }, '', '/dashboard');
  window.history.pushState({ __NA: true }, '', '/movies');
});
afterEach(() => resetOverlayHistoryForTests());

describe('selecting several rows and Back', () => {
  it('leaves selection on the first Back and the page on the next', async () => {
    const { result } = renderHook(() => useBulkSelection());
    act(() => {
      result.current.enter();
      result.current.selectMany(['1:1', '1:2']);
    });
    await settle();
    await back();
    expect(result.current.selectionMode).toBe(false);
    expect(result.current.count).toBe(0);
    expect(window.location.pathname).toBe('/movies');
    await back();
    expect(window.location.pathname).toBe('/dashboard');
  });

  it('needs one Back to leave the page after Done', async () => {
    const { result } = renderHook(() => useBulkSelection());
    act(() => result.current.enter());
    await settle();
    act(() => result.current.exit());
    await settle();
    await back();
    expect(window.location.pathname).toBe('/dashboard');
  });
});
