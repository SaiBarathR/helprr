// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RunPreviewDialog, type QueueDryRunDecision } from './run-preview-dialog';

const decision = (torrentName: string, extra: Partial<QueueDryRunDecision>): QueueDryRunDecision => ({
  hash: torrentName, torrentName, strikeType: 'downloadingMetadata', ruleName: null, reason: 'Stuck downloading metadata',
  linkedArrSource: null, linkedArrTitle: null, private: false, action: 'delete',
  options: { reSearch: false, deletePrivate: false, changeCategory: false }, ...extra,
});
const show = (...decisions: QueueDryRunDecision[]) => render(
  <RunPreviewDialog cleaner="queue" title="Preview" open onOpenChange={() => {}} loading={false} decisions={decisions} onConfirm={vi.fn()} confirming={false} />,
);
const row = (name: string) => within(screen.getByText(name).closest('li')!);

describe('RunPreviewDialog (queue)', () => {
  it('lists a torrent the run would skip apart from the removals, with the reason', () => {
    show(decision('Public', {}), decision('Magnet', { private: null, action: 'skip' }));
    expect(screen.getByRole('heading', { name: 'Would be removed now (1)' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Would be skipped (1)' })).toBeTruthy();
    expect(row('Public').getByText('remove')).toBeTruthy();
    expect(row('Public').getByText('files')).toBeTruthy();
    expect(row('Magnet').queryByText('remove')).toBeNull();
    expect(row('Magnet').queryByText('files')).toBeNull();
    expect(row('Magnet').getByText("Left alone: qBittorrent hasn't said whether it is private, so it is treated as private.")).toBeTruthy();
    expect(screen.getByRole('button', { name: /Confirm and remove/ }).textContent).toContain('(1)');
  });

  it('has nothing to confirm, and no delete warning, when every torrent would be skipped', () => {
    show(decision('Magnet', { private: null, action: 'skip' }));
    expect(screen.getByText('Nothing would be removed right now.')).toBeTruthy();
    expect(screen.queryByText(/also delete the downloaded data/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Nothing to remove' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says a linked torrent of unknown privacy only leaves the app queue', () => {
    show(decision('Linked', { private: null, action: 'removeFromQueue', linkedArrSource: 'sonarr', linkedArrTitle: 'Show' }));
    expect(row('Linked').getByText('remove')).toBeTruthy();
    expect(row('Linked').queryByText('files')).toBeNull();
    expect(row('Linked').getByText("Leaves the app's queue only. The torrent and its files stay: qBittorrent hasn't said whether it is private, so it is treated as private.")).toBeTruthy();
  });

  it('gives the known reasons for a skip too', () => {
    show(
      decision('Private', { private: true, action: 'skip' }),
      decision('Recategorize', { action: 'skip', options: { reSearch: false, deletePrivate: false, changeCategory: true } }),
    );
    expect(row('Private').getByText('Left alone: it is private.')).toBeTruthy();
    expect(row('Recategorize').getByText('Left alone: only Sonarr, Radarr or Lidarr can change its category, and none has it queued.')).toBeTruthy();
  });
});
