// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/media/fade-in-image', () => ({ FadeInImage: ({ className }: { className: string }) => <i data-testid="cover" className={className} /> }));
vi.mock('@/components/scheduled-alerts/scheduled-alert-dialog', () => ({ ScheduledAlertButton: () => null }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children, className }: { children: React.ReactNode; className?: string }) => <a className={className}>{children}</a> }));

import { AnimeScheduleCard } from './anime-schedule-card';

const entry = {
  id: 1,
  episode: 3,
  airingAt: 1000,
  media: { id: 21, title: 'Whalefall', coverImage: 'https://example.invalid/c.jpg', format: 'TV', studios: [], averageScore: null, meanScore: null, episodes: 12, duration: 24 },
} as unknown as React.ComponentProps<typeof AnimeScheduleCard>['entry'];

afterEach(cleanup);

describe('AnimeScheduleCard', () => {
  it('sets an episode that has aired apart from one still to come', () => {
    render(<AnimeScheduleCard entry={entry} now={2000} />);
    expect(screen.getByText('Whalefall').className).toContain('text-muted-foreground');
    cleanup();
    render(<AnimeScheduleCard entry={entry} now={500} />);
    expect(screen.getByText('Whalefall').className).not.toContain('text-muted-foreground');
  });

  it('fades the cover of an aired episode without showing it before it has loaded', () => {
    render(<AnimeScheduleCard entry={entry} now={2000} />);
    expect(screen.getByTestId('cover').className).toContain('[filter:opacity(0.6)]');
    expect(screen.getByText('Whalefall').closest('a')?.className).not.toContain('opacity');
    cleanup();
    render(<AnimeScheduleCard entry={entry} now={500} />);
    expect(screen.getByTestId('cover').className).not.toContain('filter');
  });
});
