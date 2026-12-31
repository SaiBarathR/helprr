'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, Circle } from 'lucide-react';
import { toast } from 'sonner';
import Link from '@/components/ui/app-link';
import { JellyfinLibrarySection } from '@/components/creators/jellyfin-library-section';
import { SwitchRow, VersionRow } from '@/components/creators/setting-rows';
import { GroupedSection } from '@/components/settings/grouped-section';
import { YoutubeConnectionCard } from '@/components/settings/youtube-connection-card';
import { CleanupSection } from '@/components/youtube/cleanup-section';
import { ErrorState } from '@/components/ui/error-state';
import { cn } from '@/lib/utils';

interface Setup {
  apiKey: boolean;
  quota: { used: number; limit: number; searches: number; searchLimit: number };
  worker: { online: boolean; supportsYoutube: boolean };
  library: { mounted: boolean; jellyfinLibrary: boolean };
  account: boolean;
  cleanup: boolean;
}

function SetupRow({ label, done, detail, optional }: { label: string; done: boolean; detail: string; optional?: boolean }) {
  return (
    <div className="grouped-row grouped-row-stacked gap-0.5">
      <span className="flex items-center gap-2 text-sm">
        {done
          ? <Check className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden />
          : <Circle className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="min-w-0 flex-1">{label}</span>
        <span className={cn('shrink-0 text-xs', done ? 'text-emerald-400 light:text-emerald-700' : 'text-muted-foreground')}>
          {done ? 'Ready' : optional ? 'Optional' : 'Not ready'}
        </span>
      </span>
      {!done && <span className="pl-6 text-xs text-muted-foreground">{detail}</span>}
    </div>
  );
}

interface Settings {
  autoDownloadEnabled: boolean;
  pinnedYtdlp: string | null;
}

interface Worker {
  online: boolean;
  tools?: { ytdlp: string | null };
  toolFailed?: string | null;
}

/** What became of the version wanted: nothing to say once the worker runs it. */
function pinStatus(pin: string | null, worker: Worker | undefined, mounted: boolean): { text: string; failed: boolean } | null {
  if (!worker) return null;
  const active = worker.tools?.ytdlp ?? null;
  const failed = worker.toolFailed ?? null;
  const now = active ? `Helprr keeps using ${active}.` : 'YouTube downloads wait until one is installed.';
  // Without a pin, this is the tested version that a cleared one should have moved to.
  if (failed && (!pin || failed === pin)) {
    return { text: `Could not install ${failed}. ${now}${pin ? ' Check the version, or clear the field.' : ' It tries again by itself.'}`, failed: true };
  }
  if (!pin || active === pin) return null;
  if (!worker.online) return { text: `The worker is off. It installs ${pin} when it is back.`, failed: false };
  if (!mounted) return { text: `The worker installs ${pin} once it has a YouTube folder.`, failed: false };
  return { text: `Installs ${pin} once no download is running. ${now}`, failed: false };
}

export default function YoutubeSettingsPage() {
  const queryClient = useQueryClient();
  const setup = useQuery({
    queryKey: ['youtube', 'setup'],
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/youtube/setup', { signal });
      if (!res.ok) throw new Error('Could not load YouTube setup');
      return (await res.json()) as Setup;
    },
    refetchInterval: 15_000,
  });
  const data = setup.data;

  const settings = useQuery({
    queryKey: ['youtube', 'settings'],
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/youtube/settings', { signal });
      if (!res.ok) throw new Error('Could not load the settings');
      return (await res.json()) as Settings;
    },
  });
  const worker = useQuery({
    queryKey: ['youtube', 'worker'],
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/youtube/worker', { signal });
      if (!res.ok) throw new Error('Could not load the worker');
      return (await res.json()) as Worker;
    },
    refetchInterval: 15_000,
  });
  const save = useMutation({
    mutationFn: async (patch: Partial<Settings>) => {
      const res = await fetch('/api/youtube/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Could not save');
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['youtube', 'settings'] }),
    onError: (error) => toast.error(error.message),
  });

  const savePin = async (value: string) => {
    const pinnedYtdlp = value.trim() || null;
    if (pinnedYtdlp === (settings.data?.pinnedYtdlp ?? null)) return true;
    return save.mutateAsync({ pinnedYtdlp }).then(() => true, () => false);
  };
  const pin = settings.data ? pinStatus(settings.data.pinnedYtdlp, worker.data, data?.library.mounted ?? true) : null;

  return (
    <div className="animate-content-in">
      <div className="px-1 pb-2 pt-1">
        <Link href="/settings" className="-ml-1 inline-flex min-h-[44px] items-center gap-1 px-1 text-sm text-primary">
          <ChevronLeft className="h-5 w-5" />
          Settings
        </Link>
      </div>
      <div className="mb-4 px-4">
        <h1 className="text-2xl font-semibold">YouTube</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">Follow channels, and save videos to watch in Jellyfin.</p>
      </div>

      {setup.isError && <ErrorState message="Couldn't load YouTube setup" onRetry={() => void setup.refetch()} />}
      {data && (
        <GroupedSection title="Setup" footer={data.apiKey ? `Used today: ${data.quota.used.toLocaleString()} of ${data.quota.limit.toLocaleString()} API units, ${data.quota.searches} of ${data.quota.searchLimit} searches` : undefined}>
          <SetupRow label="API key" done={data.apiKey} detail="Add a free key below. Helprr uses it to find new videos." />
          <SetupRow
            label="Worker"
            done={data.worker.online && data.worker.supportsYoutube}
            detail={data.worker.online ? 'Update the worker to a version that supports YouTube.' : 'Start the worker: add youtube to COMPOSE_PROFILES, then run update.sh.'}
          />
          <SetupRow label="Library folder" done={data.library.mounted} detail="Set YOUTUBE_LIBRARY_HOST_PATH to a folder for these videos, then restart the worker." />
          <SetupRow label="Jellyfin library" done={data.library.jellyfinLibrary} detail="Create it below, so Jellyfin and your players can see the videos." />
          <Link href="/settings/youtube/account" className="block active:bg-foreground/5">
            <SetupRow label="Age-restricted videos" optional done={data.account} detail="Add a spare Google account to save these. Everything else works without one." />
          </Link>
          <SetupRow label="Automatic cleanup" optional done={data.cleanup} detail="Turn this on to clear videos a few days after you watch them." />
        </GroupedSection>
      )}
      <YoutubeConnectionCard defaultExpanded={data ? !data.apiKey : false} key={data ? String(data.apiKey) : 'loading'} />
      <JellyfinLibrarySection platform="youtube" defaultName="YouTube" />
      <CleanupSection />
      {settings.data && (
        <GroupedSection
          title="Automatic downloads"
          footer={settings.data.autoDownloadEnabled ? 'On: channels download by their rules' : 'Off: nothing downloads by itself, whatever the rules say'}
        >
          <SwitchRow
            label="Auto-download"
            checked={settings.data.autoDownloadEnabled}
            disabled={save.isPending}
            onCheckedChange={(autoDownloadEnabled) => save.mutate({ autoDownloadEnabled })}
          />
          <Link href="/settings/youtube/rules" className="grouped-row gap-3 active:bg-foreground/5">
            <span className="text-sm">Global rules</span>
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          </Link>
        </GroupedSection>
      )}
      {settings.data && (
        <GroupedSection
          title="Tool version"
          footer="Empty follows the tested version and updates. A pin stays until you clear it. Until then the Update button and automatic updates do not change YouTube's yt-dlp"
        >
          <VersionRow label="yt-dlp" defaultValue={settings.data.pinnedYtdlp ?? undefined} onCommit={savePin} />
          {pin && <p role="status" className={cn('px-4 py-3 text-sm', pin.failed ? 'text-amber-400 light:text-amber-700' : 'text-muted-foreground')}>{pin.text}</p>}
        </GroupedSection>
      )}
    </div>
  );
}
