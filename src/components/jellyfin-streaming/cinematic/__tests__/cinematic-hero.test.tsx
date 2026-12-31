// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { JellyfinItem } from '@/types/jellyfin';

const mocks = vi.hoisted(() => ({ can: vi.fn() }));
vi.mock('@/lib/hooks/use-compact-viewport', () => ({ useCompactViewport: () => true }));
vi.mock('@/components/permission-provider', () => ({ useCan: mocks.can }));
vi.mock('@/components/jellyfin-streaming/cinematic/watch-modal', () => ({ useWatchModal: () => null }));
vi.mock('@/components/jellyfin-streaming/cinematic/use-preview-item', () => ({ usePreviewSource: () => ({}) }));
vi.mock('@/components/jellyfin-streaming/cinematic/hover-preview-slot', () => ({ useHoverPreviewActive: () => false }));
vi.mock('@/components/media/fade-in-image', () => ({ FadeInImage: () => null }));

import { CinematicHero } from '../cinematic-hero';

afterEach(() => vi.unstubAllGlobals());

// The favorite route refuses anyone without the permission.
it.each([[true], [false]])('offers My List on a phone only to someone who may change it: %s', (allowed) => {
  mocks.can.mockImplementation((cap: string) => cap === 'jellyfin.watchedState' && allowed);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CinematicHero items={[{ Id: 'a', Name: 'Film', Type: 'Movie' } as JellyfinItem]} onPlay={() => {}} />
    </QueryClientProvider>,
  );
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'My List' }) !== null).toBe(allowed);
});
