'use client';

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AlertTriangle, Loader2 } from 'lucide-react';

export interface QueueDryRunDecision {
  /** Another torrent uses the same files, so a run leaves them on disk. */
  filesShared?: boolean;
  hash: string;
  torrentName: string;
  strikeType: string;
  ruleName: string | null;
  reason: string;
  linkedArrSource: string | null;
  linkedArrTitle: string | null;
  /** null: qBittorrent hasn't said (no metadata yet, or older than 5.0). */
  private: boolean | null;
  /** What a run does with it: the preview route works it out. */
  action: 'delete' | 'removeFromQueue' | 'changeCategory' | 'skip';
  options: { reSearch: boolean; deletePrivate: boolean; changeCategory: boolean };
}

export interface DownloadDryRunDecision {
  hash: string;
  torrentName: string;
  ruleName: string;
  reason: string;
  seedingHours: number;
  ratio: number;
  deleteSourceFiles: boolean;
}

export interface RunPreviewPendingStrike {
  torrentName: string;
  strikeType: string;
  ruleName: string | null;
  count: number;
  maxStrikes: number;
}

export interface CleanupRunOutcome {
  hash: string;
  torrentName: string;
  status: 'succeeded' | 'partial' | 'failed' | 'stale' | 'skipped';
  action: string;
  message: string;
  errorMessage: string | null;
}

/** The decisions a run acts on, without the ones it would skip. */
export function queueRemovals(decisions: QueueDryRunDecision[]): QueueDryRunDecision[] {
  return decisions.filter((d) => d.action !== 'skip');
}

/** The second question before a large run: only what the run really does. */
export function queueConfirmation(decisions: QueueDryRunDecision[]): { title: string; description: string } {
  const acted = queueRemovals(decisions);
  const deleted = acted.filter((d) => d.action === 'delete').length;
  const count = `${acted.length} ${acted.length === 1 ? 'torrent' : 'torrents'}`;
  const tail = '(and blocklist/re-search via Sonarr/Radarr/Lidarr where applicable). This cannot be undone.';
  if (deleted === acted.length) {
    return { title: `Remove ${count}?`, description: `This will remove the torrents listed in the preview from qBittorrent ${tail}` };
  }
  const stay = "stay in qBittorrent: they only leave the app's queue, or change category, as the preview says";
  return {
    title: `Clean up ${count}?`,
    description: deleted === 0
      ? `The torrents and their files ${stay} ${tail}`
      : `This will remove ${deleted} of them from qBittorrent, with their data${acted.some((d) => d.filesShared) ? ' unless another torrent uses it' : ''}. The others ${stay} ${tail}`,
  };
}

const ACTION_BADGE = { delete: 'remove', removeFromQueue: 'leaves queue', changeCategory: 'change category', skip: 'skip' } as const;

/** Why a run leaves the torrent, or all of it, alone; null when it doesn't. */
function keptReason(d: QueueDryRunDecision): string | null {
  if (d.action === 'delete') return null;
  if (d.action === 'changeCategory') return "Leaves the app's queue and changes category. The torrent and its files stay in qBittorrent.";
  const lead = d.action === 'skip' ? 'Left alone' : "Leaves the app's queue only. The torrent and its files stay";
  if (d.private !== false && !d.options.deletePrivate) {
    return `${lead}: ${d.private ? 'it is private' : "qBittorrent hasn't said whether it is private, so it is treated as private"}.`;
  }
  return `${lead}: only Sonarr, Radarr or Lidarr can change its category, and none has it queued.`;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  loading: boolean;
  decisions: QueueDryRunDecision[] | DownloadDryRunDecision[];
  pendingStrikes?: RunPreviewPendingStrike[];
  warnings?: string[];
  onConfirm: () => void;
  confirming: boolean;
  cleaner: 'queue' | 'download';
  outcomes?: CleanupRunOutcome[];
}

export function RunPreviewDialog(props: Props) {
  const { open, onOpenChange, title, loading, decisions, pendingStrikes, warnings = [], onConfirm, confirming, cleaner, outcomes = [] } = props;
  const showingResults = outcomes.length > 0;
  const removals = cleaner === 'queue' ? queueRemovals(decisions as QueueDryRunDecision[]) : decisions;
  const skipped = cleaner === 'queue' ? (decisions as QueueDryRunDecision[]).filter((d) => d.action === 'skip') : [];

  // Identify destructive options for an extra warning banner.
  const hasDeleteSourceFiles = cleaner === 'download'
    && (decisions as DownloadDryRunDecision[]).some((d) => d.deleteSourceFiles);
  // Only warn when a matched torrent is actually private — deletePrivate on a
  // rule that matched only public torrents is not an H&R risk.
  const hasDeletePrivate = cleaner === 'queue'
    && (decisions as QueueDryRunDecision[]).some((d) => d.private && d.action === 'delete');
  const hasDeleteUnknown = cleaner === 'queue'
    && (decisions as QueueDryRunDecision[]).some((d) => d.private === null && d.action === 'delete');
  const hasQueueDataDeletes = cleaner === 'queue'
    && (decisions as QueueDryRunDecision[]).some((d) => d.action === 'delete' && !d.filesShared);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[85svh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle className="pr-8 truncate">{title}</DialogTitle>
        </DialogHeader>
        {loading ? (
          <div className="py-12 flex items-center justify-center text-muted-foreground">
            <Loader2 className="w-5 h-5 animate-spin mr-2" />
            Running dry-run…
          </div>
        ) : (
          <div className="space-y-4 flex-1 min-h-0 overflow-y-auto -mx-6 px-6">
            {!loading && warnings.length > 0 && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-600 dark:text-amber-500">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  {warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              </div>
            )}

            {(hasDeleteSourceFiles || hasDeletePrivate || hasDeleteUnknown || hasQueueDataDeletes) && (
              <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-red-400 light:text-red-800">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  {hasDeleteSourceFiles && <div>One or more rules will delete files from disk (not just remove from qBittorrent).</div>}
                  {hasDeletePrivate && <div>One or more rules will delete private torrents — this can affect your tracker H&amp;R standing.</div>}
                  {hasDeleteUnknown && <div>qBittorrent hasn&apos;t said whether some of these torrents are private. Deleting a private one can affect your tracker H&amp;R standing.</div>}
                  {hasQueueDataDeletes && <div>Queue removals also delete the downloaded data (via Sonarr/Radarr/Lidarr &quot;remove from client&quot; or qBittorrent delete).</div>}
                </div>
              </div>
            )}

            {showingResults && (
              <section>
                <h3 className="text-sm font-medium mb-2">Execution results ({outcomes.length})</h3>
                <div className="rounded-md border sm:max-h-72 sm:overflow-y-auto">
                  <ul className="divide-y">
                    {outcomes.map((outcome) => (
                      <li key={`${outcome.hash}:${outcome.action}`} className="px-3 py-2 text-sm">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="font-medium break-words">{outcome.torrentName}</div>
                            <div className="text-xs text-muted-foreground mt-1 break-words">{outcome.message}</div>
                            {outcome.errorMessage && (
                              <div className="text-xs text-destructive mt-1 break-words">{outcome.errorMessage}</div>
                            )}
                          </div>
                          <Badge
                            variant={outcome.status === 'succeeded' ? 'default' : outcome.status === 'failed' ? 'destructive' : 'secondary'}
                            className="shrink-0"
                          >
                            {outcome.status}
                          </Badge>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            )}

            {!showingResults && pendingStrikes && pendingStrikes.length > 0 && (
              <section>
                <h3 className="text-sm font-medium mb-2">Strikes that would accumulate ({pendingStrikes.length})</h3>
                <div className="rounded-md border sm:max-h-48 sm:overflow-y-auto">
                  <ul className="divide-y">
                    {pendingStrikes.map((s, idx) => (
                      <li key={idx} className="px-3 py-2 text-sm flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{s.torrentName}</div>
                          <div className="text-xs text-muted-foreground truncate">
                            {s.strikeType}{s.ruleName ? ` · ${s.ruleName}` : ''}
                          </div>
                        </div>
                        <Badge variant="outline" className="shrink-0">{s.count}/{s.maxStrikes}</Badge>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            )}

            {!showingResults && <section>
              <h3 className="text-sm font-medium mb-2">Would be removed now ({removals.length})</h3>
              {removals.length === 0 ? (
                <div className="text-sm text-muted-foreground rounded-md border px-4 py-6 text-center">
                  {/* With a warning, some were not looked at, so "nothing matches" isn't known. */}
                  {skipped.length > 0 || warnings.length > 0 ? 'Nothing would be removed right now.' : 'Nothing matches removal thresholds right now.'}
                </div>
              ) : (
                <div className="rounded-md border sm:max-h-72 sm:overflow-y-auto">
                  <ul className="divide-y">
                    {removals.map((d, idx) => {
                      const willDeleteData = cleaner === 'queue'
                        && (d as QueueDryRunDecision).action === 'delete';
                      const action = cleaner === 'queue' ? (d as QueueDryRunDecision).action : 'delete';
                      const kept = cleaner === 'queue' ? keptReason(d as QueueDryRunDecision) : null;
                      return (
                      <li key={idx} className="px-3 py-2 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-medium truncate min-w-0 flex-1">{d.torrentName}</div>
                          <div className="flex items-center gap-1 shrink-0">
                            {cleaner === 'download' && (d as DownloadDryRunDecision).deleteSourceFiles && (
                              <Badge variant="destructive" className="text-[10px]">files</Badge>
                            )}
                            {willDeleteData && !(d as QueueDryRunDecision).filesShared && (
                              <Badge variant="destructive" className="text-[10px]">files</Badge>
                            )}
                            <Badge variant={action === 'delete' ? 'destructive' : 'secondary'} className="shrink-0">{ACTION_BADGE[action]}</Badge>
                          </div>
                        </div>
                        <div className="text-xs text-muted-foreground mt-1">{d.reason}</div>
                        {kept && <div className="text-xs mt-1">{kept}</div>}
                        <div className="text-xs text-muted-foreground mt-0.5 flex flex-wrap gap-x-3">
                          {cleaner === 'download' && (
                            <>
                              <span>rule: <span className="font-medium text-foreground/80">{(d as DownloadDryRunDecision).ruleName}</span></span>
                              <span>seeded {(d as DownloadDryRunDecision).seedingHours.toFixed(1)}h</span>
                              <span>ratio {(d as DownloadDryRunDecision).ratio.toFixed(2)}</span>
                            </>
                          )}
                          {cleaner === 'queue' && (d as QueueDryRunDecision).ruleName && (
                            <span>rule: <span className="font-medium text-foreground/80">{(d as QueueDryRunDecision).ruleName}</span></span>
                          )}
                          {cleaner === 'queue' && (d as QueueDryRunDecision).linkedArrTitle && (
                            <span className="break-words">{(d as QueueDryRunDecision).linkedArrSource}: {(d as QueueDryRunDecision).linkedArrTitle}</span>
                          )}
                        </div>
                      </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </section>}

            {!showingResults && skipped.length > 0 && (
              <section>
                <h3 className="text-sm font-medium mb-2">Would be skipped ({skipped.length})</h3>
                <div className="rounded-md border sm:max-h-72 sm:overflow-y-auto">
                  <ul className="divide-y">
                    {skipped.map((d, idx) => (
                      <li key={idx} className="px-3 py-2 text-sm">
                        <div className="font-medium truncate">{d.torrentName}</div>
                        <div className="text-xs text-muted-foreground mt-1">{d.reason}</div>
                        <div className="text-xs mt-1">{keptReason(d)}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            )}
          </div>
        )}

        <DialogFooter className="flex flex-row flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {showingResults ? 'Close' : 'Cancel'}
          </Button>
          {!showingResults && (
            <Button
              onClick={onConfirm}
              disabled={confirming || loading || removals.length === 0}
              variant={removals.length === 0 ? 'outline' : 'destructive'}
            >
              {confirming ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
              {removals.length === 0 ? (
                'Nothing to remove'
              ) : (
                <>
                  <span className="hidden sm:inline">Confirm and remove</span>
                  <span className="sm:hidden">Remove</span>
                  &nbsp;({removals.length})
                </>
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
