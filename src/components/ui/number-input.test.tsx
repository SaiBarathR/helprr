// @vitest-environment jsdom
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { NumberInput } from './number-input';

function Field({ start, ...props }: { start: number; min?: number; max?: number }) {
  const [value, setValue] = useState(start);
  return (
    <>
      <output>{value}</output>
      <NumberInput aria-label="Field" value={value} onChange={setValue} {...props} />
      <button onClick={() => setValue(start)}>Discard</button>
      <button onClick={() => setValue(77)}>Reload</button>
    </>
  );
}
const current = () => Number(screen.getByRole('status').textContent);
const field = () => screen.getByRole('spinbutton') as HTMLInputElement;

it('lets a number be cleared and typed again without the limits getting in the way', async () => {
  render(<Field start={5} min={1} max={10080} />);
  await userEvent.clear(field());
  expect(field().value).toBe('');
  await userEvent.type(field(), '30');
  expect(field().value).toBe('30');
  expect(current()).toBe(30);
});

it('never hands out a value past the limits, and shows the one it settled on when left', async () => {
  render(<Field start={3} min={3} max={100} />);
  await userEvent.clear(field());
  await userEvent.type(field(), '1');
  expect(field().value).toBe('1');
  expect(current()).toBe(3);
  await userEvent.type(field(), '5');
  expect(current()).toBe(15);
  await userEvent.type(field(), '00');
  expect(current()).toBe(100);
  await userEvent.tab();
  expect(field().value).toBe('100');
});

it('goes back to the last number when left empty, not to 0', async () => {
  render(<Field start={2} />);
  await userEvent.clear(field());
  await userEvent.tab();
  expect(field().value).toBe('2');
  expect(current()).toBe(2);
});

it('is not left at a digit passed on the way when emptied key by key', async () => {
  render(<Field start={0.5} />);
  await userEvent.click(field());
  await userEvent.keyboard('{Backspace}{Backspace}');
  expect(current()).toBe(0);
  await userEvent.keyboard('{Backspace}');
  expect(field().value).toBe('');
  expect(current()).toBe(0.5);
  await userEvent.keyboard('48');
  expect(current()).toBe(48);
});

it('shows a value changed from outside', async () => {
  render(<Field start={2} />);
  await userEvent.clear(field());
  await userEvent.type(field(), '9');
  await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(field().value).toBe('77');
});
