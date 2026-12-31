import { Download, Info, KeyRound, Rss, Search, XCircle, type LucideIcon } from 'lucide-react';
import type { ProwlarrHistoryRecord, ProwlarrHistoryResponse } from '@/lib/prowlarr-client';

/** Prowlarr's history event names (its HistoryEventType enum, camelCased by the API). */
const HISTORY_EVENTS: Record<string, { label: string; icon: LucideIcon; color: string }> = {
  releaseGrabbed: { label: 'Grab', icon: Download, color: 'text-green-400 light:text-green-700' },
  indexerQuery: { label: 'Search', icon: Search, color: 'text-blue-400 light:text-blue-700' },
  indexerRss: { label: 'RSS', icon: Rss, color: 'text-amber-400 light:text-amber-700' },
  indexerAuth: { label: 'Auth', icon: KeyRound, color: 'text-violet-400 light:text-violet-700' },
  indexerInfo: { label: 'Info', icon: Info, color: 'text-muted-foreground' },
};

/** A short name for the event; an event Prowlarr adds later shows as sent. */
export function historyEventLabel(eventType: string): string {
  return HISTORY_EVENTS[eventType]?.label ?? eventType;
}

/**
 * A failure is any event with `successful: false` (Prowlarr has no failed event
 * type), so it shows as failed whatever the event was.
 */
export function HistoryEventIcon({ eventType, successful }: { eventType: string; successful?: boolean }) {
  const event = HISTORY_EVENTS[eventType];
  const Icon = successful === false ? XCircle : event?.icon ?? Search;
  const color = successful === false ? 'text-rose-400 light:text-rose-700' : event?.color ?? 'text-blue-400 light:text-blue-700';
  return <Icon className={`h-3.5 w-3.5 shrink-0 ${color}`} aria-label={successful === false ? 'Failed' : undefined} />;
}

/**
 * The rows of the pages loaded so far. Pages are offsets from the newest record,
 * so one that arrives between two pages pushes the last row of one onto the
 * next: shown once.
 */
export function historyRows(pages: ProwlarrHistoryResponse[]): ProwlarrHistoryRecord[] {
  const seen = new Set<number>();
  return pages.flatMap((page) => page.records ?? []).filter((record) => !seen.has(record.id) && seen.add(record.id));
}
