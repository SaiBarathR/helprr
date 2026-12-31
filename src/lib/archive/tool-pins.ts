import type { Prisma } from '@prisma/client';

// One JSON column holds the pins of both platforms, and each platform's screen may only touch
// its own. So every write is one UPDATE that keeps the other side's keys.
const TOOL_VERSION = /^[A-Za-z0-9.-]{1,32}$/;
const TWITCH_PINS = ['ytdlp', 'td'];

type RawClient = Pick<Prisma.TransactionClient, '$executeRaw'>;

export const isToolVersion = (value: unknown): value is string => typeof value === 'string' && TOOL_VERSION.test(value);
export const isTwitchPin = ([tool, version]: [string, unknown]): boolean => TWITCH_PINS.includes(tool) && isToolVersion(version);

export function twitchPins(stored: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries((stored ?? {}) as Record<string, string>).filter(isTwitchPin));
}

export function youtubePin(stored: unknown): string | null {
  const version = (stored as { ytdlpYoutube?: unknown } | null)?.ytdlpYoutube;
  return isToolVersion(version) ? version : null;
}

/** The settings row must exist. */
export async function saveTwitchPins(db: RawClient, pins: Record<string, unknown>): Promise<void> {
  await db.$executeRaw`
    UPDATE "TwitchSettings"
    SET "pinnedTools" = jsonb_strip_nulls(jsonb_build_object('ytdlpYoutube', "pinnedTools"->'ytdlpYoutube')) || ${JSON.stringify(pins)}::jsonb
    WHERE "id" = 'singleton'`;
}

/** The settings row must exist. Null clears the pin. */
export async function saveYoutubePin(db: RawClient, version: string | null): Promise<void> {
  await db.$executeRaw`
    UPDATE "TwitchSettings"
    SET "pinnedTools" = ("pinnedTools" - 'ytdlpYoutube') || ${JSON.stringify(version ? { ytdlpYoutube: version } : {})}::jsonb
    WHERE "id" = 'singleton'`;
}
