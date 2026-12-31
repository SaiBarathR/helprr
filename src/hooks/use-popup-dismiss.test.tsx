// @vitest-environment jsdom

import { useRef, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { usePopupDismiss } from './use-popup-dismiss';

function Sort() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  usePopupDismiss(ref, open, setOpen);
  return (
    <div ref={ref}>
      <button onClick={() => setOpen(!open)}>Sort</button>
      {open && <button onClick={() => setOpen(false)}>Newest</button>}
    </div>
  );
}

afterEach(cleanup);

it('gives the focus back to its button after a choice or Escape', () => {
  render(<Sort />);
  const button = screen.getByText('Sort');
  for (const leave of [(row: HTMLElement) => fireEvent.click(row), (row: HTMLElement) => fireEvent.keyDown(row, { key: 'Escape' })]) {
    fireEvent.click(button);
    screen.getByText('Newest').focus();
    leave(screen.getByText('Newest'));
    expect(screen.queryByText('Newest')).toBeNull();
    expect(document.activeElement).toBe(button);
  }
});

it('closes on a press outside', () => {
  render(<Sort />);
  fireEvent.click(screen.getByText('Sort'));
  fireEvent.mouseDown(document.body);
  expect(screen.queryByText('Newest')).toBeNull();
});
