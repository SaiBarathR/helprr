import { AsyncResource } from 'async_hooks';
import dns from 'dns';
import { promisify } from 'util';

type LookupCallback = (error: NodeJS.ErrnoException | null, ...answer: unknown[]) => void;
type Lookup = (hostname: string, options: dns.LookupOptions, callback: LookupCallback) => void;

/**
 * Requests that look up the same name at the same moment share one lookup.
 *
 * Node runs name lookups on half of its worker threads at most, and one that
 * the name server never answers holds its thread for 5 seconds or more. With
 * the internet down, a page of posters filled them all with one name, and the
 * lookups of Sonarr, Jellyfin or Redis waited behind it until those calls timed
 * out. Shared, each name holds one thread; the image also sets
 * UV_THREADPOOL_SIZE to 32, room for 16 different names at once.
 *
 * This covers every client (axios, fetch, Redis, web push): they all use
 * `dns.lookup` unless given another, and Next's image optimizer uses the
 * promise form. Nothing is cached: an answer goes only to
 * the requests that were waiting for it, so a container's new address is found
 * at once, and the outbound address checks still see every answer.
 */
export function shareConcurrentLookups(): void {
  const lookup = dns.lookup as unknown as Lookup;
  const waiting = new Map<string, LookupCallback[]>();

  const shared = ((hostname: string, options: dns.LookupOptions | number | LookupCallback, callback?: LookupCallback) => {
    const onAnswer = (typeof options === 'function' ? options : callback) as LookupCallback;
    const lookupOptions = typeof options === 'number' ? { family: options } : typeof options === 'function' ? {} : options ?? {};
    const { family, hints, all, order, verbatim } = lookupOptions;
    const key = JSON.stringify([hostname, family, hints, all, order, verbatim]);
    // Each caller's callback runs in its own request's context, as without sharing.
    const answer = AsyncResource.bind(onAnswer);

    const sharing = waiting.get(key);
    if (sharing) {
      sharing.push(answer);
      return;
    }
    const callbacks = [answer];
    // Throws on invalid options, so nothing waits for a lookup that never started.
    lookup(hostname, lookupOptions, (...result) => {
      waiting.delete(key);
      // Apart, so that one that throws does not keep the answer from the others.
      for (const each of callbacks) process.nextTick(each, ...result);
    });
    waiting.set(key, callbacks);
  }) as unknown as typeof dns.lookup;
  // util.promisify reads a marker on the function to answer with address and family.
  dns.lookup = Object.defineProperties(shared, Object.getOwnPropertyDescriptors(dns.lookup));
  dns.promises.lookup = promisify(dns.lookup) as typeof dns.promises.lookup;
}
