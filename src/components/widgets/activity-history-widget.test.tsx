// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const record = (id: number, source: string) => ({ id, source, eventType: 'grabbed', date: '2026-12-31T10:00:00.000Z', sourceTitle: `From ${source}` });
vi.mock('@/lib/widgets/use-widget-data', () => ({
  useWidgetData: () => ({ data: [record(1, 'radarr'), record(2, 'sonarr'), record(3, 'lidarr')], loading: false }),
}));
vi.mock('@/lib/widgets/use-element-size', () => ({ useElementSize: () => ({ ref: { current: null }, width: 390, height: 600 }) }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock('./dashboard-layout-context', () => ({ useDashboardLayout: () => ({ setWidgetLayoutOverride: vi.fn() }) }));
vi.mock('./activity-detail-drawer', () => ({ ActivityDetailDrawer: () => null }));

import { ActivityHistoryWidget } from './activity-history-widget';

it('marks each row with the kind of media its app manages', () => {
  const { container } = render(<ActivityHistoryWidget refreshInterval={30_000} />);
  expect(screen.getByText('From radarr')).toBeTruthy();
  const icons = [...container.querySelectorAll('.lucide-film, .lucide-tv, .lucide-disc-3')];
  expect(icons.map((icon) => ['film', 'tv', 'disc-3'].find((name) => icon.classList.contains(`lucide-${name}`)))).toEqual(['film', 'tv', 'disc-3']);
});
