// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

beforeAll(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(cleanup);

it('has the name of the button that opens it', () => {
  render(<Popover defaultOpen><PopoverTrigger asChild><button>Date range</button></PopoverTrigger><PopoverContent>a</PopoverContent></Popover>);
  expect(screen.getByRole('dialog', { name: 'Date range' })).toBeTruthy();
});

it('keeps a name of its own', () => {
  render(<Popover defaultOpen><PopoverTrigger>Tags</PopoverTrigger><PopoverContent aria-label="Pick tags">b</PopoverContent></Popover>);
  expect(screen.getByRole('dialog', { name: 'Pick tags' })).toBeTruthy();
});
