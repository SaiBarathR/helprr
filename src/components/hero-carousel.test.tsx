// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HeroCarousel } from './hero-carousel';

const SECONDS = 1000;
let reducedMotion = false;

beforeEach(() => {
  reducedMotion = false;
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: reducedMotion })));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = () => render(<HeroCarousel slides={[<a key="a" href="/a">A</a>, <a key="b" href="/b">B</a>]} />);
const shown = () => screen.getByText('A').closest('[inert]') ? 'B' : 'A';
const wait = () => act(() => vi.advanceTimersByTime(8 * SECONDS));

it('turns by itself, and keeps the keyboard out of the slides not shown', () => {
  open();
  expect(shown()).toBe('A');
  expect(screen.getByText('B').closest('[inert]')).not.toBeNull();
  wait();
  expect(shown()).toBe('B');
  expect(screen.getByText('B').closest('[inert]')).toBeNull();
});

it('does not turn away from under the focus', () => {
  open();
  // jsdom has no notion of focus from the keyboard.
  vi.spyOn(screen.getByText('A'), 'matches').mockImplementation((selector) => [':focus-visible', '*'].includes(selector));
  act(() => screen.getByText('A').focus());
  wait();
  expect(shown()).toBe('A');
  act(() => screen.getByText('A').blur());
  wait();
  expect(shown()).toBe('B');
});

it('goes on after a tapped dot, which keeps the focus in Chrome', () => {
  open();
  const dot = screen.getByRole('button', { name: 'Go to slide 1' });
  vi.spyOn(dot, 'matches').mockReturnValue(false);
  act(() => dot.focus());
  wait();
  expect(shown()).toBe('B');
});

it('stays still for someone who asked for less motion, until they pick a slide', () => {
  reducedMotion = true;
  open();
  wait();
  expect(shown()).toBe('A');
  fireEvent.click(screen.getByRole('button', { name: 'Go to slide 2' }));
  expect(shown()).toBe('B');
});
