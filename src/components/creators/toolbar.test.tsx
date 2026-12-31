// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('@/components/ui/app-link', () => ({ default: (props: ComponentProps<'a'>) => <a {...props} /> }));

import { TooltipProvider } from '@/components/ui/tooltip';
import { ToolbarButton } from './toolbar';

it('keeps a pinned action at the right edge of a row that scrolls', () => {
  render(<TooltipProvider><ToolbarButton label="Add streamer" href="/add" filled pinned>+</ToolbarButton><ToolbarButton label="Queue" href="/queue">q</ToolbarButton></TooltipProvider>);
  expect(screen.getByRole('link', { name: 'Add streamer' }).className).toContain('sticky right-0');
  expect(screen.getByRole('link', { name: 'Queue' }).className).not.toContain('sticky');
});
