import { defineConfig } from 'vitest/config';
import path from 'path';
import type { Reporter } from 'vitest/node';

// The integration tests skip themselves without their database or Redis. Where CI provides one,
// a skipped test means its variable is missing or misspelled, so the step must fail.
const failOnSkipped: Reporter = {
  onTestRunEnd(modules) {
    const skipped = modules.flatMap((module) => [...module.children.allTests('skipped')]);
    if (skipped.length === 0) return;
    console.error(`FAIL_ON_SKIPPED_TESTS: ${skipped.length} skipped in ${[...new Set(skipped.map((test) => test.module.relativeModuleId))].join(', ')}`);
    process.exitCode = 1;
  },
};

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: ['./vitest.setup.ts'],
    ...(process.env.FAIL_ON_SKIPPED_TESTS ? { reporters: ['default', failOnSkipped] } : {}),
  },
});
