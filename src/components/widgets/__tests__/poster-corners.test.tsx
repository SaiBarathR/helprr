// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Poster } from '../bento-primitives';

const tick = (container: HTMLElement) => container.querySelector('svg')!.parentElement!.style;

it('keeps the in-library tick off the rating', () => {
  const { container } = render(<Poster rating="7.4" check />);
  expect(screen.getByText(/7\.4/).style.right).toBe('5px');
  expect([tick(container).left, tick(container).right]).toEqual(['5px', '']);
});

it('leaves the tick in the right corner of a poster without a rating', () => {
  const { container } = render(<Poster check />);
  expect([tick(container).left, tick(container).right]).toEqual(['', '5px']);
});
