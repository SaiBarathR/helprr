// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { queueConfirmation, RunPreviewDialog, type QueueDryRunDecision } from './run-preview-dialog';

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

  it('does not say nothing matches when an app could not be reached', () => {
    render(<RunPreviewDialog cleaner="queue" title="Preview" open onOpenChange={() => {}} loading={false} decisions={[]} warnings={['1 torrent skipped']} onConfirm={vi.fn()} confirming={false} />);
    expect(screen.getByText('Nothing would be removed right now.')).toBeTruthy();
    expect(screen.queryByText(/Nothing matches removal thresholds/)).toBeNull();
  });

  it('says a linked torrent of unknown privacy only leaves the app queue', () => {
    show(decision('Linked', { private: null, action: 'removeFromQueue', linkedArrSource: 'sonarr', linkedArrTitle: 'Show' }));
    expect(row('Linked').getByText('leaves queue')).toBeTruthy();
    expect(row('Linked').queryByText('remove')).toBeNull();
    expect(row('Linked').queryByText('files')).toBeNull();
    expect(row('Linked').getByText("Leaves the app's queue only. The torrent and its files stay: qBittorrent hasn't said whether it is private, so it is treated as private.")).toBeTruthy();
  });

  it('says a recategorized torrent stays in qBittorrent', () => {
    show(decision('Moved', { action: 'changeCategory', linkedArrSource: 'sonarr', linkedArrTitle: 'Show', options: { reSearch: false, deletePrivate: false, changeCategory: true } }));
    expect(row('Moved').getByText('change category')).toBeTruthy();
    expect(row('Moved').queryByText('remove')).toBeNull();
    expect(row('Moved').queryByText('files')).toBeNull();
    expect(row('Moved').getByText("Leaves the app's queue and changes category. The torrent and its files stay in qBittorrent.")).toBeTruthy();
    expect(screen.queryByText(/also delete the downloaded data/)).toBeNull();
  });

  it('warns when a torrent the run deletes might be private', () => {
    show(decision('Unknown', { private: null, options: { reSearch: false, deletePrivate: true, changeCategory: false } }));
    expect(screen.getByText(/hasn't said whether some of these torrents are private/)).toBeTruthy();
    expect(screen.queryByText(/will delete private torrents/)).toBeNull();
  });

  it('shows no file deletion for a torrent whose files another torrent uses', () => {
    const shared = decision('Shared', { private: null, filesShared: true, reason: 'Stalled (files stay: "Other" uses them too)', options: { reSearch: false, deletePrivate: true, changeCategory: false } });
    show(shared);
    expect(row('Shared').getByText('remove')).toBeTruthy();
    expect(row('Shared').queryByText('files')).toBeNull();
    expect(row('Shared').getByText(/files stay: "Other" uses them too/)).toBeTruthy();
    expect(screen.queryByText(/also delete the downloaded data/)).toBeNull();
    // Its own warning, not one that needs the data warning beside it.
    expect(screen.getByText(/hasn't said whether some of these torrents are private/)).toBeTruthy();
    expect(queueConfirmation([shared, decision('Linked', { action: 'removeFromQueue' })]).description).toContain('with their data unless another torrent uses it');
  });

  it('asks to confirm only what the run does', () => {
    const remove = decision('Public', {});
    const queueOnly = decision('Linked', { private: null, action: 'removeFromQueue' });
    expect(queueConfirmation([remove, decision('Magnet', { action: 'skip' })]).title).toBe('Remove 1 torrent?');
    expect(queueConfirmation([remove, remove]).description).toMatch(/^This will remove the torrents listed in the preview from qBittorrent/);
    const mixed = queueConfirmation([remove, queueOnly]);
    expect(mixed.title).toBe('Clean up 2 torrents?');
    expect(mixed.description).toContain('The others stay in qBittorrent');
    expect(queueConfirmation([queueOnly]).description).toMatch(/^The torrents and their files stay in qBittorrent/);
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
