import { NextRequest, NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { cleanupAnswerFor } from '@/lib/cleanup/shown-errors';
import { runQueueCleanerCycle } from '@/lib/cleanup/queue-cleaner';
import { runQueueCleanerExclusive } from '@/lib/cleanup/scheduler';
import { consumeCleanupPreview, InvalidCleanupPreviewError } from '@/lib/cleanup/preview-store';
import { StaleCleanupPreviewError } from '@/lib/cleanup/binding';

function serializeResult(r: Awaited<ReturnType<typeof runQueueCleanerCycle>>) {
  return {
    triggeredBy: r.triggeredBy,
    dryRun: r.dryRun,
    durationMs: r.durationMs,
    skippedFailedImport: r.skippedFailedImport,
    succeeded: r.succeeded,
    failed: r.failed,
    warnings: r.warnings,
    pendingStrikes: r.pendingStrikes,
    outcomes: r.outcomes,
    decisions: r.decisions.map((d) => ({
      hash: d.torrent.hash,
      filesShared: Boolean(d.sharedWith),
      torrentName: d.torrent.name,
      strikeType: d.strikeType,
      ruleId: d.ruleId,
      ruleName: d.ruleName,
      reason: d.reason,
      private: Boolean(d.torrent.private),
      progress: d.torrent.progress,
      ratio: d.torrent.ratio,
      linkedArrSource: d.linked?.source ?? null,
      linkedArrTitle: d.linked?.title ?? null,
      options: d.options,
    })),
  };
}

async function postHandler(req: NextRequest) {
  const auth = await requireUserCapability('cleanup.manage');
  if (!auth.ok) return auth.response;
  let body: { previewToken?: unknown };
  try { body = (await req.json()) as { previewToken?: unknown }; }
  catch { return NextResponse.json({ error: 'invalid json' }, { status: 400 }); }
  if (typeof body?.previewToken !== 'string' || body.previewToken.length < 32 || body.previewToken.length > 256) {
    return NextResponse.json(
      { error: 'A valid previewToken is required. Run a fresh cleanup preview first.' },
      { status: 428 },
    );
  }

  try {
    const result = await runQueueCleanerExclusive(async () => {
      const preview = await consumeCleanupPreview(auth.user.id, 'queue', body.previewToken as string);
      return runQueueCleanerCycle({
        dryRun: false,
        triggeredBy: 'manual',
        actor: { id: auth.user.id, username: auth.user.username },
        expectedBinding: preview.binding,
        previewId: preview.previewId,
      });
    });
    return NextResponse.json(cleanupAnswerFor(auth.user, serializeResult(result)));
  } catch (error) {
    if (error instanceof InvalidCleanupPreviewError) {
      return NextResponse.json({ error: error.message, code: 'PREVIEW_INVALID' }, { status: 409 });
    }
    if (error instanceof StaleCleanupPreviewError) {
      return NextResponse.json({ error: error.message, code: 'PREVIEW_STALE' }, { status: 409 });
    }
    throw error;
  }
}

// previewToken is a short-lived bearer capability; never include this request
// body in optional failed-request logging.
export const POST = withApiLogging(postHandler, 'api/cleanup/queue/run', { logBodies: false });
