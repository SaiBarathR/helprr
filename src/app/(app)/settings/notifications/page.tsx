'use client';

import { useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import Link from '@/components/ui/app-link';
import { Bell, BellOff, ChevronLeft, ChevronRight, Loader2, Send, Smartphone } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { GroupedSection } from '@/components/settings/grouped-section';
import { Switch } from '@/components/ui/switch';
import { hourLabel } from '@/lib/format';
import { useAppSettings } from '@/lib/hooks/use-app-settings';
import { useLeaveConfirm, useUnsavedChangesGuard } from '@/lib/hooks/use-unsaved-changes-guard';
import { usePushNotifications } from '@/hooks/use-push-notifications';
import { EventTypePrefs } from '@/components/notifications/event-type-prefs';
import { QuietHoursSection } from '@/components/notifications/quiet-hours-section';
import { DiskLowSpaceAlerts } from '@/components/settings/disk-low-space-alerts';
import { useCan, useMe } from '@/components/permission-provider';
import { jsonFetcher } from '@/lib/query-fetch';
import { isIosDevice, pushUnavailableReason } from '@/lib/push-availability';
import { DEFAULT_SERVICE_DOWN_ALERT_DELAY_SECS } from '@/lib/service-down-alert-delay';

const TIMING_OPTIONS = [
  { value: 'before_air', label: 'Before air time' },
  { value: 'daily_digest', label: 'Daily digest' },
];

const DIGEST_MODE_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
];

const DAY_OF_WEEK_OPTIONS = [
  { value: '0', label: 'Sunday' },
  { value: '1', label: 'Monday' },
  { value: '2', label: 'Tuesday' },
  { value: '3', label: 'Wednesday' },
  { value: '4', label: 'Thursday' },
  { value: '5', label: 'Friday' },
  { value: '6', label: 'Saturday' },
];

const NOTIFY_BEFORE_OPTIONS = [
  { value: '0', label: 'At air time' },
  { value: '15', label: '15 minutes' },
  { value: '30', label: '30 minutes' },
  { value: '60', label: '1 hour' },
  { value: '120', label: '2 hours' },
  { value: '360', label: '6 hours' },
  { value: '720', label: '12 hours' },
  { value: '1440', label: '24 hours' },
];

const DOWN_ALERT_DELAY_OPTIONS = [
  { value: '0', label: 'Immediately' },
  { value: '60', label: '1 minute' },
  { value: '120', label: '2 minutes' },
  { value: '300', label: '5 minutes' },
  { value: '600', label: '10 minutes' },
  { value: '900', label: '15 minutes' },
  { value: '1800', label: '30 minutes' },
];

const HISTORY_RETENTION_OPTIONS = [
  { value: '7', label: '7 days' },
  { value: '14', label: '14 days' },
  { value: '30', label: '30 days' },
  { value: '60', label: '60 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '180 days' },
  { value: '365', label: '1 year' },
];

// Facts about this browser that never change within a session (server snapshot: unknown → secure, not iOS).
const emptySubscribe = () => () => {};
const getSecure = () => window.isSecureContext;
const getIos = () => isIosDevice(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
// False while the server render is being hydrated, so no reason shows until the real browser facts are known.
const getHydrated = () => true;

function PushUnavailable({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <GroupedSection>
      <div className="px-4 py-4 flex items-start gap-3">
        {icon}
        <div className="text-sm space-y-1">
          <div className="font-medium">{title}</div>
          <div className="text-xs text-muted-foreground">{children}</div>
        </div>
      </div>
    </GroupedSection>
  );
}

export default function NotificationsSettingsPage() {
  const { settings, loading, update } = useAppSettings();
  // Upcoming-release timing + activity digest write the global AppSettings
  // (admin-only). Members manage only their per-device event toggles above and
  // inherit the household's timing.
  const isAdmin = useMe()?.role === 'admin';
  // Devices, channels, event types and the test all need this server-side.
  // Turning push on or off here and quiet hours don't.
  const canManage = useCan('settings.notifications');
  // Everything else here saves by itself; the low-space alerts wait for Save.
  const [alertsDirty, setAlertsDirty] = useState(false);
  useUnsavedChangesGuard(alertsDirty);
  const leave = useLeaveConfirm(alertsDirty, '/settings');
  const {
    isSupported,
    isSubscribed,
    isStandalone,
    subscribe,
    unsubscribe,
    loading: pushLoading,
    error: pushError,
    subscriptionEndpoint,
  } = usePushNotifications();
  const [testing, setTesting] = useState(false);
  const secure = useSyncExternalStore(emptySubscribe, getSecure, () => true);
  const ios = useSyncExternalStore(emptySubscribe, getIos, () => false);
  const hydrated = useSyncExternalStore(emptySubscribe, getHydrated, () => false);
  const unavailable = hydrated
    ? pushUnavailableReason({ secure, supported: isSupported, ios, standalone: isStandalone })
    : null;
  // Only worth asking once the browser itself can do push.
  const { data: serverPush } = useQuery({
    queryKey: ['push', 'public-key'],
    queryFn: jsonFetcher<{ publicKey: string | null; configured?: boolean; missing?: string[] }>('/api/push/public-key'),
    enabled: hydrated && unavailable === null,
    staleTime: 5 * 60_000,
  });
  // Unknown (loading, or the check failed) counts as configured, so the normal page shows.
  const serverConfigured = serverPush ? (serverPush.configured ?? Boolean(serverPush.publicKey)) : true;
  const canEnable = isSupported && serverConfigured;

  const mode = settings?.upcomingNotifyMode ?? 'before_air';
  const digestMode = settings?.activityDigestMode ?? 'off';

  async function handleSubscribe() {
    const result = await subscribe();
    if (result.success) toast.success('Push notifications enabled');
    else toast.error(result.error || 'Could not enable push notifications');
  }

  async function handleUnsubscribe() {
    const result = await unsubscribe();
    if (result.success) toast.success('Push notifications disabled');
    else toast.error(result.error || 'Could not disable push notifications');
  }

  async function handleSendTest() {
    setTesting(true);
    try {
      const res = await fetch('/api/notifications/test', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { sent?: number };
      const count = data.sent ?? 0;
      if (count > 0) toast.success(`Test sent to ${count} device${count === 1 ? '' : 's'}`);
      else toast.error('No devices received the test — check the logs.');
    } catch (err) {
      console.error('send test failed', err);
      toast.error('Test notification failed');
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="animate-content-in pb-12">
      <div className="px-1 pt-1 pb-2">
        {/* Guarded: unsaved low-space alerts confirm before discarding. */}
        <button
          type="button"
          onClick={leave.leave}
          className="inline-flex items-center gap-1 text-sm text-primary -ml-1 min-h-[44px] px-1"
        >
          <ChevronLeft className="h-5 w-5" />
          Settings
        </button>
      </div>

      <div className="px-4 mb-4">
        <h1 className="text-2xl font-semibold">Notifications</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Push, event types, devices, and upcoming-release alerts.
        </p>
      </div>

      {unavailable === 'insecure' && (
        <PushUnavailable icon={<BellOff className="h-5 w-5 text-orange-400 mt-0.5 shrink-0" />} title="Push needs HTTPS">
          You are on {window.location.origin}. Browsers only allow
          notifications on an https:// address. Put Helprr behind HTTPS, for example with Tailscale Serve, Cloudflare
          Tunnel or a reverse proxy, then open it at that address.
        </PushUnavailable>
      )}

      {unavailable === 'ios-not-installed' && (
        <PushUnavailable icon={<Smartphone className="h-5 w-5 text-orange-400 mt-0.5 shrink-0" />} title="Add Helprr to your Home Screen first">
          On iPhone and iPad, notifications only work in the installed app (iOS 16.4 or later). Tap the Share
          button, then &ldquo;Add to Home Screen&rdquo;, and open Helprr from there.
        </PushUnavailable>
      )}

      {unavailable === 'unsupported' && (
        <GroupedSection>
          <div className="px-4 py-6 text-center text-sm text-muted-foreground">
            <BellOff className="h-6 w-6 mx-auto mb-2 opacity-60" />
            Push notifications are not supported in this browser.
          </div>
        </GroupedSection>
      )}

      {hydrated && unavailable === null && !serverConfigured && (
        <PushUnavailable icon={<BellOff className="h-5 w-5 text-orange-400 mt-0.5 shrink-0" />} title="Push is not set up on this server">
          {isAdmin ? (
            <>
              Helprr is missing {(serverPush?.missing ?? ['its push keys']).join(', ')}. Leave VAPID_PUBLIC_KEY,
              VAPID_PRIVATE_KEY and VAPID_SUBJECT all out of .env (with the current docker-compose.yml Helprr then makes
              its own keys), or set all three; then run <code>docker compose up -d</code>.
            </>
          ) : (
            'Ask your Helprr admin to turn on push notifications for this server.'
          )}
        </PushUnavailable>
      )}

      {canEnable && !isStandalone && (
        <GroupedSection>
          <div className="px-4 py-4 flex items-start gap-3">
            <Smartphone className="h-5 w-5 text-orange-400 mt-0.5 shrink-0" />
            <div className="text-sm space-y-1">
              <div className="font-medium">Install Helprr as a PWA for best results</div>
              <div className="text-xs text-muted-foreground">
                On iOS: tap the share button in Safari, then &ldquo;Add to Home Screen&rdquo;.
                You can still enable notifications in the browser.
              </div>
            </div>
          </div>
        </GroupedSection>
      )}

      {pushError && (
        <GroupedSection>
          <div className="px-4 py-3 text-sm text-red-400 light:text-red-700">{pushError}</div>
        </GroupedSection>
      )}

      {canEnable && (
        <GroupedSection title="This device" footer={canManage ? 'Per-device — preferences below apply to this browser/PWA only' : undefined}>
          {!isSubscribed ? (
            <div className="px-4 py-4 space-y-3">
              <div className="flex items-start gap-3">
                <Bell className="h-5 w-5 text-primary mt-0.5 shrink-0" />
                <div className="text-sm space-y-1">
                  <div className="font-medium">Push is off on this device</div>
                  <div className="text-xs text-muted-foreground">
                    Get notified about downloads, imports, and upcoming releases.
                  </div>
                </div>
              </div>
              <Button onClick={handleSubscribe} disabled={pushLoading} className="w-full h-9">
                {pushLoading ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Bell className="mr-2 h-4 w-4" />
                )}
                Enable on this device
              </Button>
            </div>
          ) : (
            <div className="px-4 py-3 flex flex-col sm:flex-row gap-2">
              {canManage && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleSendTest}
                  disabled={testing}
                  className="w-full sm:flex-1 sm:min-w-[140px] h-9"
                >
                  {testing ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="mr-2 h-4 w-4" />
                  )}
                  Send test
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={handleUnsubscribe}
                disabled={pushLoading}
                className="w-full sm:flex-1 sm:min-w-[140px] h-9 text-destructive hover:text-destructive"
              >
                <BellOff className="mr-2 h-4 w-4" />
                Disable on this device
              </Button>
            </div>
          )}
        </GroupedSection>
      )}

      <GroupedSection>
        <Link
          href="/settings/notifications/check"
          onNavigate={leave.onNavigate('/settings/notifications/check')}
          className="grouped-row hover:bg-foreground/[0.03] active:bg-foreground/5 transition-colors"
        >
          <div className="text-sm font-medium">Check push setup</div>
          <div className="flex items-center gap-2 shrink-0 text-xs text-muted-foreground">
            {/* Also used while push is on: it sends a test notification too. */}
            <span>Test and troubleshoot</span>
            <ChevronRight className="h-4 w-4" />
          </div>
        </Link>
        {canManage && (
          <>
            <Link
              href="/settings/notifications/devices"
              onNavigate={leave.onNavigate('/settings/notifications/devices')}
              className="grouped-row hover:bg-foreground/[0.03] active:bg-foreground/5 transition-colors"
            >
              <div className="text-sm font-medium">Devices</div>
              <div className="flex items-center gap-2 shrink-0 text-xs text-muted-foreground">
                <span>Manage and revoke</span>
                <ChevronRight className="h-4 w-4" />
              </div>
            </Link>
            <Link
              href="/settings/notifications/channels"
              onNavigate={leave.onNavigate('/settings/notifications/channels')}
              className="grouped-row hover:bg-foreground/[0.03] active:bg-foreground/5 transition-colors"
            >
              <div className="text-sm font-medium">Other channels</div>
              <div className="flex items-center gap-2 shrink-0 text-xs text-muted-foreground">
                <span>ntfy, webhook, email</span>
                <ChevronRight className="h-4 w-4" />
              </div>
            </Link>
          </>
        )}
      </GroupedSection>

      {canManage && isSupported && isSubscribed && subscriptionEndpoint && (
        <EventTypePrefs subscriptionEndpoint={subscriptionEndpoint} />
      )}

      <QuietHoursSection />

      {isAdmin && <DiskLowSpaceAlerts onDirtyChange={setAlertsDirty} />}

      {isAdmin && (
      <GroupedSection title="Upcoming releases" footer="Synced across devices">
        <div className="grouped-row">
          <span className="text-sm">Timing</span>
          <Select
            value={mode}
            onValueChange={(v) =>
              void update({ upcomingNotifyMode: v as 'before_air' | 'daily_digest' })
            }
            disabled={loading}
          >
            <SelectTrigger aria-label="Timing" className="w-auto h-auto border-0 bg-transparent px-2 py-1 gap-1 text-sm text-muted-foreground shadow-none focus:ring-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TIMING_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {mode === 'before_air' && (
          <div className="grouped-row">
            <span className="text-sm">Notify before</span>
            <Select
              value={String(settings?.upcomingNotifyBeforeMins ?? 60)}
              onValueChange={(v) => void update({ upcomingNotifyBeforeMins: parseInt(v, 10) })}
              disabled={loading}
            >
              <SelectTrigger aria-label="Notify before" className="w-auto h-auto border-0 bg-transparent px-2 py-1 gap-1 text-sm text-muted-foreground shadow-none focus:ring-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {NOTIFY_BEFORE_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {mode === 'daily_digest' && (
          <div className="grouped-row">
            <span className="text-sm">Digest time</span>
            <Select
              value={String(settings?.upcomingDailyNotifyHour ?? 9)}
              onValueChange={(v) => void update({ upcomingDailyNotifyHour: parseInt(v, 10) })}
              disabled={loading}
            >
              <SelectTrigger aria-label="Digest time" className="w-auto h-auto border-0 bg-transparent px-2 py-1 gap-1 text-sm text-muted-foreground shadow-none focus:ring-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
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
        )}
      </GroupedSection>
      )}

      {isAdmin && (
      <GroupedSection
        title="Activity digest"
        footer="A summary of imports, failures, and releases — sent once at the configured time."
      >
        <div className="grouped-row">
          <span className="text-sm">Frequency</span>
          <Select
            value={digestMode}
            onValueChange={(v) =>
              void update({ activityDigestMode: v as 'off' | 'daily' | 'weekly' })
            }
            disabled={loading}
          >
            <SelectTrigger aria-label="Frequency" className="w-auto h-auto border-0 bg-transparent px-2 py-1 gap-1 text-sm text-muted-foreground shadow-none focus:ring-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DIGEST_MODE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {(digestMode === 'daily' || digestMode === 'weekly') && (
          <div className="grouped-row">
            <span className="text-sm">Send at</span>
            <Select
              value={String(settings?.activityDigestHour ?? 8)}
              onValueChange={(v) => void update({ activityDigestHour: parseInt(v, 10) })}
              disabled={loading}
            >
              <SelectTrigger aria-label="Send at" className="w-auto h-auto border-0 bg-transparent px-2 py-1 gap-1 text-sm text-muted-foreground shadow-none focus:ring-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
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
        )}

        {digestMode === 'weekly' && (
          <div className="grouped-row">
            <span className="text-sm">Day</span>
            <Select
              value={String(settings?.activityDigestDayOfWeek ?? 1)}
              onValueChange={(v) => void update({ activityDigestDayOfWeek: parseInt(v, 10) })}
              disabled={loading}
            >
              <SelectTrigger aria-label="Day" className="w-auto h-auto border-0 bg-transparent px-2 py-1 gap-1 text-sm text-muted-foreground shadow-none focus:ring-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DAY_OF_WEEK_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </GroupedSection>
      )}

      {isAdmin && (
      <GroupedSection
        title="Notification grouping"
        footer="When a burst of the same event lands at once — like a season pack grabbing every episode — send one grouped notification instead of dozens. Tap it to see every item."
      >
        <div className="grouped-row items-start">
          <div className="min-w-0 flex-1 pr-3">
            <div className="text-sm font-medium">Group bursts of notifications</div>
            <div className="text-xs text-muted-foreground mt-0.5">
              Collapses 3 or more same-type events for one service in a single poll cycle.
            </div>
          </div>
          <Switch
            checked={settings?.notificationGroupingEnabled ?? true}
            onCheckedChange={(v) => void update({ notificationGroupingEnabled: v })}
            disabled={loading}
            aria-label="Group bursts of notifications"
          />
        </div>
      </GroupedSection>
      )}

      {isAdmin && (
      <GroupedSection
        title="Service outages"
        footer="How long a service must stay unreachable before the down alert. Shorter blips, like a router or internet hiccup, send nothing, and a back-online alert only follows a down alert."
      >
        <div className="grouped-row">
          <span className="text-sm">Alert after</span>
          <Select
            value={String(settings?.serviceDownAlertDelaySecs ?? DEFAULT_SERVICE_DOWN_ALERT_DELAY_SECS)}
            onValueChange={(v) => void update({ serviceDownAlertDelaySecs: parseInt(v, 10) })}
            disabled={loading}
          >
            <SelectTrigger aria-label="Alert after" className="w-auto h-auto border-0 bg-transparent px-2 py-1 gap-1 text-sm text-muted-foreground shadow-none focus:ring-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DOWN_ALERT_DELAY_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </GroupedSection>
      )}

      {isAdmin && (
      <GroupedSection
        title="Notification history"
        footer="In-app notification records older than this are pruned automatically each day."
      >
        <div className="grouped-row">
          <span className="text-sm">Keep history for</span>
          <Select
            value={String(settings?.notificationHistoryRetentionDays ?? 90)}
            onValueChange={(v) => void update({ notificationHistoryRetentionDays: parseInt(v, 10) })}
            disabled={loading}
          >
            <SelectTrigger aria-label="Keep history for" className="w-auto h-auto border-0 bg-transparent px-2 py-1 gap-1 text-sm text-muted-foreground shadow-none focus:ring-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HISTORY_RETENTION_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </GroupedSection>
      )}

      <ConfirmDialog
        {...leave.dialog}
        title="Discard unsaved changes?"
        description="Your low-space alert edits haven't been saved. Leaving now will discard them."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        destructive
      />
    </div>
  );
}
