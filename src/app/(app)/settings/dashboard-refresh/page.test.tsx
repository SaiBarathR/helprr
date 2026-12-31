// @vitest-environment jsdom
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-route-view-state', () => ({ useRouteViewState: <T,>(_name: string, initial: T) => useState(initial) }));
vi.mock('@/lib/hooks/use-unsaved-changes-guard', () => ({ useLeaveConfirm: () => ({}), useUnsavedChangesGuard: () => ({}) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/' }));

import DashboardRefreshSettingsPage from './page';

afterEach(() => vi.unstubAllGlobals());

it("names a widget and its default, not the widget's internal id", async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    layouts: [{ id: 'l1', name: 'Desktop', widgets: [{ id: 'stats-grid-1', widgetId: 'stats-grid', x: 0, y: 0, w: 1, h: 1 }], createdAt: '', updatedAt: '' }],
    defaultDesktopLayoutId: 'l1', defaultMobileLayoutId: null,
  })));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DashboardRefreshSettingsPage /></QueryClientProvider>);
  expect(await screen.findByText('Stats Overview')).toBeTruthy();
  expect(screen.getByText(/^default \d+s$/)).toBeTruthy();
  expect(screen.queryByText(/stats-grid-1/)).toBeNull();
});
