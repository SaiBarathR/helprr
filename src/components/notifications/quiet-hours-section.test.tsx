// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { QuietHoursSection } from './quiet-hours-section';

afterEach(() => vi.unstubAllGlobals());

// The server treats an empty window as off, so the switch alone would mislead.
it.each([[7, 7, true], [23, 7, false]])('%s to %s says nothing is muted: %s', async (start, end, warns) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ quietHoursEnabled: true, quietHoursStart: start, quietHoursEnd: end })));
  render(<QueryClientProvider client={new QueryClient()}><QuietHoursSection /></QueryClientProvider>);
  await screen.findByText('Until');
  expect(Boolean(screen.queryByText(/nothing is muted/))).toBe(warns);
});
