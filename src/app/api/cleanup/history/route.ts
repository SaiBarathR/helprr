import { NextRequest, NextResponse } from 'next/server';
import { CleanupAction, type Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireUserAnyCapability, requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { cleanupAnswerFor } from '@/lib/cleanup/shown-errors';
import { parsePageParams } from '@/lib/pagination';
import { recordRecordsDeleted } from '@/lib/security-audit';

const VALID_CLEANER = new Set(['queue', 'download', 'library']);
const VALID_STRIKE_TYPE = new Set(['stall', 'slow', 'failedImport', 'downloadingMetadata']);
const VALID_ACTION = new Set<string>(Object.values(CleanupAction));

function parseArrayParam(value: string | null): string[] {
  if (!value) return [];
  return value.split(',').map((s) => s.trim()).filter(Boolean);
}

// Accept either a full ISO timestamp (with offset) or a bare YYYY-MM-DD.
// Bare dates are interpreted as UTC midnight; if you want timezone-correct
// day boundaries the client should send the full ISO string from the user's
// local timezone.
function parseDateBoundary(raw: string | null, side: 'start' | 'end'): Date | undefined {
  if (!raw) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const base = new Date(`${raw}T00:00:00.000Z`);
    if (side === 'end') base.setUTCDate(base.getUTCDate() + 1);
    return base;
  }
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

type WhereResult =
  | { ok: true; where: Prisma.CleanupHistoryWhereInput }
  | { ok: false; error: string };

function buildWhere(searchParams: URLSearchParams): WhereResult {
  const cleaner = parseArrayParam(searchParams.get('cleaner'));
  const strikeType = parseArrayParam(searchParams.get('strikeType'));
  const ruleId = parseArrayParam(searchParams.get('ruleId'));
  const action = parseArrayParam(searchParams.get('action'));
  const dateFrom = parseDateBoundary(searchParams.get('dateFrom'), 'start');
  const dateTo = parseDateBoundary(searchParams.get('dateTo'), 'end');
  const reSearchedRaw = searchParams.get('reSearched');

  const bad = (field: string, value: string) => `invalid ${field}: ${value}`;
  for (const v of cleaner) if (!VALID_CLEANER.has(v)) return { ok: false, error: bad('cleaner', v) };
  for (const v of strikeType) if (!VALID_STRIKE_TYPE.has(v)) return { ok: false, error: bad('strikeType', v) };
  for (const v of action) if (!VALID_ACTION.has(v)) return { ok: false, error: bad('action', v) };

  let reSearched: boolean | undefined;
  if (reSearchedRaw === 'true') reSearched = true;
  else if (reSearchedRaw === 'false') reSearched = false;
  else if (reSearchedRaw && reSearchedRaw !== '') return { ok: false, error: bad('reSearched', reSearchedRaw) };

  const where: Prisma.CleanupHistoryWhereInput = {};
  if (cleaner.length > 0) where.cleaner = { in: cleaner };
  if (strikeType.length > 0) where.strikeType = { in: strikeType };
  if (ruleId.length > 0) where.ruleId = { in: ruleId };
  if (action.length > 0) where.action = { in: action as CleanupAction[] };
  if (reSearched !== undefined) where.reSearched = reSearched;
  if (dateFrom || dateTo) {
    const created: { gte?: Date; lt?: Date } = {};
    if (dateFrom) created.gte = dateFrom;
    if (dateTo) created.lt = dateTo;
    where.createdAt = created;
  }
  return { ok: true, where };
}

function serialize<T extends { torrentSize: bigint | null }>(r: T) {
  return { ...r, torrentSize: r.torrentSize != null ? Number(r.torrentSize) : null };
}

async function getHandler(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const summary = sp.get('summary') === 'true';
  // The Storage page shows the row count and oldest date next to its clear
  // actions, which "Storage / cache" may use (see DELETE). The rows stay cleanup.view.
  const auth = summary
    ? await requireUserAnyCapability(['cleanup.view', 'settings.storage'])
    : await requireUserCapability('cleanup.view');
  if (!auth.ok) return auth.response;

  if (summary) {
    const agg = await prisma.cleanupHistory.aggregate({
      _count: { _all: true },
      _min: { createdAt: true },
    });
    return NextResponse.json({
      total: agg._count._all,
      oldestAt: agg._min.createdAt?.toISOString() ?? null,
    });
  }

  const { page, pageSize } = parsePageParams(sp, { defaultSize: 30, maxSize: 100 });
  const whereResult = buildWhere(sp);
  if (!whereResult.ok) {
    return NextResponse.json({ error: whereResult.error }, { status: 400 });
  }
  const where = whereResult.where;

  const [rows, total] = await Promise.all([
    prisma.cleanupHistory.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.cleanupHistory.count({ where }),
  ]);

  return NextResponse.json({
    page,
    pageSize,
    total,
    records: cleanupAnswerFor(auth.user, rows.map(serialize)),
  });
}

async function deleteHandler(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const all = sp.get('all') === 'true';
  const olderThanRaw = sp.get('olderThanDays');
  // "Clear all" and "Clear older" are on the Storage page, so "Storage / cache"
  // may use them too (owner, 2026-11-14). A filtered delete (the Cleanup page) stays cleanup.manage.
  const auth = all || olderThanRaw !== null
    ? await requireUserAnyCapability(['cleanup.manage', 'settings.storage'])
    : await requireUserCapability('cleanup.manage');
  if (!auth.ok) return auth.response;
  if (all) {
    const r = await prisma.cleanupHistory.deleteMany({});
    await recordRecordsDeleted(req, auth.user, 'cleanup-history', 'all', r.count);
    return NextResponse.json({ deleted: r.count });
  }

  if (olderThanRaw !== null) {
    const days = Number(olderThanRaw);
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      return NextResponse.json({ error: 'olderThanDays must be an integer between 1 and 3650' }, { status: 400 });
    }
    const cutoff = new Date(Date.now() - Math.floor(days) * 86_400_000);
    const r = await prisma.cleanupHistory.deleteMany({ where: { createdAt: { lt: cutoff } } });
    await recordRecordsDeleted(req, auth.user, 'cleanup-history', `older than ${Math.floor(days)} days`, r.count);
    return NextResponse.json({ deleted: r.count, cutoff: cutoff.toISOString() });
  }

  const whereResult = buildWhere(sp);
  if (!whereResult.ok) {
    return NextResponse.json({ error: whereResult.error }, { status: 400 });
  }
  if (Object.keys(whereResult.where).length === 0) {
    return NextResponse.json({ error: 'refusing to delete all without ?all=true' }, { status: 400 });
  }
  const r = await prisma.cleanupHistory.deleteMany({ where: whereResult.where });
  await recordRecordsDeleted(req, auth.user, 'cleanup-history', 'filtered', r.count);
  return NextResponse.json({ deleted: r.count });
}

export const GET = withApiLogging(getHandler, 'api/cleanup/history');
export const DELETE = withApiLogging(deleteHandler, 'api/cleanup/history');
