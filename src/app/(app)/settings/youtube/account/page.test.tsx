// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import YoutubeAccountPage from './page';

vi.mock('@/components/ui/app-link', () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));

const CHECKED = '2026-12-30T10:00:00.000Z';

describe('the spare account status', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [{ set: true, valid: null, checkedAt: null }, 'Added, not used yet', false],
    [{ set: true, valid: null, checkedAt: CHECKED }, 'Not confirmed yet', true],
    [{ set: true, valid: true, checkedAt: CHECKED }, 'Working', false],
    [{ set: true, valid: false, checkedAt: CHECKED }, 'Needs signing in again', false],
  ])('reads %o as "%s"', async (status, text, explained) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(status)));
    render(<QueryClientProvider client={new QueryClient()}><YoutubeAccountPage /></QueryClientProvider>);
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText(/failed for another reason/) !== null).toBe(explained);
  });
});
