// @vitest-environment jsdom

import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scrollBehavior } from '@/lib/reduced-motion';

afterEach(() => vi.unstubAllGlobals());

describe('scrollBehavior', () => {
  it('scrolls at once for someone who asked for less motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }));
    expect(scrollBehavior()).toBe('auto');
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(scrollBehavior()).toBe('smooth');
  });

  it('is what every scroll started by code asks, and the Like pop has the same rule', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file));
    expect(files.length).toBeGreaterThan(500);
    const smooth = files.filter((file) => /behavior:\s*['"]smooth['"]/.test(readFileSync(`src/${file}`, 'utf8')));
    expect(smooth).toEqual([]);
    expect(readFileSync('src/components/recommendations/rec-feed.tsx', 'utf8')).toContain('motion-safe:animate-[like-pop_');
  });
});
