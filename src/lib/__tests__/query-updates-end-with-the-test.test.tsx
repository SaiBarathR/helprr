// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { notifyManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { afterAll, expect, it } from 'vitest';

// vitest.setup.ts: what React Query still has to say when a test ends is said before the
// next test, and for a file's last test before its window is gone.
const client = new QueryClient();
let told = false;

const Data = () => <p>{useQuery({ queryKey: ['data'], queryFn: () => new Promise<string>(() => {}) }).data}</p>;

// Runs after the setup file's afterEach, as the end of the file does.
afterAll(() => expect(told).toBe(true));

it('ends with an update for a component still on its way', () => {
  render(<QueryClientProvider client={client}><Data /></QueryClientProvider>);
  client.setQueryData(['data'], 'new');
  notifyManager.schedule(() => { told = true; });
  expect(told).toBe(false);
});
