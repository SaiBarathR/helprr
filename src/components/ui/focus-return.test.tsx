// @vitest-environment jsdom

import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogTitle } from './alert-dialog';
import { Dialog, DialogContent, DialogTitle } from './dialog';
import { Drawer, DrawerContent, DrawerTitle } from './drawer';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './dropdown-menu';
import { Sheet, SheetContent, SheetTitle } from './sheet';
import { Tabs, TabsList, TabsTrigger } from './tabs';
import { Input } from './input';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip';
import { returnFocusFromRemoved } from '@/lib/focus-return';
import { skipAutoFocusOnTouch } from '@/lib/touch-autofocus';

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture ??= () => {};
  HTMLElement.prototype.releasePointerCapture ??= () => {};
  HTMLElement.prototype.hasPointerCapture ??= () => false;
  HTMLElement.prototype.scrollIntoView ??= () => {};
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

function DrawerPage() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Filter</button>
      <button>Behind</button>
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerContent>
          <DrawerTitle>Filter</DrawerTitle>
          <button>First</button>
          <button>Last</button>
        </DrawerContent>
      </Drawer>
    </>
  );
}

const LAYERS = {
  Dialog: (open: boolean, setOpen: (open: boolean) => void) => (
    <Dialog open={open} onOpenChange={setOpen}><DialogContent aria-describedby={undefined}><DialogTitle>Edit</DialogTitle></DialogContent></Dialog>
  ),
  AlertDialog: (open: boolean, setOpen: (open: boolean) => void) => (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent aria-describedby={undefined}><AlertDialogTitle>Sure?</AlertDialogTitle><AlertDialogCancel>Cancel</AlertDialogCancel></AlertDialogContent>
    </AlertDialog>
  ),
  Sheet: (open: boolean, setOpen: (open: boolean) => void) => (
    <Sheet open={open} onOpenChange={setOpen}><SheetContent aria-describedby={undefined}><SheetTitle>Details</SheetTitle></SheetContent></Sheet>
  ),
};

function CodePage({ layer }: { layer: keyof typeof LAYERS }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <DropdownMenu>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem onSelect={() => setOpen(true)}>Edit it</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
      {LAYERS[layer](open, setOpen)}
    </>
  );
}

describe('a bottom sheet', () => {
  it('takes the focus when it opens and keeps Tab inside', async () => {
    const user = userEvent.setup();
    render(<DrawerPage />);
    screen.getByRole('button', { name: 'Filter' }).focus();
    await user.keyboard('{Enter}');
    const sheet = await screen.findByRole('dialog', { name: 'Filter' });
    await waitFor(() => expect(document.activeElement).toBe(sheet));
    for (const name of ['First', 'Last', 'First']) {
      await user.tab();
      expect(document.activeElement?.textContent).toBe(name);
    }
  });
});

describe('focus after a sheet or dialog opened from code closes', () => {
  it.each(['Dialog', 'AlertDialog', 'Sheet'] as const)('%s: goes back to the button that opened it', async (layer) => {
    const user = userEvent.setup();
    render(<CodePage layer={layer} />);
    screen.getByRole('button', { name: 'Open' }).focus();
    await user.keyboard('{Enter}');
    await screen.findByRole(layer === 'AlertDialog' ? 'alertdialog' : 'dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open' })));
  });

  it('goes to the menu button when the row that opened it is gone', async () => {
    const user = userEvent.setup();
    render(<CodePage layer="Dialog" />);
    screen.getByRole('button', { name: 'Actions' }).focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menuitem', { name: 'Edit it' });
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Actions' })));
  });

  // iOS doesn't focus a button that is tapped, so the press itself has to count.
  it('goes to a tapped button that never had the focus', async () => {
    render(<CodePage layer="Dialog" />);
    const button = screen.getByRole('button', { name: 'Open' });
    fireEvent.pointerDown(button, { pointerType: 'touch' });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});

it('does not go back to a tab the page has left, which would open it again', async () => {
  const user = userEvent.setup();
  function TabsPage() {
    const [tab, setTab] = useState('indexers');
    const [open, setOpen] = useState(false);
    return (
      <>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList><TabsTrigger value="indexers">Indexers</TabsTrigger><TabsTrigger value="history">History</TabsTrigger></TabsList>
        </Tabs>
        {tab === 'indexers' && <button onClick={() => setOpen(true)}>An indexer</button>}
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent aria-describedby={undefined}><DialogTitle>Indexer</DialogTitle><button onClick={() => { setOpen(false); setTab('history'); }}>See history</button></DialogContent>
        </Dialog>
      </>
    );
  }
  render(<TabsPage />);
  screen.getByRole('tab', { name: 'Indexers' }).focus();
  screen.getByRole('button', { name: 'An indexer' }).focus();
  await user.keyboard('{Enter}');
  (await screen.findByRole('button', { name: 'See history' })).focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByRole('tab', { name: 'History' }).getAttribute('aria-selected')).toBe('true');
});

it.each([['touch', false], ['key', true]] as const)('a focused button after a %s press shows its tooltip: %s', async (input, shown) => {
  render(<TooltipProvider><Tooltip><TooltipTrigger>Mark all</TooltipTrigger><TooltipContent>Mark all as seen</TooltipContent></Tooltip></TooltipProvider>);
  if (input === 'touch') fireEvent.pointerDown(document.body, { pointerType: 'touch' });
  else fireEvent.keyDown(document.body, { key: 'Tab' });
  fireEvent.focus(screen.getByRole('button', { name: 'Mark all' }));
  expect(screen.queryByRole('tooltip') !== null).toBe(shown);
});

it('a dialog that keeps the keyboard down on a phone takes the focus itself', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  render(
    <>
      <button autoFocus>Add</button>
      <Dialog defaultOpen><DialogContent onOpenAutoFocus={skipAutoFocusOnTouch}><DialogTitle>Add user</DialogTitle><input aria-label="Name" /></DialogContent></Dialog>
    </>,
  );
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('dialog')));
});

describe('a player that Stop takes away', () => {
  function PlayerPage({ library = true }: { library?: boolean }) {
    const [playing, setPlaying] = useState(false);
    return (
      <>
        <main id="main">{library && <button onClick={() => setPlaying(true)}>Play album</button>}<button onClick={() => setPlaying(true)}>Play song</button></main>
        <div tabIndex={-1} data-testid="stage" />
        {playing && (
          <div>
            {Array.from({ length: 9 }, (_, i) => <button key={i}>{`Control ${i}`}</button>)}
            <button onClick={() => { setPlaying(false); returnFocusFromRemoved(); }}>Stop</button>
          </div>
        )}
      </>
    );
  }
  const button = (name: string) => screen.getByRole('button', { name });

  it('gives a keyboard its place on the page back, past all of its own buttons', async () => {
    const user = userEvent.setup();
    render(<PlayerPage />);
    button('Play album').focus();
    await user.keyboard('{Enter}');
    screen.getByTestId('stage').focus();
    button('Play song').focus();
    for (let i = 0; i < 10; i += 1) await user.tab();
    screen.getByTestId('stage').focus();
    button('Stop').focus();
    expect(document.activeElement).toBe(button('Stop'));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(button('Play song')));
  });

  it("goes to the page's content when nothing that was used is left", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PlayerPage />);
    button('Play album').focus();
    await user.keyboard('{Enter}');
    button('Stop').focus();
    rerender(<PlayerPage library={false} />);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('main')));
    button('Play song').focus();
    expect(document.getElementById('main')!.hasAttribute('tabindex')).toBe(false);
  });

  it('moves nothing after a mouse', async () => {
    render(<PlayerPage />);
    fireEvent.click(button('Play album'));
    const down = new MouseEvent('pointerdown', { bubbles: true });
    Object.assign(down, { pointerType: 'mouse', pressure: 0.5 });
    button('Stop').dispatchEvent(down);
    fireEvent.click(button('Stop'));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(document.body);
  });
});

describe('a text field', () => {
  it('is marked when a tap or click focused it, so only a keyboard gets the stronger ring', async () => {
    const user = userEvent.setup();
    render(<><button>Before</button><Input aria-label="Search" /></>);
    const field = screen.getByRole('textbox');
    const press = new MouseEvent('pointerdown', { bubbles: true });
    Object.assign(press, { pointerType: 'touch', pressure: 1 });
    field.dispatchEvent(press);
    field.focus();
    expect(field.hasAttribute('data-pointer-focus')).toBe(true);
    // Typing in it does not bring the ring up.
    await user.keyboard('a');
    expect(field.hasAttribute('data-pointer-focus')).toBe(true);
    // Nor does coming back from another tab or app.
    window.dispatchEvent(new Event('blur'));
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(field.hasAttribute('data-pointer-focus')).toBe(true);
    await user.tab({ shift: true });
    await user.tab();
    expect(document.activeElement).toBe(field);
    expect(field.hasAttribute('data-pointer-focus')).toBe(false);
  });
});
