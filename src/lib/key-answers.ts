import type { ServiceType } from '@prisma/client';
import { sha256Hex, stableStringify } from '@/lib/cache/keys';
import { QBittorrentLoginError } from '@/lib/qbittorrent-client';
import { normalizeServiceUrl } from '@/lib/service-url';

// What an app last said about the key of a connection, from the tests and checks Helprr
// makes anyway: a refused key can be saved, and its page must not say "Connected" then.
// In memory: after a restart the reachability check soon asks again.

export type KeyAnswer = 'accepted' | 'refused';

/** A connection as it is asked. Its answer holds only for exactly these values. */
export interface AskedConnection {
  type: ServiceType;
  url: string;
  apiKey: string;
  username?: string | null;
  headers?: Record<string, string>;
}

const MAX_ANSWERS = 200;
// On globalThis: the poller and the routes are separate bundles in dev and must share it.
const shared = globalThis as typeof globalThis & { __helprrKeyAnswers?: Map<string, { answer: KeyAnswer; at: number }> };
const answers = (shared.__helprrKeyAnswers ??= new Map());

/** A hash, so no key is kept here. */
function asked({ type, url, apiKey, username, headers }: AskedConnection): string {
  const values = [type, normalizeServiceUrl(url), apiKey, type === 'QBITTORRENT' ? username || 'admin' : null, headers ?? {}];
  return sha256Hex(stableStringify(values));
}

/** The app turned the key (qBittorrent: the sign-in) down. Seerr says 403 for that. */
export function isKeyRefusal(type: ServiceType | null, error: unknown): boolean {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  return status === 401
    || (type === 'SEERR' && status === 403)
    || (type === 'QBITTORRENT' && error instanceof QBittorrentLoginError);
}

/** `at` is when the app said it: one from before the answer kept here changes nothing. */
export function rememberKeyAnswer(connection: AskedConnection, answer: KeyAnswer, at = Date.now()): void {
  const key = asked(connection);
  if (at < (answers.get(key)?.at ?? 0)) return;
  answers.delete(key);
  answers.set(key, { answer, at });
  if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value!);
}

export function lastKeyAnswer(connection: AskedConnection): KeyAnswer | undefined {
  return answers.get(asked(connection))?.answer;
}
