// @vitest-environment jsdom

import { useState, type ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// vaul needs pointer capture, which jsdom lacks; the drawer shell is not under test.
vi.mock('@/components/ui/drawer', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Drawer: Pass, DrawerClose: Pass, DrawerContent: Pass, DrawerDescription: Pass, DrawerFooter: Pass, DrawerHeader: Pass, DrawerTitle: Pass };
});

import { TorrentDeleteDrawer, type DeleteDrawerState } from '../torrent-delete-drawer';

function Harness({ onDelete }: { onDelete: (state: DeleteDrawerState) => void }) {
  const [state, setState] = useState<DeleteDrawerState>({ open: true, hash: 'abc', name: 'Ubuntu ISO', deleteFiles: false });
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <TorrentDeleteDrawer deleteDrawer={state} setDeleteDrawer={setState} handleDelete={() => onDelete(state)} deleting={false} instanceId="q2" />
    </QueryClientProvider>
  );
}

const answer = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
beforeEach(() => {
  answer.mockReset().mockImplementation(async () => Response.json({ names: [], complete: true }));
  vi.stubGlobal('fetch', answer);
});
afterEach(() => vi.unstubAllGlobals());
const deleteButton = () => screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;

describe('TorrentDeleteDrawer', () => {
  it('uses the app checkbox to opt into deleting the files, with its warning', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    render(<Harness onDelete={onDelete} />);

    const box = screen.getByRole('checkbox', { name: 'Also delete downloaded files' });
    expect(box.getAttribute('data-slot')).toBe('checkbox');
    expect(box.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByText(/permanently delete the downloaded files/)).toBeNull();

    await user.click(screen.getByText('Also delete downloaded files'));
    expect(box.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/permanently delete the downloaded files/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledWith(expect.objectContaining({ hash: 'abc', deleteFiles: true }));

    await user.click(box);
    expect(box.getAttribute('aria-checked')).toBe('false');
  });

  it('names the torrents that would lose their files, before the delete, which stays possible', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    let release = () => {};
    answer.mockImplementation(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return Response.json({ names: ['Movie A', 'Movie B', 'Movie C', 'Movie D'], complete: true });
    });
    render(<Harness onDelete={onDelete} />);
    expect(answer).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox'));
    expect(deleteButton().disabled).toBe(true);
    release();
    const warning = await screen.findByRole('alert');
    expect(warning.textContent).toContain('4 other torrents use these files and will lose them');
    expect(warning.textContent).toContain('Movie C');
    expect(warning.textContent).toContain('and 1 more');
    expect(warning.textContent).not.toContain('Movie D');
    expect(answer.mock.calls[0][0]).toBe('/api/qbittorrent/shared-files?instanceId=q2');
    expect(JSON.parse(String(answer.mock.calls[0][1].body))).toEqual({ hashes: ['abc'] });

    await user.click(deleteButton());
    expect(onDelete).toHaveBeenCalledWith(expect.objectContaining({ deleteFiles: true }));
  });

  it('says when the check failed, and still lets the person delete', async () => {
    const user = userEvent.setup();
    answer.mockImplementation(async () => Response.json({}, { status: 502 }));
    render(<Harness onDelete={vi.fn()} />);
    await user.click(screen.getByRole('checkbox'));
    expect(await screen.findByText(/couldn't check whether other torrents use these files/)).toBeTruthy();
    expect(deleteButton().disabled).toBe(false);
  });
});
