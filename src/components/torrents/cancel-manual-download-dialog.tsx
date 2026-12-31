'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useCan } from '@/components/permission-provider';
import { jsonFetcher } from '@/lib/query-fetch';
import type { DownloadClient } from '@/types';
import { SharedFilesWarning, useSharedFiles } from './shared-files-warning';
import { appName, type ManualDownloadView } from './manual-download-status';

const CHECK_TIMEOUT_MS = 10_000;

export interface CancelChoices {
  removeFromClient: boolean;
  blocklist: boolean;
  removeTitle: boolean;
}

interface CancelManualDownloadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  download: ManualDownloadView;
  busy: boolean;
  onConfirm: (choices: CancelChoices) => void;
}

/** Cancel a linked download, saying exactly what each choice changes and where. */
export function CancelManualDownloadDialog({ open, onOpenChange, download, busy, onConfirm }: CancelManualDownloadDialogProps) {
  const app = appName(download);
  const canDeleteTorrent = useCan('torrents.delete');
  const canDeleteTitle = useCan(download.service === 'RADARR' ? 'movies.delete' : 'series.delete');
  const offerTitle = download.createdArrItem && download.arrItemId !== null && canDeleteTitle;
  const client = download.downloadClientName ?? 'the download client';
  // The fallback's torrent is Helprr's own: Arr never queued it, so there is nothing to remove or blocklist there.
  const fallback = download.mode === 'QBIT_REVIEWED';

  const [choices, setChoices] = useState<CancelChoices>({ removeFromClient: canDeleteTorrent, blocklist: false, removeTitle: offerTitle });
  // Fresh defaults each time it opens (adjusted during render, not in an effect).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setChoices({ removeFromClient: canDeleteTorrent, blocklist: false, removeTitle: offerTitle });
  }

  // Which qBittorrent has it isn't recorded, so all of them are asked.
  const hashes = useMemo(() => [download.infoHash], [download.infoHash]);
  const shared = useSharedFiles(hashes, 'all', open && choices.removeFromClient && !busy);

  // Arr takes a blocklisted download out of its client by itself when both settings are on, whatever is chosen here.
  const keepsBlocklisted = open && choices.blocklist && !choices.removeFromClient && !fallback;
  const clientQuery = useQuery({
    queryKey: ['manual-download-client', download.service, download.instanceId],
    queryFn: () => jsonFetcher<DownloadClient[]>(`/api/${download.service === 'RADARR' ? 'radarr' : 'sonarr'}/downloadclient`, download.instanceId ?? undefined)({ signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) }),
    enabled: keepsBlocklisted && !busy,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  });
  const checkingClient = keepsBlocklisted && clientQuery.isFetching;
  const settings = clientQuery.data?.find((entry) => entry.name === download.downloadClientName);
  const arrTakesData = settings && settings.removeCompletedDownloads === true && settings.removeFailedDownloads === true;
  const mayTakeData = keepsBlocklisted && !checkingClient && (arrTakesData || !settings);

  const effects = [
    ...(fallback ? [] : [`Remove it from ${app}'s queue on ${download.instanceLabel}.`]),
    choices.removeFromClient ? `Delete the torrent and its downloaded data from ${client}.` : `Leave the torrent in ${client}${mayTakeData ? `, unless ${app} deletes it itself` : ''}.`,
    ...(choices.blocklist && !fallback ? [`Blocklist this release in ${app}, without searching for another.`] : []),
    ...(choices.removeTitle ? [`Remove ${download.arrItemTitle} from ${download.instanceLabel}, only if it still has no files.`] : []),
  ];

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="text-base break-words">Cancel {download.arrItemTitle}?</DialogTitle>
          <DialogDescription className="break-words">{download.releaseTitle}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          {canDeleteTorrent && (
            <Choice
              checked={choices.removeFromClient}
              onChange={(removeFromClient) => setChoices({ ...choices, removeFromClient })}
              disabled={busy}
              label={`Delete the torrent and its data from ${client}`}
            />
          )}
          {!fallback && (
            <Choice
              checked={choices.blocklist}
              onChange={(blocklist) => setChoices({ ...choices, blocklist })}
              disabled={busy}
              label={`Blocklist this release in ${app}`}
              hint={`${app} refuses it from now on.`}
            />
          )}
          {offerTitle && (
            <Choice
              checked={choices.removeTitle}
              onChange={(removeTitle) => setChoices({ ...choices, removeTitle })}
              disabled={busy}
              label={`Remove ${download.arrItemTitle} from ${download.instanceLabel}`}
              hint="This download added it. It stays if it has files by then."
            />
          )}
          {!fallback && choices.removeFromClient && !choices.blocklist && !choices.removeTitle && (
            <p className="text-xs text-muted-foreground">
              Without a blocklist, {app} counts this as a recent grab and may turn down another release of this title for 12 hours.
            </p>
          )}
        </div>

        {choices.removeFromClient && <SharedFilesWarning shared={shared} />}
        {checkingClient && <p role="status" className="text-xs text-muted-foreground">Checking whether {app} deletes the data itself…</p>}
        {keepsBlocklisted && !checkingClient && arrTakesData && (
          <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-red-400 light:text-red-800">
            If the torrent has finished seeding, {app} deletes it and its data when it blocklists the release: Remove Completed and Remove Failed are both on for {client}.
          </p>
        )}
        {keepsBlocklisted && !checkingClient && !settings && (
          <p role="status" className="text-xs text-amber-600 dark:text-amber-500">
            Helprr couldn&apos;t check whether {app} deletes the data itself. It does for a torrent that has finished seeding when Remove Completed and Remove Failed are both on for {client}.
          </p>
        )}

        <div className="rounded-lg border bg-muted/40 p-3">
          <p className="tracked-caps text-[10px] text-muted-foreground">This will</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs">
            {effects.map((effect) => <li key={effect}>{effect}</li>)}
          </ul>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Keep it</Button>
          <Button variant="destructive" onClick={() => onConfirm(fallback ? { ...choices, blocklist: false } : choices)} disabled={busy || shared.checking || checkingClient}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Cancel download
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Choice({ checked, onChange, disabled, label, hint }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex min-h-[44px] items-start gap-3 py-1">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-border"
      />
      <span className="space-y-0.5">
        <span className="block text-sm">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}
