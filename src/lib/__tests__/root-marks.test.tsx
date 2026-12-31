// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { StrictMode, useLayoutEffect } from 'react';
import { act, render } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { THEME_BOOTSTRAP_SCRIPT } from '@/lib/dashboard-theme';
import { restoreRootMarks } from '@/lib/root-marks';

const root = document.documentElement;
const marked = (name = 'watch') => root.hasAttribute(`data-mark-${name}`);

beforeAll(() => { new Function(THEME_BOOTSTRAP_SCRIPT)(); });
afterEach(() => { document.body.innerHTML = ''; });

describe('<root-mark>', () => {
  it('marks <html> as soon as the markup is there, without React, and clears it with it', () => {
    document.body.innerHTML = '<div hidden><root-mark name="watch"></root-mark></div>';
    expect(marked()).toBe(true);
    // React drops server markup it never hydrated without running an effect.
    document.body.firstElementChild!.remove();
    expect(marked()).toBe(false);
  });

  it('stays marked until the last of several leaves', () => {
    const page = render(<><div key="a"><root-mark name="action-bar" /></div><div key="b"><root-mark name="action-bar" /></div></>);
    page.rerender(<><div key="b"><root-mark name="action-bar" /></div></>);
    expect(marked('action-bar')).toBe(true);
    page.unmount();
    expect(marked('action-bar')).toBe(false);
  });

  it('keeps the names apart', () => {
    const page = render(<><root-mark name="player-bar" /><root-mark name="footer-bar" /></>);
    page.rerender(<><root-mark name="player-bar" /></>);
    expect([marked('player-bar'), marked('footer-bar')]).toEqual([true, false]);
  });

  it('keeps its count when streamed markup is moved into place', () => {
    document.body.innerHTML = '<div hidden><root-mark name="watch"></root-mark></div><main></main>';
    document.querySelector('main')!.append(document.querySelector('root-mark')!);
    expect(marked()).toBe(true);
    document.querySelector('main')!.remove();
    expect(marked()).toBe(false);
  });

  it('counts once in Strict Mode, and is there for a layout effect that measures', () => {
    let seen = false;
    function Measures() { useLayoutEffect(() => { seen = marked(); }, []); return null; }
    const page = render(<StrictMode><Measures /><root-mark name="watch" /></StrictMode>);
    expect(seen).toBe(true);
    page.unmount();
    expect(marked()).toBe(false);
  });

  it('counts hydrated server markup once', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = '<root-mark name="watch"></root-mark>';
    const app = await act(async () => hydrateRoot(host, <root-mark name="watch" />));
    expect(marked()).toBe(true);
    await act(async () => app.unmount());
    expect(marked()).toBe(false);
  });

  it('puts the marks back after React cleared the attributes of <html>', () => {
    const page = render(<root-mark name="player-bar" />);
    root.removeAttribute('data-mark-player-bar');
    restoreRootMarks();
    expect(marked('player-bar')).toBe(true);
    page.unmount();
    expect(marked('player-bar')).toBe(false);
  });

  it('is defined once even if the script runs again', () => {
    expect(() => new Function(THEME_BOOTSTRAP_SCRIPT)()).not.toThrow();
  });
});

describe('globals.css', () => {
  const css = readFileSync('src/app/globals.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  // Such a rule restyles the whole page whenever anything is added to it: use a <root-mark>.
  // Takes the part of a selector up to its :has(, from the last space or combinator on
  // (attribute values may hold either, so they go first); one that names no tag or class can match the root too.
  it('has no rule with :has() on the page root', () => {
    const subjects = css.replace(/\[[^\]]*\]/g, '').match(/(?:\([^()]*\)|[^\s{}(),>+~])*:has\(/g) ?? [];
    expect(subjects.length).toBeGreaterThan(0);
    expect(subjects.filter((subject) => /^(?:(?:html|body)(?![\w-])|\*|:)/.test(subject))).toEqual([]);
  });

  it('sets every mark it uses, and uses every mark set', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.tsx') && !file.includes('.test.'));
    const set = files.flatMap((file) => [...readFileSync(`src/${file}`, 'utf8').matchAll(/<root-mark name="([\w-]+)"/g)].map((m) => m[1]));
    const used = new Set([...css.matchAll(/\[data-mark-([\w-]+)\]/g)].map((m) => m[1]));
    expect([...used].sort()).toEqual([...new Set(set)].sort());
  });
});
