import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Over plain http there is no navigator.clipboard, so the call itself throws. Only an
// awaited call inside a try says so; `.then(ok, failed)` never got as far as `failed`,
// and the button did nothing at all.
it('awaits every clipboard write, so a copy that cannot work says so', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .map((name) => join('src', name))
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
  const calls = files.flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/^.*navigator\.clipboard\.writeText.*$/gm)]
    .map(([line]) => ({ file, line: line.trim() })));
  expect(calls.length).toBeGreaterThan(10);
  expect(calls.filter(({ line }) => !line.startsWith('await '))).toEqual([]);
});
