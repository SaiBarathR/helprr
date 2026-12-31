import { NextRequest, NextResponse } from 'next/server';
import { isIP } from 'net';
import { createHash } from 'crypto';
import { getRedisClient } from '@/lib/redis';

// Layered brute-force defense for the login endpoints (local password and
// "Sign in with Jellyfin"), per OWASP / AWS-Cognito guidance:
//   1. IP bucket (below) — 5/min per trusted client IP. Requires a sanitized
//      reverse proxy (TRUST_FORWARDED_PROTO); skipped otherwise to avoid trusting
//      a forgeable x-forwarded-for.
//   2. Per-username exponential backoff (further down) — always on, so a default
//      deployment without a trusted proxy IP still throttles guessing of a known
//      username. Auto-recovers (capped delay) so it can't be weaponized into a
//      permanent account lockout, and ignores a replayed identical wrong password
//      so a legitimate user isn't locked out by credential-stuffing noise.
//   3. Global failed-attempt backstop (bottom) — always on and independent of
//      client IP, so a default deployment still caps an attacker who spreads
//      guesses across many distinct usernames (layer 2 is keyed per-username and
//      never aggregates). Counts failures only, so normal logins can't trip it;
//      when tripped it blocks all logins for the remainder of the window — a
//      visible, self-healing brownout instead of an unlimited-rate brute force.
//      Checks still in progress count toward the cap too (enforceLoginWritable),
//      so sending guesses in parallel does not get around it.
// Both routes funnel through the same Redis keys so an attacker can't sidestep a
// cap by alternating endpoints.

const LOGIN_WINDOW_MS = 60_000;
const LOGIN_WINDOW_SECONDS = Math.max(1, Math.ceil(LOGIN_WINDOW_MS / 1000));
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_ATTEMPTS_KEY_PREFIX = 'login:attempts:';

// Invalid content types, malformed JSON, and invalid credential shapes do not
// have a safe username key. Track them in a separate high-ceiling fixed window
// so a default deployment without trusted proxy headers cannot submit an
// unlimited stream of application-level junk. The deliberate tradeoff is a
// short global login brownout if one caller exhausts this bucket.
const MALFORMED_LOGIN_WINDOW_MS = 60_000;
const MALFORMED_LOGIN_MAX = 120;
const MALFORMED_LOGIN_KEY = 'login:malformed:global';

// Per-username backoff tuning (mirrors AWS Cognito: 5 failures → 1s, doubling,
// capped at 15 min).
const USER_LOCK_THRESHOLD = 5;
const USER_BACKOFF_BASE_MS = 1_000;
const USER_BACKOFF_MAX_MS = 15 * 60 * 1_000;
const USER_KEY_TTL_MS = USER_BACKOFF_MAX_MS;
const USER_ATTEMPTS_KEY_PREFIX = 'login:user:';

function formatWindowDuration(ms: number): string {
  const totalSeconds = Math.max(1, Math.ceil(ms / 1000));
  if (totalSeconds % 60 === 0) {
    const minutes = totalSeconds / 60;
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  return `${totalSeconds} second${totalSeconds === 1 ? '' : 's'}`;
}

const LOGIN_WINDOW_TEXT = formatWindowDuration(LOGIN_WINDOW_MS);

/** How many proxies in front of Helprr append to X-Forwarded-For: 1 to 10, default 1. */
function trustedProxyHops(): number {
  const hops = Number(process.env.TRUSTED_PROXY_HOPS || 1);
  return Number.isInteger(hops) && hops >= 1 && hops <= 10 ? hops : 1;
}

export function getClientIp(request: NextRequest): string | undefined {
  // Without a sanitized reverse proxy, x-forwarded-* is attacker-controlled
  // — feeding it into rate limiting lets one client trivially bypass the
  // 5/min cap by rotating the header, and persisting it into Session.ip
  // would store a forged value. TRUST_FORWARDED_PROTO is the same gate the
  // login response already uses for the Secure cookie flag.
  if (process.env.TRUST_FORWARDED_PROTO !== 'true') return undefined;

  // Each proxy appends the address it received the request from, after whatever the
  // visitor sent: with N trusted proxies in front of Helprr (TRUSTED_PROXY_HOPS,
  // default 1), the visitor is the Nth entry from the end. Entries before it are the
  // visitor's to choose. An entry that is not an address counts as no address.
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const entries = forwardedFor.split(',').map((entry) => entry.trim());
    const visitor = entries[Math.max(0, entries.length - trustedProxyHops())];
    if (visitor && isIP(visitor) !== 0) return visitor;
  }
  // X-Real-IP is not read: a proxy that does not set X-Forwarded-For may pass a
  // visitor's X-Real-IP on as it came.
  return undefined;
}

function attemptsKey(ip: string): string {
  return `${LOGIN_ATTEMPTS_KEY_PREFIX}${ip}`;
}

async function incrementAttempts(ip: string): Promise<number> {
  const redis = await getRedisClient();
  const key = attemptsKey(ip);
  const result = await redis.eval(
    `local attempts = redis.call('INCR', KEYS[1])
if attempts == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return attempts`,
    {
      keys: [key],
      arguments: [String(LOGIN_WINDOW_MS)],
    }
  );

  const attempts = Number(result);
  if (!Number.isFinite(attempts)) {
    throw new Error('Unexpected Redis result for login attempts');
  }

  return attempts;
}

export async function clearLoginAttempts(ip: string): Promise<void> {
  const redis = await getRedisClient();
  await redis.del(attemptsKey(ip));
}

/**
 * Increment the attempt counter for `ip` and return a 429/503 response if the
 * cap is exceeded or Redis is unreachable, or null when the request may proceed.
 *
 * No trusted IP means no safe per-client key — skip the bucket entirely rather
 * than collapse every caller into a shared bucket (which would let one attacker
 * exhaust the global cap and lock everyone out).
 */
export async function enforceLoginRateLimit(ip: string | undefined): Promise<NextResponse | null> {
  if (ip === undefined) return null;

  let attempts: number;
  try {
    attempts = await incrementAttempts(ip);
  } catch {
    return NextResponse.json({ error: 'Login service unavailable' }, { status: 503 });
  }

  if (attempts > LOGIN_MAX_ATTEMPTS) {
    return NextResponse.json(
      { error: `Too many login attempts. Try again in ${LOGIN_WINDOW_TEXT}.` },
      {
        status: 429,
        headers: { 'Retry-After': String(LOGIN_WINDOW_SECONDS) },
      }
    );
  }

  return null;
}

export async function enforceMalformedLoginBackstop(): Promise<NextResponse | null> {
  try {
    const redis = await getRedisClient();
    const [countRaw, pttl] = await Promise.all([
      redis.get(MALFORMED_LOGIN_KEY),
      redis.pTTL(MALFORMED_LOGIN_KEY),
    ]);
    const count = countRaw ? Number(countRaw) : 0;
    if (Number.isFinite(count) && count >= MALFORMED_LOGIN_MAX) {
      const retryMs = typeof pttl === 'number' && pttl > 0
        ? pttl
        : MALFORMED_LOGIN_WINDOW_MS;
      return lockedResponse(retryMs);
    }
    return null;
  } catch {
    return NextResponse.json({ error: 'Login service unavailable' }, { status: 503 });
  }
}

export async function recordMalformedLoginRequest(): Promise<NextResponse | null> {
  try {
    const redis = await getRedisClient();
    const result = await redis.eval(
      `local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
return {tostring(count), tostring(ttl)}`,
      {
        keys: [MALFORMED_LOGIN_KEY],
        arguments: [String(MALFORMED_LOGIN_WINDOW_MS)],
      },
    );
    const values = Array.isArray(result) ? result : [];
    const count = Number(values[0]);
    const ttl = Number(values[1]);
    if (!Number.isFinite(count)) {
      return NextResponse.json({ error: 'Login service unavailable' }, { status: 503 });
    }
    if (count > MALFORMED_LOGIN_MAX) {
      return lockedResponse(
        Number.isFinite(ttl) && ttl > 0 ? ttl : MALFORMED_LOGIN_WINDOW_MS,
      );
    }
    return null;
  } catch {
    return NextResponse.json({ error: 'Login service unavailable' }, { status: 503 });
  }
}

// ─── Checks in progress ───────────────────────────────────────────────────────

// Longer than a Jellyfin check may take (15 s), so one still running is counted.
const LOGIN_CHECKS_WINDOW_MS = 20_000;
const LOGIN_CHECKS_KEY = 'login:checks:global';

/**
 * Count this password or secret check before it runs, or refuse it. Call last,
 * after the read checks: a failure is only recorded once the check is done, so
 * requests sent together would all pass those. Here, in one step, the checks
 * started in this 20-second window count next to the recorded failures, so
 * together they stay near the global cap (layer 3): at most twice it, for a burst
 * across the end of a window. Normal use never comes close.
 *
 * It is the write check too: 503 when Redis refuses writes while it still
 * answers reads (at its memory cap with noeviction). A failure that cannot be
 * counted must not be checked at all, or a 503 for a wrong guess and a 200 for
 * the right one would let guessing go on without a limit. The failure recorders
 * still answer 503 when Redis fills up between the two.
 */
export async function enforceLoginWritable(): Promise<NextResponse | null> {
  try {
    const redis = await getRedisClient();
    const result = await redis.eval(
      `local started = redis.call('INCR', KEYS[1])
if started == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local failures = tonumber(redis.call('GET', KEYS[2]) or '0')
if failures + started <= tonumber(ARGV[2]) then
  return 'ok'
end
if failures >= tonumber(ARGV[2]) then
  return tostring(redis.call('PTTL', KEYS[2]))
end
return tostring(redis.call('PTTL', KEYS[1]))`,
      {
        keys: [LOGIN_CHECKS_KEY, GLOBAL_FAILURES_KEY],
        arguments: [String(LOGIN_CHECKS_WINDOW_MS), String(GLOBAL_FAILURE_MAX)],
      },
    );
    // Anything but a clear "go ahead" refuses the check.
    if (result === 'ok') return null;
    const retryMs = Number(result);
    if (!Number.isFinite(retryMs)) throw new Error('Unexpected Redis result for login checks');
    return lockedResponse(retryMs);
  } catch {
    return NextResponse.json({ error: 'Login service unavailable' }, { status: 503 });
  }
}

// ─── Per-username exponential backoff (layer 2) ──────────────────────────────

function userKey(username: string): string {
  return `${USER_ATTEMPTS_KEY_PREFIX}${username.trim().toLowerCase()}`;
}

// sha256 only to dedupe a replayed identical wrong password — not a security
// hash, and the plaintext is never persisted.
function passwordFingerprint(password: string): string {
  return createHash('sha256').update(password).digest('hex');
}

function lockedResponse(retryMs: number): NextResponse {
  const seconds = Math.max(1, Math.ceil(retryMs / 1000));
  return NextResponse.json(
    { error: `Too many login attempts. Try again in ${formatWindowDuration(retryMs)}.` },
    { status: 429, headers: { 'Retry-After': String(seconds) } }
  );
}

/**
 * Reject with 429 if `username` is currently in backoff. Call BEFORE verifying the
 * password so a locked account short-circuits the (expensive) hash comparison.
 * Returns a 503 if Redis is unreachable — the throttle fails closed rather than open.
 */
export async function enforceUsernameBackoff(username: string): Promise<NextResponse | null> {
  let lockedUntil = 0;
  try {
    const redis = await getRedisClient();
    const raw = await redis.eval(`return redis.call('HGET', KEYS[1], 'lockedUntil')`, {
      keys: [userKey(username)],
    });
    lockedUntil = raw ? Number(raw) : 0;
  } catch {
    return NextResponse.json({ error: 'Login service unavailable' }, { status: 503 });
  }

  if (Number.isFinite(lockedUntil) && lockedUntil > Date.now()) {
    return lockedResponse(lockedUntil - Date.now());
  }
  return null;
}

/**
 * Record a failed attempt for `username` and extend the backoff. A replayed
 * identical wrong password (same fingerprint as the previous failure) does NOT
 * advance the counter, so credential-stuffing the same leaked password can't lock
 * out a legitimate user. Returns false when Redis refused the write (logged): it
 * can refuse writes while still answering the read checks, at its memory cap,
 * so the caller answers 503 rather than let an uncounted guess pass as an
 * ordinary wrong attempt.
 */
export async function recordUsernameFailure(username: string, password: string): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    await redis.eval(
      `local lastHash = redis.call('HGET', KEYS[1], 'lastPwHash')
local count = tonumber(redis.call('HGET', KEYS[1], 'count') or '0')
if lastHash ~= ARGV[1] then
  count = count + 1
  redis.call('HSET', KEYS[1], 'count', count, 'lastPwHash', ARGV[1])
end
local now = tonumber(ARGV[2])
local threshold = tonumber(ARGV[3])
local lockedUntil = 0
if count >= threshold then
  local backoff = tonumber(ARGV[4]) * (2 ^ (count - threshold))
  local maxMs = tonumber(ARGV[5])
  if backoff > maxMs then backoff = maxMs end
  lockedUntil = now + backoff
  redis.call('HSET', KEYS[1], 'lockedUntil', lockedUntil)
end
redis.call('PEXPIRE', KEYS[1], ARGV[6])
return tostring(lockedUntil)`,
      {
        keys: [userKey(username)],
        arguments: [
          passwordFingerprint(password),
          String(Date.now()),
          String(USER_LOCK_THRESHOLD),
          String(USER_BACKOFF_BASE_MS),
          String(USER_BACKOFF_MAX_MS),
          String(USER_KEY_TTL_MS),
        ],
      }
    );
    return true;
  } catch (error) {
    console.error('[Auth] Failed to record username login failure:', error);
    return false;
  }
}

/** Clear a username's backoff state on successful login. */
export async function clearUsernameBackoff(username: string): Promise<void> {
  try {
    const redis = await getRedisClient();
    await redis.del(userKey(username));
  } catch (error) {
    console.error('[Auth] Failed to clear username backoff:', error);
  }
}

// ─── Global failed-attempt backstop (layer 3) ─────────────────────────────────

const GLOBAL_FAILURE_WINDOW_MS = 15 * 60_000;
const GLOBAL_FAILURE_MAX = 30;
const GLOBAL_FAILURES_KEY = 'login:failures:global';

/**
 * Reject with 429 while the aggregate failed-login count is over the cap.
 * Read-only (only failures advance the counter, in recordGlobalLoginFailure),
 * so a locked-out attacker can't extend the window by retrying. Fails closed
 * with a 503 if Redis is unreachable, like the other layers.
 */
export async function enforceGlobalLoginBackstop(): Promise<NextResponse | null> {
  let count = 0;
  let retryMs = GLOBAL_FAILURE_WINDOW_MS;
  try {
    const redis = await getRedisClient();
    const [countRaw, pttl] = await Promise.all([
      redis.get(GLOBAL_FAILURES_KEY),
      redis.pTTL(GLOBAL_FAILURES_KEY),
    ]);
    count = countRaw ? Number(countRaw) : 0;
    if (typeof pttl === 'number' && pttl > 0) retryMs = pttl;
  } catch {
    return NextResponse.json({ error: 'Login service unavailable' }, { status: 503 });
  }

  if (Number.isFinite(count) && count >= GLOBAL_FAILURE_MAX) {
    return lockedResponse(retryMs);
  }
  return null;
}

/** Record a failed attempt in the global fixed window. False when Redis refused the write (as above). */
export async function recordGlobalLoginFailure(): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    await redis.eval(
      `local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return count`,
      {
        keys: [GLOBAL_FAILURES_KEY],
        arguments: [String(GLOBAL_FAILURE_WINDOW_MS)],
      }
    );
    return true;
  } catch (error) {
    console.error('[Auth] Failed to record global login failure:', error);
    return false;
  }
}
