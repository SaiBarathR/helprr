// Twitch section of a settings import: settings, rules and subscriptions. Jobs,
// videos and files are not settings, and the first sweep rebuilds the videos silently.

import type { Prisma } from '@prisma/client';
import type { ExportedTwitch } from '@/lib/settings-export';
import { layerMap, sanitizeLayer } from '@/lib/archive/policy';
import { parseTwitchLogin } from '@/lib/twitch/streamers';
import { TWITCH } from '@/lib/twitch/platform';
import { decryptTwitchToken } from '@/lib/twitch/token-cipher';

const REENCODE_PRESETS = new Set(['veryfast', 'faster', 'fast', 'medium', 'slow']);
const json = (value: unknown) => value as Prisma.InputJsonValue;
const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
};
const time = (value: unknown, fallback: string) =>
  (typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback);

export async function applyTwitchInTxn(
  tx: Prisma.TransactionClient,
  data: ExportedTwitch,
  importerId: string,
  skipped: string[],
): Promise<number> {
  // Empty when the source had no Twitch set up: that must not reset this install's.
  const s = data.settings;
  if (s && typeof s === 'object' && !Array.isArray(s) && Object.keys(s).length > 0) {
    const settings = {
      autoDownloadEnabled: s.autoDownloadEnabled === true,
      defaultPolicy: json(sanitizeLayer(s.defaultPolicy)),
      typePolicies: json(layerMap(s.typePolicies)),
      jellyfinLibraryPath: typeof s.jellyfinLibraryPath === 'string' ? s.jellyfinLibraryPath : null,
      maxConcurrentDownloads: clamp(s.maxConcurrentDownloads, 1, 6, 2),
      minFreeGb: clamp(s.minFreeGb, 1, 10_000, 50),
      reencodeEnabled: s.reencodeEnabled !== false,
      reencodeGlobalQuality: clamp(s.reencodeGlobalQuality, 1, 51, 20),
      reencodeWindowStart: time(s.reencodeWindowStart, '01:00'),
      reencodeWindowEnd: time(s.reencodeWindowEnd, '08:00'),
      keepOriginalDays: clamp(s.keepOriginalDays, 0, 365, 3),
      pollLiveSecs: clamp(s.pollLiveSecs, 30, 3600, 60),
      pollVideosSecs: clamp(s.pollVideosSecs, 60, 86_400, 300),
      reencodePreset: REENCODE_PRESETS.has(String(s.reencodePreset)) ? String(s.reencodePreset) : 'faster',
      pinnedTools: json(Object.fromEntries(Object.entries((s.pinnedTools ?? {}) as Record<string, unknown>)
        .filter(([tool, version]) => ['ytdlp', 'td'].includes(tool) && typeof version === 'string' && /^[A-Za-z0-9.-]{1,32}$/.test(version)))),
    };
    const current = await tx.archiveSettings.findUnique({ where: { id: 'singleton' }, select: { jellyfinLibraryPath: true } });
    // The library id belongs to the old path; linking the library again finds the new one.
    const libraryItem = current?.jellyfinLibraryPath === settings.jellyfinLibraryPath ? {} : { jellyfinLibraryItemId: null };
    await tx.archiveSettings.upsert({
      where: { id: 'singleton' },
      update: { ...settings, ...libraryItem },
      create: { id: 'singleton', ...settings },
    });
  }

  // Only the encrypted form, and only one this install can read: another Helprr's
  // (a different JWT_SECRET) would replace a token that works here.
  if (decryptTwitchToken(data.browserAuthToken)) {
    const token = { browserAuthToken: data.browserAuthToken, browserAuthTokenValid: null, browserAuthTokenCheckedAt: null };
    await tx.archiveSettings.upsert({ where: { id: 'singleton' }, update: token, create: { id: 'singleton', ...token } });
  } else if (data.browserAuthToken) {
    skipped.push('Twitch: browser token that this Helprr cannot read, add it again in Settings → Twitch');
  }

  let imported = 0;
  for (const entry of Array.isArray(data.subscriptions) ? data.subscriptions : []) {
    // The login names a folder on disk, so it is held to Twitch's own format.
    const login = typeof entry?.login === 'string' ? parseTwitchLogin(entry.login) : null;
    if (!login || typeof entry.twitchUserId !== 'string' || !/^\d{1,20}$/.test(entry.twitchUserId)) {
      skipped.push('Twitch: subscription with an invalid channel');
      continue;
    }
    const key = { platform_externalId: { platform: TWITCH, externalId: entry.twitchUserId } };
    const existing = await tx.creator.findUnique({ where: key, select: { id: true, _count: { select: { subscriptions: true } } } });
    const unwatched = existing?._count.subscriptions === 0;
    // Unwatched for a while: what was published meanwhile is history, not news (subscribeToCreator).
    if (existing && unwatched) {
      await tx.creatorVideo.updateMany({
        where: { creatorId: existing.id, notifiedAt: null, availability: 'PUBLISHED' },
        data: { notifiedAt: new Date() },
      });
    }
    const streamer = await tx.creator.upsert({
      where: key,
      update: unwatched ? { baselinedAt: null, nextVideosCheckAt: null } : {},
      create: {
        platform: TWITCH,
        externalId: entry.twitchUserId,
        login,
        folderName: login,
        displayName: typeof entry.displayName === 'string' ? entry.displayName.slice(0, 100) : login,
      },
    });
    await tx.creatorSubscription.upsert({
      where: { userId_creatorId: { userId: importerId, creatorId: streamer.id } },
      update: { notifyNewVods: entry.notifyNewVods !== false },
      create: { userId: importerId, creatorId: streamer.id, notifyNewVods: entry.notifyNewVods !== false },
    });
    if (entry.policy || entry.typePolicies) {
      const policy = { policy: json(sanitizeLayer(entry.policy)), typePolicies: json(layerMap(entry.typePolicies)) };
      await tx.creatorPolicy.upsert({ where: { creatorId: streamer.id }, update: policy, create: { creatorId: streamer.id, ...policy } });
    }
    imported += 1;
  }
  return imported;
}
