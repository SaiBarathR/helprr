'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { hasCapability, useMe } from '@/components/permission-provider';
import { useBadgeActions } from '@/components/layout/badge-provider';
import { GroupedSection } from '@/components/settings/grouped-section';
import { Switch } from '@/components/ui/switch';
import { NAV_ITEM_MAP, navItemAllowed } from '@/lib/nav-config';
import { ApiError, jsonFetcher } from '@/lib/query-fetch';

const QUERY_KEY = ['me-new-video-counts'] as const;

interface CountSettings {
  showNewVideoCounts: boolean;
  downloadedCountsAsSeen: boolean;
}

const ROWS: Array<{ key: keyof CountSettings; label: string; help: string }> = [
  { key: 'showNewVideoCounts', label: 'Show new video counts', help: 'The numbers on Twitch and YouTube in the navigation' },
  { key: 'downloadedCountsAsSeen', label: 'Count downloaded videos as seen', help: 'When off, a saved video stays new until you see it' },
];

/** How new Twitch and YouTube videos are counted for you, saved to your account. */
export function NewVideoCountSettings() {
  const me = useMe();
  const queryClient = useQueryClient();
  const { refreshBadges } = useBadgeActions();
  const visible = (['twitch', 'youtube'] as const).some((id) => navItemAllowed(NAV_ITEM_MAP[id], (cap) => hasCapability(me, cap), me));
  const { data } = useQuery({ queryKey: QUERY_KEY, queryFn: jsonFetcher<CountSettings>('/api/me/settings'), enabled: visible });

  const save = useMutation({
    // Same scope as the other /api/me/settings writes, so they apply in order.
    scope: { id: 'me-settings' },
    mutationFn: async (change: Partial<CountSettings>) => {
      const res = await fetch('/api/me/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change),
      });
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
    },
    onMutate: async (change) => {
      // A refetch landing after this would put the old value back.
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      const previous = queryClient.getQueryData<CountSettings>(QUERY_KEY);
      queryClient.setQueryData<CountSettings>(QUERY_KEY, (current) => current && { ...current, ...change });
      return { previous };
    },
    onError: (_error, _change, context) => {
      toast.error('Failed to save the setting');
      queryClient.setQueryData(QUERY_KEY, context?.previous);
    },
    onSuccess: () => {
      refreshBadges();
      // Both feeds mark what is new with these rules.
      for (const platform of ['twitch', 'youtube']) void queryClient.invalidateQueries({ queryKey: [platform, 'feed'] });
    },
  });

  if (!visible) return null;
  return (
    <GroupedSection title="New videos" footer="Saved to your account, so all your devices follow it. To leave one channel out, turn off its bell.">
      {ROWS.map(({ key, label, help }) => (
        <div key={key} className="grouped-row gap-3">
          <div className="flex min-w-0 flex-1 flex-col items-start">
            <span className="text-[15px] font-medium">{label}</span>
            <span className="text-[13px] text-muted-foreground">{help}</span>
          </div>
          <Switch
            aria-label={label}
            checked={data?.[key] ?? true}
            disabled={!data}
            onCheckedChange={(checked) => save.mutate({ [key]: checked })}
          />
        </div>
      ))}
    </GroupedSection>
  );
}
