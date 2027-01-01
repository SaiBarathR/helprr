import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { validateSlowRulePayload } from '../../_validators';
import { nullWhenGone } from '../../../_gone';
import { capStrikesToThreshold } from '@/lib/cleanup/strikes';

async function putHandler(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUserCapability('cleanup.manage');
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'invalid json' }, { status: 400 }); }
  const v = validateSlowRulePayload(body);
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });

  // Cap existing strikes if maxStrikes drops, to avoid immediate deletion.
  const existing = await prisma.slowRule.findUnique({ where: { id }, select: { maxStrikes: true } });
  if (!existing) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (v.value.maxStrikes < existing.maxStrikes) {
    await capStrikesToThreshold('slow', id, v.value.maxStrikes);
  }

  const updated = await prisma.slowRule.update({
    where: { id },
    data: {
      ...v.value,
      ignoreAboveSizeBytes: v.value.ignoreAboveSizeBytes != null ? BigInt(v.value.ignoreAboveSizeBytes) : null,
    },
  }).catch(nullWhenGone);
  if (!updated) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({
    ...updated,
    ignoreAboveSizeBytes: updated.ignoreAboveSizeBytes != null ? Number(updated.ignoreAboveSizeBytes) : null,
  });
}

async function deleteHandler(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUserCapability('cleanup.manage');
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const { count } = await prisma.slowRule.deleteMany({ where: { id } });
  if (count === 0) return NextResponse.json({ error: 'not found' }, { status: 404 });
  await prisma.cleanupStrike.deleteMany({ where: { ruleId: id, strikeType: 'slow' } });
  return NextResponse.json({ ok: true });
}

export const PUT = withApiLogging(putHandler, 'api/cleanup/queue/slow-rules/[id]');
export const DELETE = withApiLogging(deleteHandler, 'api/cleanup/queue/slow-rules/[id]');
