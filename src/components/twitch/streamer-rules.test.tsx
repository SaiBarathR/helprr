// @vitest-environment jsdom

import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuleLayerValue } from '@/components/creators/policy-editor';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/ui/floating-action-bar', () => ({
  FloatingActionBar: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import { StreamerRules } from './streamer-rules';

function Harness() {
  const [draft, setDraft] = useState<RuleLayerValue | null>(null);
  return <StreamerRules streamerId="streamer-1" draft={draft} setDraft={setDraft} />;
}

function renderRules() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
  return client;
}

describe('StreamerRules', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps an edit made while a save is running', async () => {
    let finishSave: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => (init?.method === 'PUT'
      ? new Promise<Response>((resolve) => { finishSave = resolve; })
      : Promise.resolve(new Response(JSON.stringify({ defaultPolicy: {}, typePolicies: {}, streamer: null })))));
    vi.stubGlobal('fetch', fetchMock);
    renderRules();

    await userEvent.type(await screen.findByRole('spinbutton', { name: 'Longer than' }), '5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Shorter than' }), '9');
    finishSave(new Response('{}'));

    await waitFor(() => expect(screen.getByText('Unsaved changes')).toBeTruthy());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false));
    expect(screen.getByRole('spinbutton', { name: 'Shorter than' })).toHaveProperty('value', '9');
    expect(screen.getByRole('spinbutton', { name: 'Longer than' })).toHaveProperty('value', '5');
  });

  it('clears the save bar when nothing changed during the save', async () => {
    let streamer: unknown = null;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const { policy, typePolicies } = JSON.parse(String(init.body));
        streamer = { policy, typePolicies };
        return new Response('{}');
      }
      return new Response(JSON.stringify({ defaultPolicy: {}, typePolicies: {}, streamer }));
    }));
    renderRules();

    await userEvent.type(await screen.findByRole('spinbutton', { name: 'Longer than' }), '5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
    expect(screen.getByRole('spinbutton', { name: 'Longer than' })).toHaveProperty('value', '5');
  });

  it('names what the edit started from, whatever is loaded or saved meanwhile', async () => {
    let streamer: unknown = { policy: { keepLatest: 3 }, typePolicies: {} };
    let refuse = true;
    const loaded: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return Response.json({ defaultPolicy: {}, typePolicies: {}, streamer });
      const body = JSON.parse(String(init.body));
      loaded.push(body.loaded);
      if (refuse) return Response.json({ error: 'Changed' }, { status: 409 });
      streamer = { policy: body.policy, typePolicies: body.typePolicies };
      return Response.json({ ok: true });
    }));
    const client = renderRules();
    const longer = () => screen.getByRole('spinbutton', { name: 'Longer than' });
    const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await userEvent.type(await screen.findByRole('spinbutton', { name: 'Longer than' }), '5');
    streamer = { policy: { keepLatest: 9 }, typePolicies: {} };
    await act(() => client.invalidateQueries());
    await save();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(loaded).toEqual([{ policy: { keepLatest: 3 }, typePolicies: {} }]);
    expect(longer()).toHaveProperty('value', '5');

    const [, options] = vi.mocked(toast.error).mock.calls.at(-1) as unknown as [string, { action: { onClick: () => void } }];
    act(() => options.action.onClick());
    await waitFor(() => expect(longer()).toHaveProperty('value', ''));
    refuse = false;
    await userEvent.type(longer(), '6');
    await save();
    await waitFor(() => expect(loaded).toHaveLength(2));
    expect(loaded[1]).toEqual({ policy: { keepLatest: 9 }, typePolicies: {} });
  });
});
