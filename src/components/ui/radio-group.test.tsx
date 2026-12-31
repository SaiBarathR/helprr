// @vitest-environment jsdom
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RadioGroup } from './radio-group';

function Picker({ initial = 'b', arrowsPick, disabled = [], onPick }: {
  initial?: string | null; arrowsPick?: boolean; disabled?: string[]; onPick?: (value: string) => void;
}) {
  const [picked, setPicked] = useState(initial);
  return (
    <>
      <button type="button">before</button>
      <RadioGroup label="Letters" arrowsPick={arrowsPick}>
        {['a', 'b', 'c'].map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={picked === value}
            disabled={disabled.includes(value)}
            onClick={() => { setPicked(value); onPick?.(value); }}
          >
            {value}
          </button>
        ))}
      </RadioGroup>
      <button type="button">after</button>
    </>
  );
}
const focused = () => document.activeElement?.textContent;
const checked = () => screen.queryByRole('radio', { checked: true })?.textContent ?? null;

describe('RadioGroup', () => {
  it('is one Tab stop, on the picked row', async () => {
    const user = userEvent.setup();
    render(<Picker />);
    await user.tab();
    await user.tab();
    expect(focused()).toBe('b');
    await user.tab();
    expect(focused()).toBe('after');
    await user.tab({ shift: true });
    expect(focused()).toBe('b');
  });

  it('moves and picks with the arrow keys, Home and End, wrapping round', async () => {
    const user = userEvent.setup();
    render(<Picker />);
    screen.getByRole('radio', { name: 'b' }).focus();
    for (const [key, expected] of [['ArrowDown', 'c'], ['ArrowRight', 'a'], ['ArrowUp', 'c'], ['ArrowLeft', 'b'], ['Home', 'a'], ['End', 'c']]) {
      await user.keyboard(`{${key}}`);
      expect([focused(), checked()], key).toEqual([expected, expected]);
    }
  });

  it('leaves shortcuts with a modifier to the browser', () => {
    render(<Picker />);
    const row = screen.getByRole('radio', { name: 'b' });
    row.focus();
    for (const modifier of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      expect(fireEvent.keyDown(row, { key: 'ArrowLeft', ...modifier })).toBe(true); // not prevented
    }
    expect([focused(), checked()]).toEqual(['b', 'b']);
  });

  it('enters on the first row when nothing is picked, and picks nothing by that', async () => {
    const user = userEvent.setup();
    render(<Picker initial={null} />);
    await user.tab();
    await user.tab();
    expect([focused(), checked()]).toEqual(['a', null]);
  });

  it('steps over a disabled row', async () => {
    const user = userEvent.setup();
    render(<Picker initial="a" disabled={['b']} />);
    screen.getByRole('radio', { name: 'a' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(checked()).toBe('c');
  });

  it('only moves focus with arrowsPick off; Space picks', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Picker arrowsPick={false} onPick={onPick} />);
    screen.getByRole('radio', { name: 'b' }).focus();
    await user.keyboard('{ArrowDown}');
    expect([focused(), checked()]).toEqual(['c', 'b']);
    expect(onPick).not.toHaveBeenCalled();
    await user.keyboard(' ');
    expect(checked()).toBe('c');
  });
});
