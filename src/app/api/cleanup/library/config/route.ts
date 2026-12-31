import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { prisma } from '@/lib/db';
import {
  loadLibraryCleanupSettings,
  normalizeLibraryCleanupSettings,
  saveLibraryCleanupSettings,
} from '@/lib/library-cleanup/config';
import { isOutOfDate, staleSaveResponse } from '@/lib/stale-save';
import { readJsonObject } from '../_shared';

async function getHandler() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  return NextResponse.json(await loadLibraryCleanupSettings());
}

async function putHandler(req: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: 'invalid json' }, { status: 400 });
  const parsed = normalizeLibraryCleanupSettings(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const saved = await prisma.$transaction(async (tx) => {
    // Before the first save there is no row to lock.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('library-cleanup-settings'))`;
    await tx.$executeRaw`SELECT 1 FROM "LibraryCleanupConfig" FOR UPDATE`;
    if (isOutOfDate(body.loaded, await loadLibraryCleanupSettings(tx))) return false;
    await saveLibraryCleanupSettings(parsed.value, tx);
    return true;
  });
  if (!saved) return staleSaveResponse();
  return NextResponse.json(parsed.value);
}

export const GET = withApiLogging(getHandler, 'api/cleanup/library/config');
export const PUT = withApiLogging(putHandler, 'api/cleanup/library/config');
