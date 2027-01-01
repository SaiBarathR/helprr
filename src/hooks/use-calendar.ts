import { useState, useEffect, useCallback, useRef } from 'react';
import { onBrowseReload, recordBrowseFreshness } from '@/lib/browse-freshness';
import { getDeviceTimeZone } from '@/lib/timezone';
import type { CalendarEvent } from '@/types';

interface UseCalendarParams {
  start: Date;
  end: Date;
  type?: string;
  includeScheduled?: boolean;
}

interface UseCalendarReturn {
  events: CalendarEvent[];
  loading: boolean;
  error: string | null;
  /** An instance did not answer, so its events are missing. */
  partial: boolean;
  /** Reloads the current range without flagging `loading`, so the views stay up, past the browser cache. */
  refetch: () => Promise<void>;
}

export function useCalendar({ start, end, type, includeScheduled }: UseCalendarParams): UseCalendarReturn {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [partial, setPartial] = useState(false);

  const startISO = start.toISOString();
  const endISO = end.toISOString();

  // One controller for both the effect fetch and manual refetch, so whichever
  // request is newest supersedes the in-flight one (a stale month can't win).
  const abortRef = useRef<AbortController | null>(null);

  const fetchEvents = useCallback(async (background = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const signal = controller.signal;
    if (!background) setLoading(true);
    setError(null);

    try {
      const params = new URLSearchParams({
        start: startISO,
        end: endISO,
        // The days shown are this device's, so the server matches film and album release days on them.
        tz: getDeviceTimeZone(),
        // Unmonitored items too: the page's "monitored only" switch hides them on the device.
        unmonitored: 'true',
      });

      if (type && type !== 'all') {
        params.set('type', type);
      }
      if (includeScheduled) {
        params.set('includeScheduled', 'true');
      }

      const path = `/api/calendar?${params.toString()}`;
      // A refetch follows a change (a saved alert, a pull to refresh): past the
      // browser's own copy (max-age=120), which would still lack it.
      const res = await fetch(path, background ? { signal, cache: 'no-cache' } : { signal });
      // An offline snapshot from the worker shows the shared "saved data" notice, as library pages do.
      recordBrowseFreshness(path, res);

      if (!res.ok) {
        throw new Error('Failed to fetch calendar events');
      }

      const data: CalendarEvent[] = await res.json();
      if (signal.aborted) return; // superseded while the body was streaming
      setEvents(data);
      setPartial(res.headers.get('X-Helprr-Partial') === '1');
    } catch (err) {
      // Aborted = superseded by a newer range/type; that request owns the state now.
      if (signal.aborted) return;
      setError(err instanceof Error ? err.message : 'An error occurred');
      setEvents([]);
      setPartial(false);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [startISO, endISO, type, includeScheduled]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start the abortable calendar load whenever the requested range or type changes
    void fetchEvents();
    return () => abortRef.current?.abort();
  }, [fetchEvents]);

  const refetch = useCallback(() => fetchEvents(true), [fetchEvents]);
  // The saved-data notice's Try again, and its own check once the server is back.
  useEffect(() => onBrowseReload(() => void refetch()), [refetch]);

  return { events, loading, error, partial, refetch };
}
