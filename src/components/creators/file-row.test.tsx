// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FileRow } from './file-row';
import type { ArchiveFile } from './file-types';
import type { FileActions } from './use-file-actions';

vi.mock('./platform', () => ({ useCreatorPlatform: () => ({ id: 'twitch', base: '/twitch' }) }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

const show = (over: Partial<ArchiveFile>, canWatch = false) => {
  const file = {
    id: 'f1', title: 'A stream', thumbnailUrl: null, durationSeconds: 11_112, sizeBytes: 1, videoCodec: 'h264', seen: true,
    watchedAt: null, jellyfinItemId: null, creator: { displayName: 'Someone' }, ...over,
  } as unknown as ArchiveFile;
  const actions = { groupsFor: () => [], swipeFor: () => ({}), marks: { canWatch: () => canWatch } } as unknown as FileActions;
  render(<FileRow file={file} actions={actions} />);
  return screen.getByRole('link');
};

it('shows Seen on the picture, not among the labels, and still reads it out with the row', () => {
  const row = show({});
  const seen = within(row).getByText('Seen');
  expect(seen.parentElement).toBe(within(row).getByText('3:05:12').parentElement);
  expect(row.textContent).toContain('Not in Jellyfin');
  expect(screen.getByRole('link', { name: /Seen.*A stream/ })).toBe(row);
});

it.each([
  ['not seen', { seen: false }, false],
  ['watched, which says it already', { watchedAt: '2026-12-31T00:00:00.000Z' }, false],
  ['only seen, where marking means watched in Jellyfin', { jellyfinItemId: 'j1' }, true],
] as const)('has no Seen for a video that is %s', (_name, over, canWatch) => {
  expect(within(show(over, canWatch)).queryByText('Seen')).toBeNull();
});
