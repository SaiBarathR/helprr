// @vitest-environment jsdom

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { FieldRow } from '@/app/(app)/cleanup/_components/field-row';
import { SizeInput } from '@/app/(app)/cleanup/_components/size-input';
import { SearchInput } from '@/components/media/search-input';
import { TokenInput } from './token-input';

Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /(?<!\.test)\.tsx$/.test(entry.name) ? [path] : [];
  });
}

// A select reads out only its value, and a number box only its number, unless
// it is told its name: the words beside it in the row are not tied to it.
it('gives every select and number box a name', { timeout: 20_000 }, () => {
  const nameless: string[] = [];
  for (const path of sources('src')) {
    const text = readFileSync(path, 'utf8');
    if (!/<SelectTrigger|type="number"/.test(text)) continue;
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node, labelled: boolean) => {
      let inside = labelled;
      if (ts.isJsxElement(node)) {
        // Both tie the control inside them to their words.
        const tag = node.openingElement.tagName.getText();
        inside ||= tag === 'label' || (tag === 'FieldRow' && !text.slice(node.pos, node.end).includes('<Select'));
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const attributes = new Map(node.attributes.properties.flatMap((attribute) => (
          ts.isJsxAttribute(attribute)
            ? [[attribute.name.getText(), attribute.initializer?.getText() ?? ''] as const]
            : []
        )));
        const tag = node.tagName.getText();
        const isControl = tag === 'SelectTrigger' || (/^input$/i.test(tag) && attributes.get('type') === '"number"');
        if (isControl && !inside && !['aria-label', 'aria-labelledby', 'id'].some((name) => attributes.has(name))) {
          nameless.push(`${relative('src', path)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
        }
      }
      ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(file, false);
  }
  expect(nameless).toEqual([]);
});

it('keeps a name on a button whose word turns into a spinner', () => {
  const unnamed = sources(join(process.cwd(), 'src')).filter((file) => (
    /\? \(?\s*<Loader2 (?![^>]*aria-label)[^>]*\/>\s*\)? : \(?\s*['"]/.test(readFileSync(file, 'utf8'))
  ));
  expect(unnamed).toEqual([]);
});

it('names a token box and both parts of a size by their row', () => {
  render(
    <>
      <FieldRow label="Tracker patterns" active>
        <TokenInput value={['example.org']} onChange={() => {}} placeholder="Type a domain" />
      </FieldRow>
      <SizeInput label="Ignore torrents larger than" bytes={null} onChange={() => {}} />
    </>,
  );
  expect(screen.getByRole('textbox', { name: 'Tracker patterns' })).toBeTruthy();
  expect(screen.getByRole('spinbutton', { name: 'Ignore torrents larger than' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'Ignore torrents larger than, unit' })).toBeTruthy();
});

it('says which suggestion the arrow keys are on', async () => {
  const user = userEvent.setup();
  render(<TokenInput id="t" value={[]} onChange={() => {}} suggestions={['sonarr', 'radarr']} />);
  const field = screen.getByRole('combobox');
  await user.click(field);
  await user.keyboard('{ArrowDown}');
  const current = screen.getAllByRole('option').find((option) => option.getAttribute('aria-selected') === 'true');
  expect(current?.id).toBeTruthy();
  expect(field.getAttribute('aria-activedescendant')).toBe(current?.id);
});

it('exposes a search box with recent searches as a combobox, so its open list is announced', () => {
  render(<SearchInput value="" onChange={() => {}} historyKey="k" placeholder="Search movies" />);
  expect(screen.getByRole('combobox', { name: 'Search movies' }).getAttribute('aria-expanded')).toBe('false');
});
