// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const allowed = vi.hoisted(() => ({ caps: [] as string[] }));
vi.mock('@/components/permission-provider', () => ({ useCan: (cap: string) => allowed.caps.includes(cap) }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock('@/components/settings/nav-order-settings', () => ({ NavOrderSettings: () => null }));
vi.mock('@/components/settings/new-video-count-settings', () => ({ NewVideoCountSettings: () => null }));
vi.mock('@/components/settings/install-app-section', () => ({ InstallAppSection: () => null }));
vi.mock('@/components/settings/calendar-monitored-default-row', () => ({ CalendarMonitoredDefaultRow: () => null }));
vi.mock('@/components/settings/anime-carousel-settings', () => ({ AnimeCarouselSettings: () => <p>Anime carousels</p> }));

import AppearanceSettingsPage from './page';

afterEach(cleanup);

it.each([
  ['jellyfin.view', 'Cinematic mode'],
  ['calendar.view', 'Backdrop opacity'],
  ['anime.view', 'Anime carousels'],
  ['discover.view', 'Discover layout'],
])('shows the settings of a section only with %s', (cap, label) => {
  allowed.caps = [];
  render(<AppearanceSettingsPage />);
  expect(screen.getByText('Haptic feedback')).toBeTruthy();
  expect(screen.queryByText(label)).toBeNull();
  cleanup();

  allowed.caps = [cap];
  render(<AppearanceSettingsPage />);
  expect(screen.getByText(label)).toBeTruthy();
});
