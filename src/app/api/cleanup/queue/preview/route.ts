import { NextResponse } from 'next/server';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { runQueueCleanerCycle } from '@/lib/cleanup/queue-cleaner';
import { runQueueCleanerExclusive } from '@/lib/cleanup/scheduler';
import { issueCleanupPreview } from '@/lib/cleanup/preview-store';
import { isTorrentPrivate } from '@/lib/cleanup/helpers';
import type { QueueDecision } from '@/lib/cleanup/types';

/**
 * What a run does with this decision, by the rules of executeQueueCleanerRemoval
 * (the route's test holds the two together). An unknown privacy counts as private.
 */
function plannedAction({ torrent, options, linked, linkedAll }: QueueDecision): 'delete' | 'removeFromQueue' | 'changeCategory' | 'skip' {
  const deletesTorrent = isTorrentPrivate(torrent) === false || options.deletePrivate;
  const queued = (linkedAll ?? (linked ? [linked] : [])).length > 0;
  if (!queued && (!deletesTorrent || options.changeCategory)) return 'skip';
  if (options.changeCategory) return 'changeCategory';
  return deletesTorrent ? 'delete' : 'removeFromQueue';
}

async function postHandler() {
  const auth = await requireUserCapability('cleanup.manage');
  if (!auth.ok) return auth.response;

  try {
    const response = await runQueueCleanerExclusive(async () => {
      const result = await runQueueCleanerCycle({
        dryRun: true,
        triggeredBy: 'dryRun',
        actor: { id: auth.user.id, username: auth.user.username },
      });
      const issued = await issueCleanupPreview(auth.user.id, result.binding);
      return {
        ...issued,
        triggeredBy: result.triggeredBy,
        dryRun: true,
        durationMs: result.durationMs,
        skippedFailedImport: result.skippedFailedImport,
        warnings: result.warnings,
        pendingStrikes: result.pendingStrikes,
        decisions: result.decisions.map((decision) => ({
          hash: decision.torrent.hash,
          filesShared: Boolean(decision.sharedWith),
          torrentName: decision.torrent.name,
          strikeType: decision.strikeType,
          ruleId: decision.ruleId,
          ruleName: decision.ruleName,
          reason: decision.reason,
          private: isTorrentPrivate(decision.torrent),
          action: plannedAction(decision),
          progress: decision.torrent.progress,
          ratio: decision.torrent.ratio,
          linkedArrSource: decision.linked?.source ?? null,
          linkedArrTitle: decision.linked?.title ?? null,
          options: decision.options,
        })),
      };
    });
    return NextResponse.json(response);
  } catch {
    return NextResponse.json(
      { error: 'Cleanup preview is temporarily unavailable' },
      { status: 503 },
    );
  }
}

export const POST = withApiLogging(postHandler, 'api/cleanup/queue/preview');
