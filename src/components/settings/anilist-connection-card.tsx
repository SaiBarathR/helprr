'use client';

import { fetchAnilistViewer } from '@/lib/anilist-viewer';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ApiError } from '@/lib/query-fetch';
import { usePathname, useSearchParams } from 'next/navigation';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { FadeInImage } from '@/components/media/fade-in-image';
import { Sparkles, Loader2, ChevronRight, ExternalLink, AlertTriangle, Check, Unplug } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { QuickContextMenu } from '@/components/ui/quick-context-menu';
import { toast } from 'sonner';

interface ViewerResponse {
  configured: boolean;
  connected: boolean;
  requiresReauth: boolean;
  user?: {
    id: number;
    name: string;
    avatar: string | null;
    siteUrl: string | null;
    scoreFormat: string | null;
  };
}

const REASON_MESSAGES: Record<string, string> = {
  state_mismatch: 'Authorization state mismatch. Try again.',
  denied: 'You declined the AniList authorization.',
  exchange_failed: 'AniList rejected the authorization code. Double-check your client ID and secret.',
  not_configured: 'AniList connection was lost mid-flight. Re-enter credentials.',
  missing_code: 'AniList did not return an authorization code.',
  viewer_unavailable: 'Connected to AniList, but profile details could not be fetched yet.',
};

const subscribeToNothing = () => () => {};
const browserRedirectUri = () => `${window.location.origin}/api/services/anilist/callback`;

export function AnilistConnectionCard() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [expanded, setExpanded] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  // Field-level validation (set by Connect, cleared per-field on change).
  const [fieldErrors, setFieldErrors] = useState<{ clientId?: string; clientSecret?: string }>({});
  // The origin is known only in the browser: empty while server rendering.
  const redirectUri = useSyncExternalStore(subscribeToNothing, browserRedirectUri, () => '');

  const viewerQuery = useQuery({
    queryKey: ['anilist', 'viewer'],
    queryFn: ({ signal }) => fetchAnilistViewer<ViewerResponse>(signal),
  });
  const viewer = viewerQuery.data ?? null;
  const loading = viewerQuery.isLoading;
  const adminsOnly = viewerQuery.error instanceof ApiError && viewerQuery.error.status === 403;
  const { refetch: refetchViewer } = viewerQuery;
  const reload = useCallback(() => {
    void refetchViewer();
  }, [refetchViewer]);

  // Surface OAuth callback result, but only fire the toast once per status
  const status = searchParams.get('anilist');
  const reason = searchParams.get('reason');
  // The result handled last, so a re-run before the URL is cleaned (a new
  // router or search-params identity) does not toast and reload again.
  const handledResult = useRef<string | null>(null);
  useEffect(() => {
    if (!status) {
      handledResult.current = null;
      return;
    }
    const result = `${status}:${reason ?? ''}`;
    if (handledResult.current === result) return;
    handledResult.current = result;
    if (status === 'connected') {
      toast.success('Connected to AniList', {
        icon: <Check className="h-4 w-4 text-green-500" />,
      });
      void reload();
    } else if (status === 'error') {
      const message = reason && REASON_MESSAGES[reason] ? REASON_MESSAGES[reason] : 'AniList connection failed';
      toast.error(message, { icon: <AlertTriangle className="h-4 w-4 text-red-500" /> });
    }
    const params = new URLSearchParams(searchParams.toString());
    params.delete('anilist');
    params.delete('reason');
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [status, reason, searchParams, pathname, router, reload]);

  const isConnected = !!viewer?.connected;
  const isConfigured = !!viewer?.configured;
  const requiresReauth = !!viewer?.requiresReauth;

  const statusLabel = useMemo(() => {
    if (loading) return 'Loading…';
    // Someone else given the Instances page may connect the account, but not see whose it is.
    if (adminsOnly) return 'Only admins see the status';
    if (isConnected && viewer?.user) return viewer.user.name;
    if (requiresReauth) return 'Reconnect required';
    if (isConfigured) return 'Configured';
    return 'Not connected';
  }, [loading, adminsOnly, isConnected, requiresReauth, isConfigured, viewer]);

  const connectMutation = useMutation({
    mutationFn: async (body: { clientId: string; clientSecret: string }) => {
      const res = await fetch('/api/services/anilist/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.authorizeUrl) {
        throw new ApiError(res.status, data?.error || 'Failed to start AniList authorization');
      }
      return data as { authorizeUrl: string };
    },
    onSuccess: (data) => {
      window.location.href = data.authorizeUrl;
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) return;
      toast.error(err instanceof Error ? err.message : 'Failed to start AniList authorization');
    },
  });
  const submitting = connectMutation.isPending;

  function handleConnect() {
    const errors: { clientId?: string; clientSecret?: string } = {};
    if (!clientId.trim()) errors.clientId = 'Client ID is required';
    if (!clientSecret.trim()) errors.clientSecret = 'Client Secret is required';
    setFieldErrors(errors);
    if (errors.clientId || errors.clientSecret) {
      document.getElementById(errors.clientId ? 'anilist-client-id' : 'anilist-client-secret')?.focus();
      return;
    }
    connectMutation.mutate({ clientId: clientId.trim(), clientSecret: clientSecret.trim() });
  }

  const disconnectMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch('/api/services/anilist/disconnect', { method: 'POST' });
      if (!res.ok) throw new ApiError(res.status, 'Failed to disconnect');
    },
    onSuccess: () => {
      setClientId('');
      setClientSecret('');
      toast.success('AniList disconnected');
      reload();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) return;
      toast.error('Failed to disconnect');
    },
  });
  const disconnecting = disconnectMutation.isPending;

  function handleDisconnect() {
    disconnectMutation.mutate();
  }

  return (
    <div className="grouped-section mb-6">
      <div className="grouped-section-title">AniList Account</div>
      <div className="grouped-section-content">
        <QuickContextMenu
          label="AniList account actions"
          actions={isConnected && viewer?.user ? [
            {
              id: 'toggle-details',
              label: expanded ? 'Hide account details' : 'Show account details',
              icon: <ChevronRight className={expanded ? 'rotate-90' : undefined} />,
              onSelect: () => setExpanded((prev) => !prev),
            },
            ...(viewer.user.siteUrl ? [{
              id: 'profile',
              label: 'View profile on AniList',
              icon: <ExternalLink />,
              href: viewer.user.siteUrl,
              external: true,
            }] : []),
            {
              id: 'disconnect',
              label: 'Disconnect AniList',
              icon: <Unplug />,
              destructive: true,
              pending: disconnecting,
              onSelect: handleDisconnect,
            },
          ] : []}
        >
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="grouped-row w-full active:bg-foreground/5 transition-colors"
            style={!expanded ? { borderBottom: 'none' } : undefined}
          >
            <div className="flex items-center gap-3 min-w-0">
              {isConnected && viewer?.user?.avatar ? (
                <span className="relative block h-7 w-7 shrink-0 overflow-hidden rounded-full bg-muted">
                  <FadeInImage
                    src={viewer.user.avatar}
                    alt={viewer.user.name}
                    width={28}
                    height={28}
                    className="rounded-full object-cover w-7 h-7"
                    unoptimized
                  />
                </span>
              ) : (
                <span className="flex w-7 h-7 items-center justify-center rounded-full bg-pink-500/15 text-pink-400">
                  <Sparkles className="h-4 w-4" />
                </span>
              )}
              <span className="text-sm font-medium truncate">AniList</span>
            </div>
            <div className="flex items-center gap-2">
              <span className={`text-sm ${isConnected ? 'text-emerald-400 light:text-emerald-700' : requiresReauth ? 'text-amber-400 light:text-amber-700' : 'text-muted-foreground'}`}>
                {statusLabel}
              </span>
              <ChevronRight
                className={`h-4 w-4 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`}
              />
            </div>
          </button>
        </QuickContextMenu>

        {expanded && (
          <div className="px-4 pb-4 pt-2 space-y-3 border-b border-foreground/[0.06] last:border-b-0">
            {isConnected && viewer?.user ? (
              <div className="space-y-3">
                <div className="rounded-lg bg-card/40 border border-border/40 p-3">
                  <p className="text-xs text-muted-foreground mb-1">Signed in as</p>
                  <p className="text-sm font-medium">{viewer.user.name}</p>
                  {viewer.user.siteUrl && (
                    <a
                      href={viewer.user.siteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1 mt-1"
                    >
                      <ExternalLink className="h-3 w-3" />
                      View profile on AniList
                    </a>
                  )}
                </div>
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={handleDisconnect}
                  disabled={disconnecting}
                >
                  {disconnecting ? (
                    <>
                      <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                      Disconnecting…
                    </>
                  ) : (
                    'Disconnect'
                  )}
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                {requiresReauth && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-300 flex items-start gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                    <span>Your AniList session has expired or was revoked. Re-enter your credentials and reconnect.</span>
                  </div>
                )}
                <div className="text-xs text-muted-foreground space-y-1">
                  <p>
                    1. Open{' '}
                    <a
                      href="https://anilist.co/settings/developer"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:text-foreground"
                    >
                      anilist.co/settings/developer
                    </a>{' '}
                    and create a new client.
                  </p>
                  <p>
                    2. Set the <span className="font-mono text-foreground">Redirect URL</span> to:
                  </p>
                  <code className="block rounded border border-border/60 bg-background px-2 py-1 text-[11px] break-all">
                    {redirectUri || 'http://localhost:3050/api/services/anilist/callback'}
                  </code>
                  <p>3. Copy the Client ID and Client Secret AniList shows you below.</p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="anilist-client-id" className="text-xs text-muted-foreground">Client ID</Label>
                  <Input
                    id="anilist-client-id"
                    placeholder="e.g. 12345"
                    value={clientId}
                    onChange={(e) => {
                      setClientId(e.target.value);
                      setFieldErrors((prev) => (prev.clientId ? { ...prev, clientId: undefined } : prev));
                    }}
                    className="h-10"
                    aria-invalid={fieldErrors.clientId ? true : undefined}
                    aria-describedby={fieldErrors.clientId ? 'anilist-client-id-error' : undefined}
                  />
                  {fieldErrors.clientId && (
                    <p id="anilist-client-id-error" role="alert" className="text-xs text-destructive">
                      {fieldErrors.clientId}
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="anilist-client-secret" className="text-xs text-muted-foreground">Client Secret</Label>
                  <Input
                    id="anilist-client-secret"
                    type="password"
                    placeholder="Paste secret"
                    value={clientSecret}
                    onChange={(e) => {
                      setClientSecret(e.target.value);
                      setFieldErrors((prev) => (prev.clientSecret ? { ...prev, clientSecret: undefined } : prev));
                    }}
                    className="h-10"
                    aria-invalid={fieldErrors.clientSecret ? true : undefined}
                    aria-describedby={fieldErrors.clientSecret ? 'anilist-client-secret-error' : undefined}
                  />
                  {fieldErrors.clientSecret && (
                    <p id="anilist-client-secret-error" role="alert" className="text-xs text-destructive">
                      {fieldErrors.clientSecret}
                    </p>
                  )}
                </div>

                <div className="flex gap-2 pt-1">
                  <Button
                    className="flex-1"
                    onClick={handleConnect}
                    disabled={submitting}
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                        Redirecting…
                      </>
                    ) : (
                      <>
                        <Sparkles className="mr-2 h-3.5 w-3.5" />
                        {requiresReauth ? 'Reconnect' : 'Connect to AniList'}
                      </>
                    )}
                  </Button>
                  {isConfigured && (
                    <Button
                      variant="outline"
                      onClick={handleDisconnect}
                      disabled={disconnecting}
                    >
                      {disconnecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label="Removing" /> : 'Remove'}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
