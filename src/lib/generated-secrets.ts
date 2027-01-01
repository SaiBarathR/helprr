import { prisma } from '@/lib/db';
import { decryptTwitchToken } from '@/lib/twitch/token-cipher';
import { getVapidPublicKey } from '@/lib/vapid';

/**
 * Where the session secret and the push keys came from: .env, or helprr-init's
 * helprr-secrets volume (docker/init-secrets.sh, loaded by docker-entrypoint.sh).
 * Never the values.
 */
export interface SecretsStatus {
  sessionSecret: 'env' | 'generated';
  pushKeys: 'env' | 'generated' | 'missing';
  /** The session secret is not the one the data was made with: it was lost, replaced or changed. */
  lostSecret: boolean;
}

const LOST_SECRET_WARNING_DAYS = 14;
// On globalThis: instrumentation and the route handlers load this module separately,
// so a module variable set at startup would not be seen by /api/admin/secrets.
const state = globalThis as typeof globalThis & { __helprrLostSecret?: boolean };

function reportLostSecret(): void {
  state.__helprrLostSecret = true;
  console.warn(
    '[Helprr] The session secret is not the one this data was made with. The old one was lost or changed (the helprr-secrets volume was removed or replaced, or JWT_SECRET in .env is different or missing): stored service tokens cannot be read and everyone must sign in again. To undo this, put the old JWT_SECRET back in .env. If Helprr made the old one, leave JWT_SECRET out of .env and restore the volume from a backup (scripts/backup.sh saves it beside each dump).',
  );
}

/**
 * At startup: when the generated session secret is younger than some user, the one
 * before it was lost (the helprr-secrets volume was removed or replaced). Stored
 * service tokens can no longer be read and every session ended. Said for two weeks
 * after the new secret was made; a fresh install never says it, since its users
 * come after the secret.
 */
export async function checkGeneratedSecretsAtStartup(now = Date.now()): Promise<void> {
  state.__helprrLostSecret = false;
  const createdAt = Number(process.env.HELPRR_JWT_SECRET_CREATED_AT) * 1000;
  if (process.env.HELPRR_JWT_SECRET_SOURCE !== 'generated' || !Number.isFinite(createdAt) || createdAt <= 0) return;
  if (now - createdAt > LOST_SECRET_WARNING_DAYS * 24 * 3600 * 1000) return;
  const older = await prisma.user.count({ where: { createdAt: { lt: new Date(createdAt) } } });
  if (older === 0) return;
  reportLostSecret();
}

const isEncrypted = (value: string | null): value is string => value?.startsWith('enc:v1:') === true;
const isReadable = (value: string) => decryptTwitchToken(value) !== null;

/**
 * At startup, once the database answers: the same warning when the values stored
 * encrypted cannot be read, as after a restore with another JWT_SECRET. A readable one
 * proves the secret right, so a damaged value among others says nothing. But a Jellyfin
 * sign-in or an AniList reconnect stores a new token under any secret, so those do not
 * outvote several other values that all fail. An unreadable AniList token proves
 * nothing: a settings import brings it from another Helprr as it is. Twitch's app token
 * is left out, as Helprr renews it by itself.
 */
export async function checkStoredSecretsAtStartup(): Promise<void> {
  if (state.__helprrLostSecret) return;
  const [users, connections, channels, twitchLinks, twitch, youtube] = await Promise.all([
    prisma.user.findMany({
      where: { OR: [{ jellyfinToken: { not: null } }, { totpSecret: { not: null } }] },
      select: { jellyfinToken: true, totpSecret: true },
    }),
    prisma.serviceConnection.findMany({
      where: { type: { in: ['YOUTUBE', 'ANILIST'] } },
      select: { type: true, apiKey: true, accessToken: true },
    }),
    prisma.notificationChannel.findMany({ where: { secrets: { not: null } }, select: { secrets: true } }),
    prisma.twitchUserLink.findMany({ select: { accessToken: true } }),
    prisma.archiveSettings.findMany({ select: { browserAuthToken: true } }),
    prisma.youtubeSettings.findMany({ select: { cookies: true } }),
  ]);
  const lasting = [
    ...users.map((row) => row.totpSecret),
    ...connections.filter((row) => row.type === 'YOUTUBE').map((row) => row.apiKey),
    ...channels.map((row) => row.secrets),
    ...twitchLinks.map((row) => row.accessToken),
    ...twitch.map((row) => row.browserAuthToken),
    ...youtube.map((row) => row.cookies),
  ].filter(isEncrypted);
  const jellyfin = users.map((row) => row.jellyfinToken).filter(isEncrypted);
  const anilist = connections.filter((row) => row.type === 'ANILIST').map((row) => row.accessToken).filter(isEncrypted);

  if (lasting.length + jellyfin.length === 0 || lasting.some(isReadable)) return;
  if (lasting.length < 2 && [...jellyfin, ...anilist].some(isReadable)) return;
  reportLostSecret();
}

export function secretsStatus(): SecretsStatus {
  const vapidGenerated = process.env.HELPRR_VAPID_SOURCE === 'generated';
  return {
    sessionSecret: process.env.HELPRR_JWT_SECRET_SOURCE === 'generated' ? 'generated' : 'env',
    pushKeys: vapidGenerated ? 'generated' : getVapidPublicKey() && process.env.VAPID_PRIVATE_KEY ? 'env' : 'missing',
    lostSecret: state.__helprrLostSecret === true,
  };
}
