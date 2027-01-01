import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { validateStallRulePayload } from '../../_validators';
import { nullWhenGone } from '../../../_gone';
import { capStrikesToThreshold } from '@/lib/cleanup/strikes';

async function putHandler(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUserCapability('cleanup.manage');
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'invalid json' }, { status: 400 }); }
  const v = validateStallRulePayload(body);
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });

  // If the new maxStrikes is lower than before, cap any in-flight strikes so
  // we don't immediately delete torrents on the next cycle.
  const existing = await prisma.stallRule.findUnique({ where: { id }, select: { maxStrikes: true } });
  if (!existing) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (v.value.maxStrikes < existing.maxStrikes) {
    await capStrikesToThreshold('stall', id, v.value.maxStrikes);
  }

  const updated = await prisma.stallRule.update({
    where: { id },
    data: {
      ...v.value,
      minimumProgressBytes: v.value.minimumProgressBytes != null ? BigInt(v.value.minimumProgressBytes) : null,
    },
  }).catch(nullWhenGone);
  if (!updated) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({
    ...updated,
    minimumProgressBytes: updated.minimumProgressBytes != null ? Number(updated.minimumProgressBytes) : null,
  });
}

async function deleteHandler(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUserCapability('cleanup.manage');
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const { count } = await prisma.stallRule.deleteMany({ where: { id } });
  if (count === 0) return NextResponse.json({ error: 'not found' }, { status: 404 });
  await prisma.cleanupStrike.deleteMany({ where: { ruleId: id, strikeType: 'stall' } });
  return NextResponse.json({ ok: true });
}

export const PUT = withApiLogging(putHandler, 'api/cleanup/queue/stall-rules/[id]');
export const DELETE = withApiLogging(deleteHandler, 'api/cleanup/queue/stall-rules/[id]');
