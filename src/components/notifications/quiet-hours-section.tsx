'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, jsonFetcher } from '@/lib/query-fetch';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { GroupedSection } from '@/components/settings/grouped-section';
import { hourLabel } from '@/lib/format';
import { useHashTarget } from '@/lib/hooks/use-hash-target';

interface QuietHours {
  quietHoursEnabled: boolean;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
}

const TRIGGER_CLASS =
  'w-auto h-auto border-0 bg-transparent px-2 py-1 gap-1 text-sm text-muted-foreground shadow-none focus:ring-0 [&>svg]:h-3.5 [&>svg]:w-3.5';

// Check push setup's "Quiet hours are on now" row links to /settings/notifications#quiet-hours.
const QUIET_HOURS_ANCHOR = 'quiet-hours';

export function QuietHoursSection() {
  const queryClient = useQueryClient();
  const anchorRef = useHashTarget<HTMLDivElement>(QUIET_HOURS_ANCHOR);
  const { data: state = null, isLoading: loading } = useQuery({
    queryKey: ['me-settings'],
    queryFn: jsonFetcher<QuietHours>('/api/me/settings'),
  });

  const patchMutation = useMutation({
    // Serialize concurrent me-settings PATCHes so out-of-order responses can't
    // clobber each other (toggle enabled then change start fires two writes).
    scope: { id: 'me-settings' },
    mutationFn: async (next: Partial<QuietHours>) => {
      const res = await fetch('/api/me/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      // ApiError (carrying status) so a 401 hits the global MutationCache redirect.
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      return (await res.json()) as QuietHours;
    },
    onMutate: async (next) => {
      await queryClient.cancelQueries({ queryKey: ['me-settings'] });
      const previous = queryClient.getQueryData<QuietHours>(['me-settings']);
      queryClient.setQueryData<QuietHours>(['me-settings'], (prev) => ({
        quietHoursEnabled: prev?.quietHoursEnabled ?? false,
        quietHoursStart: prev?.quietHoursStart ?? null,
        quietHoursEnd: prev?.quietHoursEnd ?? null,
        ...next,
      }));
      return { previous };
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['me-settings'], data);
    },
    onError: (_err, _next, context) => {
      toast.error('Failed to save quiet hours');
      if (context?.previous !== undefined) {
        queryClient.setQueryData(['me-settings'], context.previous);
      }
    },
  });

  function patch(next: Partial<QuietHours>) {
    patchMutation.mutate(next);
  }

  const enabled = state?.quietHoursEnabled ?? false;
  const start = state?.quietHoursStart ?? 23;
  const end = state?.quietHoursEnd ?? 7;

  function handleToggle(v: boolean) {
    // First time on with no window yet → seed a sensible default (23:00–07:00).
    if (v && (state?.quietHoursStart == null || state?.quietHoursEnd == null)) {
      void patch({ quietHoursEnabled: true, quietHoursStart: start, quietHoursEnd: end });
    } else {
      void patch({ quietHoursEnabled: v });
    }
  }

  return (
    <div id={QUIET_HOURS_ANCHOR} ref={anchorRef} className="scroll-mt-[calc(var(--header-height,0px)+0.75rem)]">
      <GroupedSection
        title="Quiet hours"
        footer="Applies to your account across all devices, in your timezone. Service-down and health alerts always come through."
      >
        <div className="grouped-row items-start">
          <div className="min-w-0 flex-1 pr-3">
            <div className="text-sm font-medium">Mute non-critical pushes</div>
            <div className="text-xs text-muted-foreground mt-0.5">
              Silence downloads, imports, and other routine alerts overnight.
            </div>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={handleToggle}
            disabled={loading}
            aria-label="Quiet hours"
          />
        </div>

        {enabled && (
          <>
            <div className="grouped-row">
              <span className="text-sm">From</span>
              <Select value={String(start)} onValueChange={(v) => void patch({ quietHoursStart: parseInt(v, 10) })}>
                <SelectTrigger aria-label="From" className={TRIGGER_CLASS}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 24 }, (_, i) => (
                    <SelectItem key={i} value={String(i)}>
                      {hourLabel(i)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grouped-row">
              <span className="text-sm">Until</span>
              <Select value={String(end)} onValueChange={(v) => void patch({ quietHoursEnd: parseInt(v, 10) })}>
                <SelectTrigger aria-label="Until" className={TRIGGER_CLASS}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 24 }, (_, i) => (
                    <SelectItem key={i} value={String(i)}>
                      {hourLabel(i)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {start === end && (
              <div role="status" className="px-4 py-3 text-sm text-amber-400 light:text-amber-700">
                From and Until are the same hour, so nothing is muted.
              </div>
            )}
          </>
        )}
      </GroupedSection>
    </div>
  );
}
