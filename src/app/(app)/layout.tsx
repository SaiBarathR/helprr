import { Sidebar } from '@/components/layout/sidebar';
import { AppShell } from '@/components/layout/app-shell';
import { SkipLink } from '@/components/layout/skip-link';
import { CommandPalette } from '@/components/search/command-palette';
import { WhatsNewOnUpdate } from '@/components/whats-new/whats-new-dialog';
import { StandaloneLaunchRedirect } from '@/components/layout/standalone-launch-redirect';
import { PageCacheWarmup } from '@/components/page-cache-warmup';
import { DiscoverLayoutHydrator } from '@/components/discover-layout-hydrator';
import { AccessRefresh } from '@/components/access-refresh';
import { PermissionProvider, type MePayload } from '@/components/permission-provider';
import { QueryProvider } from '@/components/query-provider';
import { BadgeProvider } from '@/components/layout/badge-provider';
import { RequestedMediaProvider } from '@/components/seerr/requested-media-provider';
import { WatchStatusProvider } from '@/components/jellyfin/watch-status-provider';
import { JellyfinStreamingRoot } from '@/components/jellyfin-streaming/streaming-root';
import { ImageCacheGenerationInit } from '@/components/image-cache-generation-init';
import { DateFormatInit } from '@/components/date-format-init';
import { getCurrentUser } from '@/lib/auth';
import { redirectToSignIn } from '@/lib/page-guard';
import { effectiveCapabilities } from '@/lib/permissions';
import { readJellyfinToken } from '@/lib/jellyfin-token';
import { getAppShellServiceFlags } from '@/lib/app-shell-services';
import { setImageCacheGeneration } from '@/lib/image';
import { getCacheGeneration } from '@/lib/cache/state';
import { NavigationProvider } from '@/components/layout/navigation-provider';
import { isDemo } from '@/lib/demo';
import { prisma } from '@/lib/db';
import { parseDateFormat, parseTimeFormat, type DateTimePrefs } from '@/lib/date-format';

// Revocation is enforced server-side here (getSession() hits the DB on every
// invocation). Force-dynamic guarantees this layout re-runs on every request
// instead of being served from Next.js's full-route cache, so a session
// revoked from another device takes effect on the very next navigation.
export const dynamic = 'force-dynamic';

async function readDateTimePrefs(userId: string): Promise<DateTimePrefs> {
  const settings = await prisma.userSettings.findUnique({
    where: { userId },
    select: { timeFormat: true, dateFormat: true },
  });
  return {
    timeFormat: parseTimeFormat(settings?.timeFormat),
    dateFormat: parseDateFormat(settings?.dateFormat),
  };
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // The request proxy only checks the JWT signature/sid claim; it stays off
  // the DB, so it can't confirm the Session row hasn't been revoked (or the
  // user disabled). Resolve the user here (node runtime) so revocation/disable take
  // effect for SSR navs, and so the permission provider is seeded server-side.
  // Independent of each other, so resolve in parallel to keep one DB round-trip
  // off the critical path of every authenticated navigation.
  const [{ user: signedIn, dateTimePrefs }, serviceFlags, imageCacheGeneration] = await Promise.all([
    getCurrentUser().then(async (u) => ({ user: u, dateTimePrefs: u ? await readDateTimePrefs(u.id) : null })),
    getAppShellServiceFlags(),
    getCacheGeneration(),
  ]);
  const user = signedIn ?? await redirectToSignIn();

  // Seed the server bundle's token so SSR-rendered image URLs (in this and
  // descendant server/client components) carry ?v=<generation>.
  setImageCacheGeneration(imageCacheGeneration);

  // Admins fall back to the connection's configured user, so "configured" ⇒
  // "linked" for them; members need their own jellyfinUserId.
  const jellyfinLinked = serviceFlags.jellyfinConfigured
    && (user.role === 'admin' || Boolean(user.jellyfinUserId));

  const me: MePayload = {
    id: user.id,
    name: user.displayName,
    username: user.username,
    role: user.role,
    template: user.template,
    capabilities: effectiveCapabilities(user),
    seerrConfigured: serviceFlags.seerrConfigured,
    tmdbConfigured: serviceFlags.tmdbConfigured,
    seerrUserId: user.seerrUserId,
    jellyfinLinked,
    jellyfinConfigured: serviceFlags.jellyfinConfigured,
    twitchConfigured: serviceFlags.twitchConfigured,
    youtubeConfigured: serviceFlags.youtubeConfigured,
    jellyfinConnected: Boolean(readJellyfinToken(user)),
    hasLocalPassword: Boolean(user.passwordHash),
    customHeadersEnabled: process.env.HELPRR_CUSTOM_HEADERS === 'true',
  };

  return (
    <QueryProvider>
      <NavigationProvider>
      <PermissionProvider value={me}>
        <AccessRefresh />
        <ImageCacheGenerationInit value={imageCacheGeneration} />
        {dateTimePrefs && <DateFormatInit value={dateTimePrefs} />}
        <RequestedMediaProvider>
          <WatchStatusProvider>
            <JellyfinStreamingRoot>
              <BadgeProvider>
            <div className="flex min-h-screen bg-background">
              {/* Must stay the first focusable element, ahead of the sidebar. */}
              <SkipLink />
              <StandaloneLaunchRedirect />
              <PageCacheWarmup />
              <DiscoverLayoutHydrator />
              <CommandPalette />
              <WhatsNewOnUpdate />
              <Sidebar />
              <AppShell demo={isDemo()}>{children}</AppShell>
            </div>
              </BadgeProvider>
            </JellyfinStreamingRoot>
          </WatchStatusProvider>
        </RequestedMediaProvider>
      </PermissionProvider>
      </NavigationProvider>
    </QueryProvider>
  );
}
