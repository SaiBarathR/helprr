// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ me: null as unknown }));
vi.mock('@/components/permission-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/permission-provider')>()),
  useMe: () => mocks.me,
}));
vi.mock('@/components/ui/quick-context-menu', () => ({
  QuickContextMenu: ({ children, actions }: { children: React.ReactNode; actions: { id: string; label: string; onSelect: () => void }[] }) => (
    <div>{children}{actions.map((a) => <button key={a.id} type="button" onClick={a.onSelect}>{a.label}</button>)}</div>
  ),
}));

import { useUIStore } from '@/lib/store';
import { NavOrderSettings } from '../nav-order-settings';

const shown = () => screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label'));

beforeEach(() => {
  useUIStore.getState().resetNavConfig();
  mocks.me = { role: 'member', capabilities: { 'dashboard.view': true, 'calendar.view': true, 'activity.view': true } };
});

it('lists only the sections this person can open', () => {
  render(<NavOrderSettings />);
  expect(shown()).toEqual(['Show Dashboard', 'Show Activity', 'Show Calendar']);
  // Three plus Settings fit in the tabs.
  expect(screen.queryByText('More menu')).toBeNull();
});

it('moves an item past the hidden ones, to where the person sees it go', () => {
  render(<NavOrderSettings />);
  // Activity's own "Move down": the hidden sections sit between it and Calendar.
  screen.getAllByRole('button', { name: 'Move down' })[1].click();
  const order = useUIStore.getState().navOrder;
  expect(order.indexOf('calendar')).toBeLessThan(order.indexOf('activity'));
  expect(order).toContain('torrents');
});
