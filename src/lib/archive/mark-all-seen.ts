import type { ArchivePlatform } from '@prisma/client';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { loadFeedScope, unseenWhere } from './feed';

const VIDEOS_PER_WRITE = 1000;

/** Marks everything the user has not seen, loaded on their screen or not: of one creator, or of all they follow. */
export async function markAllSeen(platform: ArchivePlatform, userId: string, creatorId?: string): Promise<number> {
  const now = new Date();
  const where = unseenWhere(await loadFeedScope(platform, userId), now, creatorId);
  const ids = (await prisma.creatorVideo.findMany({ where, select: { id: true } })).map((video) => video.id);
  for (let start = 0; start < ids.length; start += VIDEOS_PER_WRITE) {
    const chunk = ids.slice(start, start + VIDEOS_PER_WRITE);
    await prisma.$transaction([
      prisma.creatorVideoState.updateMany({ where: { userId, videoId: { in: chunk }, seenAt: null }, data: { seenAt: now } }),
      prisma.creatorVideoState.createMany({ data: chunk.map((videoId) => ({ userId, videoId, seenAt: now })), skipDuplicates: true }),
    ]);
  }
  return ids.length;
}

/** POST { creatorId? }: only that creator's videos when it is given. */
export async function markAllSeenResponse(request: NextRequest, userId: string, platform: ArchivePlatform): Promise<NextResponse> {
  const body = await request.json().catch(() => null) as { creatorId?: unknown } | null;
  const creatorId = body?.creatorId;
  // Never widened to every creator because one was sent wrongly.
  if (creatorId !== undefined && (typeof creatorId !== 'string' || !creatorId)) {
    return NextResponse.json({ error: 'creatorId must be a creator' }, { status: 400 });
  }
  return NextResponse.json({ marked: await markAllSeen(platform, userId, creatorId) });
}
