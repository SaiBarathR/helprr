import type { ArchivePlatform } from '@prisma/client';
import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { requestFileDelete } from './files';

const MAX_DELETE_FILES = 100;

/** POST { fileIds }: queues each delete by itself, and says what happened to every one. */
export async function deleteFilesResponse(
  request: NextRequest,
  actor: { id: string; username: string },
  platform: ArchivePlatform,
): Promise<NextResponse> {
  const body = await request.json().catch(() => null) as { fileIds?: unknown } | null;
  const fileIds = body?.fileIds;
  if (!Array.isArray(fileIds) || fileIds.length === 0 || fileIds.length > MAX_DELETE_FILES || !fileIds.every((id) => typeof id === 'string')) {
    return NextResponse.json({ error: `Delete 1 to ${MAX_DELETE_FILES} files at a time` }, { status: 400 });
  }

  const queued: string[] = [];
  const busy: string[] = [];
  const failed: string[] = [];
  for (const id of new Set(fileIds as string[])) {
    try {
      const result = await requestFileDelete(id, actor, platform);
      (result === 'queued' ? queued : result === 'busy' ? busy : failed).push(id);
    } catch (error) {
      logger.warn('Could not queue a file for deletion', { fileId: id, error: String(error) }, { scope: platform.toLowerCase() });
      failed.push(id);
    }
  }
  return NextResponse.json({ queued, busy, failed }, { status: 202 });
}
