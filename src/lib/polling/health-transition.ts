// When a health poll (Sonarr, Radarr, Lidarr, Prowlarr) sends "Health Warning" or
// "Health Restored", and which hash it stores.
import crypto from 'crypto';
import { redactHealthMessage } from '@/lib/arr-health';
import { arrHealthHref } from '@/lib/arr-health-link';
import { instanceTitle, notifyAndLog } from './shared';

/** The stored hash of an empty health list: every poller hashes JSON.stringify of a list. */
export const EMPTY_HEALTH_HASH = crypto.createHash('md5').update('[]').digest('hex');

// Marks a stored hash whose list was only recorded at the first poll: nobody was
// warned about it, so nobody is told when it clears.
const UNWARNED = 'unwarned:';

/** A stored hash without that mark, to compare with a poll's own. */
export function unmarkedHealthHash(stored: string | null): string | null {
  return stored?.startsWith(UNWARNED) ? stored.slice(UNWARNED.length) : stored;
}

// How long health must stay clear before "Health Restored". Until then the
// stored hash keeps the list with issues, so a check that clears and comes
// back inside it (a download client or indexer blip) sends nothing at all,
// neither the restored push nor a second warning. In memory on purpose, like
// the reachability delay: after a restart the wait starts again, which only
// delays the push.
export const HEALTH_CLEAR_HOLD_MS = 2 * 60 * 1000;
const clearSince = new Map<string, number>();

/** For tests: forget the pending all-clears. */
export function resetHealthTracking(): void {
  clearSince.clear();
}

const WARNING_TEXT_MAX = 200;

/**
 * The text of a "Health Warning": every problem is in it. When they do not all
 * fit, the long ones are cut and the short ones leave them their spare room, so
 * a long standing warning cannot hide the one that is new.
 */
export function healthWarningText(messages: string[]): string {
  const texts = [...messages];
  let room = WARNING_TEXT_MAX - 2 * (texts.length - 1);
  const shortestFirst = texts.map((_, index) => index).sort((a, b) => texts[a].length - texts[b].length);
  shortestFirst.forEach((index, done) => {
    const share = Math.max(1, Math.floor(room / (texts.length - done)));
    if (texts[index].length > share) texts[index] = `${texts[index].slice(0, share - 1).trimEnd()}…`;
    room -= texts[index].length;
  });
  return texts.join('; ').slice(0, WARNING_TEXT_MAX);
}

export interface HealthDecision {
  notify: 'warning' | 'restored' | null;
  /** The hash to store for this cycle. */
  save: string;
  /** For a restore: when the all-clear began, the same on every retry of it. */
  clearSince?: number;
}

/**
 * The first poll of an instance only records a baseline. A changed, non-empty
 * list is a warning, as before. An empty list after one with issues is a
 * restore once it has lasted HEALTH_CLEAR_HOLD_MS, or only recorded when those
 * issues were the baseline; a caller that could not record the restore keeps
 * the old hash and the next cycle tries again.
 */
export function healthTransition(
  id: string,
  lastHash: string | null,
  hash: string,
  issueCount: number,
  now = Date.now(),
): HealthDecision {
  if (issueCount > 0) {
    clearSince.delete(id);
    if (!lastHash) return { notify: null, save: UNWARNED + hash };
    if (hash === unmarkedHealthHash(lastHash)) return { notify: null, save: lastHash };
    return { notify: 'warning', save: hash };
  }
  if (!lastHash || lastHash === EMPTY_HEALTH_HASH) {
    clearSince.delete(id);
    return { notify: null, save: hash };
  }
  const since = clearSince.get(id) ?? now;
  if (now - since < HEALTH_CLEAR_HOLD_MS) {
    clearSince.set(id, since);
    return { notify: null, save: lastHash };
  }
  // Left set until the empty hash is stored (the next cycle clears it), so a
  // restore that could not be recorded is retried without a new wait.
  clearSince.set(id, since);
  if (lastHash.startsWith(UNWARNED)) return { notify: null, save: hash };
  return { notify: 'restored', save: hash, clearSince: since };
}

/**
 * Sonarr's, Radarr's and Lidarr's health pushes for one instance; returns the
 * hash to store. Each opens that instance's health sheet on Settings → Service
 * status.
 */
export async function notifyArrHealth(args: {
  service: 'sonarr' | 'radarr' | 'lidarr';
  instanceId: string;
  instanceLabel: string;
  instanceCount: number;
  state: { lastHealthHash: string | null };
  health: Array<{ message?: unknown }>;
  healthHash: string;
}): Promise<string> {
  const { service, instanceId, instanceLabel, instanceCount, state, health, healthHash } = args;
  const decision = healthTransition(instanceId, state.lastHealthHash, healthHash, health.length);
  if (!decision.notify) return decision.save;

  const name = service === 'sonarr' ? 'Sonarr' : service === 'radarr' ? 'Radarr' : 'Lidarr';
  const url = arrHealthHref(service, instanceId);
  const metadata = { source: service, instanceId, redirect: url };
  if (decision.notify === 'warning') {
    const sent = await notifyAndLog({
      eventType: 'healthWarning',
      title: instanceTitle(`${name} Health Warning`, instanceLabel, instanceCount),
      body: healthWarningText(health.map((h) => redactHealthMessage(h.message))),
      url,
      metadata,
    }, { service, instanceId, reason: 'health-changed', healthCount: health.length });
    // Not recorded (null): keep the old hash so the next cycle tries again,
    // and a later all-clear never follows a warning nobody received.
    return sent === null ? state.lastHealthHash ?? decision.save : decision.save;
  }
  const sent = await notifyAndLog({
    eventType: 'healthRestored',
    title: instanceTitle(`${name} Health Restored`, instanceLabel, instanceCount),
    body: 'All health checks pass again',
    url,
    metadata,
    // Keyed on when the all-clear began, which stays until the empty hash is
    // stored: a cycle whose save failed repeats it and the history row stops
    // a second push. (updatedAt would not do: the reachability poll moves it.)
    dedupeKey: `${service}-health-restored:${instanceId}:${decision.clearSince}`,
  }, { service, instanceId, reason: 'health-restored' });
  // Not recorded (null): keep the old hash so the next cycle tries again.
  return sent === null ? state.lastHealthHash ?? decision.save : decision.save;
}
