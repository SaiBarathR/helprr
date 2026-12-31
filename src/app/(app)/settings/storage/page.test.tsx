// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: nav.push }), canGoBackInApp: () => false }));
vi.mock('@/lib/hooks/use-app-settings', () => ({
  useAppSettings: () => ({ settings: { cacheImagesEnabled: false }, loading: false, update: vi.fn() }),
}));

import StorageSettingsPage from './page';

const summary = async (url = '') => Response.json(url.includes('disk-thresholds') ? disks : { total: 12, oldestAt: '2026-10-01T00:00:00.000Z' });
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(summary);

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><StorageSettingsPage /></QueryClientProvider>);
}

const disks = { thresholds: [], disks: [{ diskId: 'd1', label: 'media', path: '/media', freeSpace: 5e11, totalSpace: 1e12 }] };

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockImplementation(summary);
  vi.stubGlobal('fetch', fetchMock);
});

it('a member given only Storage sees cleanup history and may clear it', async () => {
  // The summary and Clear older / Clear all come with this page (the server
  // takes settings.storage for exactly those); the rows stay cleanup.view.
  renderPage();
  await waitFor(() => expect(screen.getByText('12 rows')).toBeTruthy());
  expect(fetchMock).toHaveBeenCalledWith('/api/cleanup/history?summary=true', expect.anything());
  expect(screen.getByText('Clear all')).toBeTruthy();
  expect(screen.getByText('Clear older')).toBeTruthy();
  expect(screen.queryByText(/needs “/)).toBeNull();
});

describe('Clear all confirm', () => {
  async function openClearAll() {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('12 rows')).toBeTruthy());
    await user.click(screen.getByText('Clear all'));
    await user.click(await screen.findByRole('button', { name: 'Yes, delete all' }));
  }

  it('closes once the rows are deleted, with the success toast', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => (
      init?.method === 'DELETE' ? Response.json({ deleted: 12 }) : Response.json({ total: 12, oldestAt: '2026-10-01T00:00:00.000Z' })
    ));
    await openClearAll();

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('Deleted 12 rows', { id: 'cleanup-history-clear' });
  });

  it('stays open beside the error when the delete fails', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => (
      init?.method === 'DELETE'
        ? Response.json({ error: 'Database unavailable' }, { status: 503 })
        : Response.json({ total: 12, oldestAt: '2026-10-01T00:00:00.000Z' })
    ));
    await openClearAll();

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Database unavailable', { id: 'cleanup-history-clear' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Yes, delete all' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

it('asks before leaving with low-space alerts that were never saved', async () => {
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByRole('switch', { name: 'Enable low-space alert for /media' }));
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  expect(await screen.findByText('Discard unsaved changes?')).toBeTruthy();
  expect(nav.push).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(nav.push).toHaveBeenCalledWith('/settings');
});

it('leaves at once when the saved low-space alerts could not be loaded again', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByRole('switch', { name: 'Enable low-space alert for /media' });
  fetchMock.mockImplementation(async (_url, init) => Response.json({}, { status: init?.method === 'PUT' ? 200 : 500 }));
  await user.click(screen.getByRole('button', { name: 'Save low-space alerts' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to load low-space alerts'));
  expect(screen.getByRole('switch', { name: 'Enable low-space alert for /media' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  expect(nav.push).toHaveBeenCalledWith('/settings');
});

it('leaves at once when the low-space alerts are as saved', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByRole('switch', { name: 'Enable low-space alert for /media' });
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  expect(nav.push).toHaveBeenCalledWith('/settings');
});
