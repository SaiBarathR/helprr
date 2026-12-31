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

type Element = { tag: string; attributes: Map<string, string>; labelled: boolean; at: string };

/** Every JSX element of the app, with its attributes' source and whether its row's label is tied to it. */
function elements(): Element[] {
  return sources('src').flatMap((path) => {
    const text = readFileSync(path, 'utf8');
    if (!/<SelectTrigger|type="number"|<button|<Button/.test(text)) return [];
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: Element[] = [];
    const visit = (node: ts.Node, labelled: boolean) => {
      let inside = labelled;
      if (ts.isJsxElement(node)) {
        // Both tie the control inside them to their words.
        const tag = node.openingElement.tagName.getText();
        inside ||= tag === 'label' || (tag === 'FieldRow' && !text.slice(node.pos, node.end).includes('<Select'));
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        found.push({
          tag: node.tagName.getText(),
          attributes: new Map(node.attributes.properties.flatMap((attribute) => (
            ts.isJsxAttribute(attribute)
              ? [[attribute.name.getText(), attribute.initializer?.getText() ?? ''] as const]
              : []
          ))),
          labelled: inside,
          at: `${relative('src', path)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`,
        });
      }
      ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(file, false);
    return found;
  });
}

// A select reads out only its value, and a number box only its number, unless
// it is told its name: the words beside it in the row are not tied to it.
it('gives every select and number box a name', { timeout: 20_000 }, () => {
  const nameless = elements().filter(({ tag, attributes, labelled }) => (
    (tag === 'SelectTrigger' || tag === 'NumberInput' || (/^input$/i.test(tag) && attributes.get('type') === '"number"'))
    && !labelled
    && !['aria-label', 'aria-labelledby', 'id'].some((name) => attributes.has(name))
  ));
  // NumberInput's own box is named by whoever uses it, each checked above.
  expect(nameless.map(({ at }) => at).filter((at) => !at.startsWith('components/ui/number-input.tsx'))).toEqual([]);
});

// The accent colour alone tells a screen reader nothing.
it('says which chip or option is chosen, not only by its colour', { timeout: 20_000 }, () => {
  const silent = elements().filter(({ tag, attributes }) => (
    /^button$/i.test(tag)
    // A Filters button lights up while filters are on, and says how many.
    && !/hasFilter|activeFilters/.test(attributes.get('variant') ?? '')
    && /\?\s*['"`](bg-primary |border-primary |text-primary bg-primary|default['"] : ['"]outline)/.test(`${attributes.get('className') ?? ''} ${attributes.get('variant') ?? ''}`)
    && !['aria-label', 'aria-pressed', 'aria-current', 'aria-checked', 'aria-selected'].some((name) => attributes.has(name))
  ));
  expect(silent.map(({ at }) => at)).toEqual([]);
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
