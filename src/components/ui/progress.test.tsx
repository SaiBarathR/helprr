// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Progress } from './progress';

afterEach(cleanup);

it('tells a screen reader how far along it is', () => {
  const { rerender } = render(<Progress value={42} />);
  const bar = () => screen.getByRole('progressbar', { name: 'Progress' });
  expect(bar().getAttribute('aria-valuenow')).toBe('42');
  rerender(<Progress value={undefined} />);
  expect(bar().getAttribute('aria-valuenow')).toBe('0');
  rerender(<Progress value={100.4} aria-label="Peer has" />);
  expect(screen.getByRole('progressbar', { name: 'Peer has' }).getAttribute('aria-valuenow')).toBe('100');
});
