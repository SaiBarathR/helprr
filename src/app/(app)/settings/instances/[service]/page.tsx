'use client';

import { useEffect, useRef, useState, use } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, jsonFetcher } from '@/lib/query-fetch';
import { handleAuthError } from '@/lib/query-client';
import Link from '@/components/ui/app-link';
import { notFound, useSearchParams } from 'next/navigation';
import { isScanAddress } from '@/lib/app-scan-targets';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { toast } from 'sonner';
import { ChevronLeft, CheckCircle, XCircle, Loader2, Trash2, Plus } from 'lucide-react';
import { useMe } from '@/components/permission-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { GroupedSection } from '@/components/settings/grouped-section';
import { StepUpFields, StepUpRefusal, isStepUpRefusal, useStepUp } from '@/components/settings/step-up-fields';
import { findServiceBySlug, keyRefusedLabel, type ServiceConfigType } from '@/lib/settings/service-config';
import { invalidateExternalUrls } from '@/lib/hooks/use-external-urls';
import { invalidateInstances } from '@/lib/query-invalidation';
import { queryKeys } from '@/lib/query-keys';
import { isTroubleshootingSection, troubleshootingUrl, WHICH_ADDRESS_URL } from '@/lib/docs-links';
import { normalizeServiceUrl, servicePageUrl, withDefaultScheme } from '@/lib/service-url';
import {
  deleteServiceConnection,
  setServiceConnectionDefault,
} from '@/lib/service-connection-actions';
import {
  MAX_HEADERS,
  connectionFormErrors,
  type FieldKey,
  type HeaderRow,
} from './connection-form';

interface JellyfinUserOption {
  id: string;
  name: string;
}

interface ServiceRecord {
  id?: string;
  type?: string;
  label?: string;
  isDefault?: boolean;
  url?: string;
  apiKey?: string;
  username?: string | null;
  externalUrl?: string | null;
  customHeaders?: Record<string, string> | null;
  /** What the app last said about the saved key, when it was asked. */
  keyAnswer?: 'accepted' | 'refused';
}

interface JellyfinApiUser {
  Id: string;
  Name: string;
  Policy?: {
    IsHidden?: boolean;
    IsDisabled?: boolean;
  };
}

function isJellyfinApiUser(value: unknown): value is JellyfinApiUser {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as { Id?: unknown }).Id === 'string' &&
    typeof (value as { Name?: unknown }).Name === 'string'
  );
}

function isJellyfinUserOption(value: unknown): value is JellyfinUserOption {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as { id?: unknown }).id === 'string' &&
    typeof (value as { name?: unknown }).name === 'string'
  );
}

function mapJellyfinUsers(rawUsers: unknown[]): JellyfinUserOption[] {
  const mapped = rawUsers.flatMap((value): JellyfinUserOption[] => {
    if (isJellyfinApiUser(value)) {
      if (value.Policy?.IsHidden || value.Policy?.IsDisabled) return [];
      return [{ id: value.Id, name: value.Name }];
    }
    if (isJellyfinUserOption(value)) {
      return [{ id: value.id, name: value.name }];
    }
    return [];
  });
  const unique = new Map<string, JellyfinUserOption>();
  for (const o of mapped) {
    if (!unique.has(o.id)) unique.set(o.id, o);
  }
  return Array.from(unique.values()).sort((a, b) => a.name.localeCompare(b.name));
}

// crypto.randomUUID() is only defined in secure contexts; a self-hosted install
// on plain http:// would throw. These ids are just React keys, so fall back.
function newRowId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

/** Inline field error, referenced by the input's aria-describedby. */
/** Shown once the URL of a saved connection is edited while a saved secret is still in place. */
function UrlChangeNote({ id, secret }: { id: string; secret: string }) {
  return (
    <p id={id} role="status" className="text-xs text-amber-400 light:text-amber-700">
      The URL has changed, so the saved {secret} will not be used with it. Enter the {secret} again
      before you test or save.
    </p>
  );
}

function KeyHelp({ id, url, help, browsable = true }: {
  id: string;
  url: string;
  help: { where: string; path: string | null; href: string | null };
  /** False for an address only Helprr's container can use (one "Find apps" filled in). */
  browsable?: boolean;
}) {
  const link = help.href ?? (browsable ? servicePageUrl(url, help.path) : null);
  return (
    <p id={id} className="text-xs text-muted-foreground">
      Where to find it: {help.where}.
      {link && (
        <>
          {' '}
          <a href={link} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-2 hover:underline">
            Open
          </a>
        </>
      )}
    </p>
  );
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {message}
    </p>
  );
}

export default function ServiceDetailPage({ params }: { params: Promise<{ service: string }> }) {
  const { service: slug } = use(params);
  const config = findServiceBySlug(slug);
  if (!config) notFound();

  const type: ServiceConfigType = config.type;
  const isQbt = type === 'QBITTORRENT';
  const isJellyfin = type === 'JELLYFIN';

  const searchParams = useSearchParams();
  const router = useRouter();
  const instanceParam = searchParams.get('instance'); // null | "new" | "<id>"
  // An address found by "Find apps on this network": it fills only a new connection's field,
  // and only when the scan itself could have found it, so a crafted link cannot.
  const urlParam = searchParams.get('url');
  const prefillUrl = urlParam && isScanAddress(type, urlParam) ? urlParam : null;
  const isMultiInstance = config.supportsMultiInstance === true;
  const editingId = isMultiInstance && instanceParam && instanceParam !== 'new' ? instanceParam : null;

  const [url, setUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [username, setUsername] = useState('');
  const [externalUrl, setExternalUrl] = useState('');
  const [jellyfinValidated, setJellyfinValidated] = useState<{ userId: string } | null>(null);
  const [jellyfinUsers, setJellyfinUsers] = useState<JellyfinUserOption[]>([]);
  const [configured, setConfigured] = useState(false);
  const [savedHere, setSavedHere] = useState(false);
  const [editingConnId, setEditingConnId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  // Field-level validation (set by Test/Save, cleared per-field on change) so
  // correctable errors mark the offending input instead of only toasting.
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [headerErrors, setHeaderErrors] = useState<Record<string, { name?: string; value?: string }>>({});
  const queryClient = useQueryClient();

  const clearFieldError = (key: FieldKey) =>
    setFieldErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));

  const meForHeaders = useMe();
  // Jellyfin's headers reach the server everyone signs in through, so like its
  // address and key they are an admin's (a member's Jellyfin page has no Save).
  const canEditHeaders =
    meForHeaders?.customHeadersEnabled === true && config.supportsCustomHeaders === true
    && !(isJellyfin && meForHeaders?.role !== 'admin');

  const servicesQuery = useQuery({
    queryKey: ['services'],
    queryFn: jsonFetcher<ServiceRecord[]>('/api/services'),
  });
  const loading = servicesQuery.isLoading;

  // The connection being edited, from the latest query data.
  const existingConn = servicesQuery.data
    ? (isMultiInstance
        ? (editingId ? servicesQuery.data.find((c) => c.id === editingId) : undefined)
        : servicesQuery.data.find((c) => c.type === type))
    : undefined;

  // A saved secret is only reused with the URL it was saved for: the server
  // refuses its mask with any other (see resolveApiKeyForService). So once the
  // URL is edited, a key or header value left as it was will not work, and the
  // form says so up front rather than leaving a failed Test to explain it.
  const urlChanged = Boolean(existingConn) && normalizeServiceUrl(withDefaultScheme(url)) !== normalizeServiceUrl(existingConn?.url ?? '');
  // Compared as the server will see them: trimmed, and for a header name given
  // twice only the last row, which is the one that is sent.
  const savedKeyKept = urlChanged && apiKey.trim() === existingConn?.apiKey;
  const isSavedHeaderValue = (h: HeaderRow) => {
    const name = h.name.trim();
    const value = h.value.trim();
    return Boolean(name && value)
      && existingConn?.customHeaders?.[name] === value
      && headers.findLast((row) => row.name.trim() === name) === h;
  };
  const savedHeadersKept = urlChanged && canEditHeaders && headers.some(isSavedHeaderValue);
  // Adding Jellyfin or changing its address or key is for an admin, with their
  // password (and code): it decides who "Sign in with Jellyfin" signs in.
  const isAdminUser = useMe()?.role === 'admin';
  const stepUp = useStepUp(isJellyfin ? undefined : false);
  const jellyfinGated = isJellyfin && Boolean(servicesQuery.data) && (!existingConn || urlChanged || apiKey.trim() !== existingConn.apiKey);
  const showStepUp = jellyfinGated || stepUp.asked;
  // Jellyfin's external URL builds the "Open in Jellyfin" links, so only an
  // admin sets it (the server refuses a member's change).
  const externalUrlLocked = isJellyfin && !isAdminUser;
  // The same for its address, key and default user: a member sees them, read-only, from the start.
  const jellyfinLocked = isJellyfin && !isAdminUser;
  const secretNoun = isQbt ? 'password' : 'API key';

  // Seed the form from the matching connection. Re-seeds when the edited entity
  // changes — keyed by the full route context (service type + instance param),
  // since client-side navigation between services reuses this component — but
  // not on a background refetch (which would clobber in-progress edits).
  // Always resets to defaults first so no state carries over from the previous
  // service/instance. Guarded during render.
  const seedKey = `${type}:${instanceParam ?? ''}:${prefillUrl ?? ''}`;
  const [seededFor, setSeededFor] = useState<string | null>(null);
  if (servicesQuery.data && seededFor !== seedKey) {
    setSeededFor(seedKey);
    setFieldErrors({});
    setHeaderErrors({});
    setEditingConnId(existingConn?.id ?? null);
    setLabel(existingConn?.label ?? '');
    setIsDefault(existingConn?.isDefault ?? false);
    setUrl(existingConn?.url ?? prefillUrl ?? '');
    setApiKey(existingConn?.apiKey ?? '');
    setUsername(existingConn?.username ?? '');
    setExternalUrl(existingConn?.externalUrl ?? '');
    setConfigured(Boolean(existingConn));
    setSavedHere(false);
    setJellyfinValidated(
      isJellyfin && existingConn?.username ? { userId: existingConn.username } : null
    );
    setHeaders(
      existingConn?.customHeaders
        ? Object.entries(existingConn.customHeaders).map(([name, value]) => ({
            id: newRowId(),
            name,
            value,
          }))
        : []
    );
  }

  // Load the Jellyfin user list for the saved connection (primitive deps so a
  // background refetch with unchanged values doesn't re-fire the fetch).
  const jfUrl = existingConn?.url;
  const jfApiKey = existingConn?.apiKey;
  const jfSavedUser = existingConn?.username;
  useEffect(() => {
    if (!isJellyfin || !jfUrl || !jfApiKey) return;
    void (async () => {
      try {
        const usersRes = await fetch('/api/jellyfin/users');
        if (usersRes.status === 401) {
          handleAuthError(new ApiError(401, 'Session expired'));
          return;
        }
        if (!usersRes.ok) return;
        const usersData = await usersRes.json();
        const rawUsers: unknown[] = Array.isArray((usersData as { users?: unknown }).users)
          ? (usersData as { users: unknown[] }).users
          : [];
        const options = mapJellyfinUsers(rawUsers);
        if (jfSavedUser && !options.some((u) => u.id === jfSavedUser)) {
          options.unshift({ id: jfSavedUser, name: `Saved User (${jfSavedUser})` });
        }
        setJellyfinUsers(options);
      } catch {
        // noop
      }
    })();
  }, [isJellyfin, jfUrl, jfApiKey, jfSavedUser]);

  const refreshConnections = () => {
    void queryClient.invalidateQueries({ queryKey: ['services'], exact: true });
    void queryClient.invalidateQueries({ queryKey: queryKeys.instances() });
  };

  // A new test replaces the last one's answer, which can stay up for 15 seconds.
  const testToast = useRef<string | number | undefined>(undefined);
  const testMutation = useMutation({
    onMutate: () => { if (testToast.current !== undefined) toast.dismiss(testToast.current); },
    mutationFn: async (vars: { url: string; apiKey: string; username: string }) => {
      const res = await fetch('/api/services/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type,
          url: vars.url,
          apiKey: vars.apiKey,
          // So a masked key is unmasked against THIS instance, not the type's default.
          ...(editingId && { instanceId: editingId }),
          ...(isQbt && { username: vars.username || 'admin' }),
          ...(canEditHeaders && { customHeaders: buildHeadersObject() }),
        }),
      });
      // The test endpoint returns 200 with { success } even on a failed probe;
      // only a 401 means the session was revoked → redirect via the global handler.
      if (res.status === 401) throw new ApiError(401, 'Session expired');
      return res.json();
    },
    onSuccess: (data) => {
      if (data.success) {
        if (isJellyfin && data.userId) {
          const rawUsers: unknown[] = Array.isArray(data.users) ? data.users : [];
          const users = mapJellyfinUsers(rawUsers);
          setJellyfinUsers(users);
          const selectedUserId = users.find((u) => u.id === username)?.id
            || users.find((u) => u.id === data.userId)?.id
            || users[0]?.id
            || data.userId;
          if (selectedUserId) {
            setUsername(selectedUserId);
            setJellyfinValidated({ userId: selectedUserId });
          } else {
            setJellyfinValidated({ userId: data.userId });
          }
        }
        toast.success(
          // Versions show without a leading "v" (qBittorrent sends one, the arrs don't).
          `Connection successful${data.version ? ` (${String(data.version).replace(/^v(?=\d)/, '')})` : ''}${data.serverName ? ` - ${data.serverName}` : ''}`,
          { icon: <CheckCircle className="h-4 w-4 text-green-500" /> },
        );
      } else {
        if (isJellyfin) {
          setJellyfinValidated(null);
          setJellyfinUsers([]);
        }
        const help = isTroubleshootingSection(data.help) ? data.help : null;
        testToast.current = toast.error(data.error || 'Connection failed', {
          icon: <XCircle className="h-4 w-4 text-red-500" />,
          // Long enough to read the reason and reach the link.
          ...(help && {
            duration: 15_000,
            action: { label: 'How to fix this', onClick: () => window.open(troubleshootingUrl(help), '_blank', 'noopener,noreferrer') },
          }),
        });
      }
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) return;
      if (isJellyfin) {
        setJellyfinValidated(null);
        setJellyfinUsers([]);
      }
      toast.error('Failed to test connection');
    },
    // The app's answer counts for the saved connection too, when it was tested as it is.
    onSettled: refreshConnections,
  });
  const testing = testMutation.isPending;

  const saveMutation = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      const res = await fetch('/api/services', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        // A refused password or code shows under its fields, not in a toast too.
        if (data && typeof data === 'object' && stepUp.onRefused(data, res.status)) throw new StepUpRefusal(data.error);
        throw new ApiError(res.status, data?.error || 'Failed to save connection');
      }
      return res.json().catch(() => null);
    },
    onSuccess: (saved, body) => {
      stepUp.clear();
      const wasNew = !body.id;
      if (saved?.id) setEditingConnId(saved.id);
      setConfigured(true);
      setSavedHere(true);
      invalidateExternalUrls();
      refreshConnections();
      invalidateInstances(queryClient);
      toast.success('Connection saved');
      if (isMultiInstance && wasNew) {
        router.push('/settings/instances');
      }
    },
    onError: (err) => {
      if (isStepUpRefusal(err) || (err instanceof ApiError && err.status === 401)) return;
      toast.error(err instanceof Error ? err.message : 'Failed to save connection');
    },
  });
  const saving = saveMutation.isPending;

  const externalUrlMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch('/api/services/external-url', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: editingConnId, externalUrl: externalUrl.trim() }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new ApiError(res.status, data?.error || 'Failed to save external URL');
      }
    },
    onSuccess: () => {
      invalidateExternalUrls();
      toast.success('External URL saved');
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) return;
      toast.error(err instanceof Error ? err.message : 'Failed to save external URL');
    },
  });
  const savingExternalUrl = externalUrlMutation.isPending;

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!editingConnId) throw new ApiError(400, 'No instance selected');
      await deleteServiceConnection(editingConnId);
    },
    onSuccess: () => {
      toast.success('Instance removed');
      invalidateExternalUrls();
      invalidateInstances(queryClient);
      router.push('/settings/instances');
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) return;
      toast.error('Failed to remove instance');
    },
  });

  const makeDefaultMutation = useMutation({
    mutationFn: async () => {
      if (!editingConnId) throw new ApiError(400, 'No instance selected');
      await setServiceConnectionDefault(editingConnId);
    },
    onSuccess: () => {
      toast.success('Set as default');
      setIsDefault(true);
      invalidateInstances(queryClient);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) return;
      toast.error('Failed to set default');
    },
  });

  function addHeader() {
    setHeaders((prev) => [...prev, { id: newRowId(), name: '', value: '' }]);
  }
  function patchHeader(id: string, patch: Partial<Omit<HeaderRow, 'id'>>) {
    setHeaders((prev) => prev.map((h) => (h.id === id ? { ...h, ...patch } : h)));
    setHeaderErrors((prev) => (prev[id] ? { ...prev, [id]: {} } : prev));
  }
  function removeHeader(id: string) {
    setHeaders((prev) => prev.filter((h) => h.id !== id));
  }
  // Rows → { name: value } map; drops rows with a blank name (last-wins on dupes).
  function buildHeadersObject(): Record<string, string> {
    const obj: Record<string, string> = {};
    for (const h of headers) {
      const name = h.name.trim();
      if (name) obj[name] = h.value;
    }
    return obj;
  }

  // Shared by Test and Save (headers included in both — Test previously
  // skipped local header validation and surfaced it as a generic connection
  // failure). Sets field/header errors and returns whether the form is valid.
  function validateConnection(forSave: boolean): boolean {
    const { fields: errors, headers: hdrErrors } = connectionFormErrors({
      url,
      apiKey,
      isQbt,
      savedKeyKept,
      isMultiInstance,
      label,
      isJellyfin,
      jellyfinValidated: Boolean(jellyfinValidated),
      username,
      canEditHeaders,
      headers,
      urlChanged,
      isSavedHeaderValue,
    }, forSave);
    setFieldErrors(errors);
    setHeaderErrors(hdrErrors);
    const firstError = (Object.keys(errors) as FieldKey[]).find((k) => errors[k]);
    if (firstError) document.getElementById(`conn-${firstError}`)?.focus();
    return Object.keys(errors).length === 0 && Object.keys(hdrErrors).length === 0;
  }

  // `192.168.1.10:8989` works as typed: add http:// and show it in the field.
  function schemedUrl(): string {
    const schemed = withDefaultScheme(url);
    if (schemed !== url.trim()) setUrl(schemed);
    return schemed;
  }

  function handleTest() {
    if (!validateConnection(false)) return;
    testMutation.mutate({
      url: schemedUrl(),
      apiKey: apiKey.trim(),
      username: username?.trim() ?? '',
    });
  }

  function handleSave() {
    if (!validateConnection(true)) return;
    const trimmedUrl = schemedUrl();
    const trimmedKey = apiKey.trim();
    const trimmedUser = username?.trim() ?? '';
    // Flow-level (not a correctable field): Jellyfin must be probed first.
    if (isJellyfin && !jellyfinValidated) {
      toast.error('Please test Jellyfin with an admin API key before saving');
      return;
    }

    const body: Record<string, unknown> = { type, url: trimmedUrl, apiKey: trimmedKey };
    if (isMultiInstance) body.label = label.trim();
    // A single-instance type too: the server refuses a second one without it.
    if (editingConnId) body.id = editingConnId;
    if (isQbt) body.username = trimmedUser || 'admin';
    else if (isJellyfin && jellyfinValidated) body.username = trimmedUser || jellyfinValidated.userId;
    if (canEditHeaders) {
      body.customHeaders = buildHeadersObject();
    }
    if (showStepUp && isAdminUser) Object.assign(body, stepUp.body());

    saveMutation.mutate(body);
  }

  function handleSaveExternalUrl() {
    if (!editingConnId) {
      toast.error('Save the connection first');
      return;
    }
    externalUrlMutation.mutate();
  }

  function handleDelete() {
    if (!editingConnId) return;
    deleteMutation.mutate();
  }

  function handleMakeDefault() {
    if (!editingConnId) return;
    makeDefaultMutation.mutate();
  }

  const Icon = config.icon;
  const keyRefused = configured && existingConn?.keyAnswer === 'refused';
  const connectionState = loading
    ? 'Loading…'
    : !configured
      ? 'Not configured'
      : keyRefused
        ? keyRefusedLabel(type)
        : savedHere && !existingConn?.keyAnswer ? 'Saved, not tested' : 'Connected';

  return (
    <div className="animate-content-in pb-12">
      <div className="px-1 pt-1 pb-2">
        <Link
          href="/settings/instances"
          className="inline-flex items-center gap-1 text-sm text-primary -ml-1 min-h-[44px] px-1"
        >
          <ChevronLeft className="h-5 w-5" />
          Instances
        </Link>
      </div>

      <div className="px-4 mb-4 flex items-center gap-3">
        <span className={`flex h-10 w-10 items-center justify-center rounded-lg ${config.iconBg} ${config.iconColor}`}>
          <Icon className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-2xl font-semibold">{config.label}</h1>
          <p className={`text-xs ${keyRefused ? 'text-destructive' : 'text-muted-foreground'}`}>{connectionState}</p>
        </div>
      </div>

      <GroupedSection
        title="Connection"
        // A member's Jellyfin page has no Save, so no "before saving".
        footer={jellyfinLocked ? 'Synced across devices' : 'Synced across devices · Validate with Test before saving'}
      >
        {isMultiInstance && (
          <div className="px-4 py-3 border-b border-foreground/[0.06] space-y-1.5">
            <Label htmlFor="conn-label" className="text-xs text-muted-foreground">Name</Label>
            <Input
              id="conn-label"
              placeholder="e.g. 4K, Anime, Main"
              value={label}
              onChange={(e) => {
                setLabel(e.target.value);
                clearFieldError('label');
              }}
              className="h-10"
              aria-invalid={fieldErrors.label ? true : undefined}
              aria-describedby={fieldErrors.label ? 'conn-label-error' : undefined}
            />
            <FieldError id="conn-label-error" message={fieldErrors.label} />
          </div>
        )}

        <div className="px-4 py-3 border-b border-foreground/[0.06] space-y-1.5">
          <Label htmlFor="conn-url" className="text-xs text-muted-foreground">URL</Label>
          <Input
            id="conn-url"
            placeholder={config.placeholder}
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              clearFieldError('url');
              // "Enter it again for the new URL" depends on this field too; a
              // Test or Save puts it back if it still applies.
              clearFieldError('apiKey');
              setHeaderErrors({});
              if (isJellyfin) {
                setJellyfinValidated(null);
                setJellyfinUsers([]);
                setUsername('');
              }
            }}
            readOnly={jellyfinLocked}
            className={jellyfinLocked ? 'h-10 cursor-default text-muted-foreground' : 'h-10'}
            aria-invalid={fieldErrors.url ? true : undefined}
            aria-describedby={fieldErrors.url ? 'conn-url-error' : config.type === 'TMDB' ? undefined : 'conn-url-help'}
          />
          <FieldError id="conn-url-error" message={fieldErrors.url} />
          {prefillUrl && !editingConnId && url === prefillUrl && (
            <p className="text-xs text-orange-700 dark:text-orange-400">
              Found on this network. Make sure this is your {config.label} before you add its key.
            </p>
          )}
          {config.type !== 'TMDB' && !fieldErrors.url && (
            <p id="conn-url-help" className="text-xs text-muted-foreground">
              Use the address you open {config.label} at in your browser. If Helprr runs in Docker, not localhost.{' '}
              <a href={WHICH_ADDRESS_URL} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-2 hover:underline">
                Which address?
              </a>
            </p>
          )}
        </div>

        {isQbt ? (
          <>
            <div className="px-4 py-3 border-b border-foreground/[0.06] space-y-1.5">
              <Label htmlFor="conn-username" className="text-xs text-muted-foreground">Username</Label>
              <Input
                id="conn-username"
                placeholder="admin"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="h-10"
              />
            </div>
            <div className="px-4 py-3 border-b border-foreground/[0.06] space-y-1.5">
              <Label htmlFor="conn-apiKey" className="text-xs text-muted-foreground">Password</Label>
              <Input
                id="conn-apiKey"
                type="password"
                placeholder="Enter password"
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  clearFieldError('apiKey');
                }}
                className="h-10"
                aria-invalid={fieldErrors.apiKey ? true : undefined}
                aria-describedby={fieldErrors.apiKey ? 'conn-apiKey-error' : savedKeyKept ? 'conn-apiKey-note conn-apiKey-help' : 'conn-apiKey-help'}
              />
              <FieldError id="conn-apiKey-error" message={fieldErrors.apiKey} />
              {savedKeyKept && !fieldErrors.apiKey && <UrlChangeNote id="conn-apiKey-note" secret={secretNoun} />}
              {!fieldErrors.apiKey && <KeyHelp id="conn-apiKey-help" url={url} help={config.keyHelp} browsable={url !== prefillUrl} />}
            </div>
          </>
        ) : (
          <>
            <div className="px-4 py-3 border-b border-foreground/[0.06] space-y-1.5">
              <Label htmlFor="conn-apiKey" className="text-xs text-muted-foreground">
                {isJellyfin ? 'API Key (Admin)' : 'API Key'}
              </Label>
              <Input
                id="conn-apiKey"
                type="password"
                placeholder={isJellyfin ? 'Enter Jellyfin API key' : 'Enter API key'}
                value={apiKey}
                readOnly={jellyfinLocked}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  clearFieldError('apiKey');
                  if (isJellyfin) {
                    setJellyfinValidated(null);
                    setJellyfinUsers([]);
                    setUsername('');
                  }
                }}
                className={jellyfinLocked ? 'h-10 cursor-default text-muted-foreground' : 'h-10'}
                aria-invalid={fieldErrors.apiKey ? true : undefined}
                aria-describedby={fieldErrors.apiKey ? 'conn-apiKey-error' : savedKeyKept ? 'conn-apiKey-note conn-apiKey-help' : 'conn-apiKey-help'}
              />
              <FieldError id="conn-apiKey-error" message={fieldErrors.apiKey} />
              {savedKeyKept && !fieldErrors.apiKey && <UrlChangeNote id="conn-apiKey-note" secret={secretNoun} />}
              {!fieldErrors.apiKey && <KeyHelp id="conn-apiKey-help" url={url} help={config.keyHelp} browsable={url !== prefillUrl} />}
            </div>
            {isJellyfin && (
              <div className="px-4 py-3 border-b border-foreground/[0.06] space-y-1.5">
                <Label className="text-xs text-muted-foreground">Primary Default User</Label>
                <Select
                  value={username ?? ''}
                  onValueChange={(v) => {
                    setUsername(v);
                    clearFieldError('jellyfinUser');
                  }}
                  disabled={jellyfinLocked || !jellyfinValidated || jellyfinUsers.length === 0}
                >
                  <SelectTrigger
                    id="conn-jellyfinUser"
                    className="h-10"
                    aria-invalid={fieldErrors.jellyfinUser ? true : undefined}
                    aria-describedby={fieldErrors.jellyfinUser ? 'conn-jellyfinUser-error' : undefined}
                  >
                    <SelectValue
                      placeholder={
                        jellyfinUsers.length > 0
                          ? 'Select a Jellyfin user'
                          : 'Test connection to load users'
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {jellyfinUsers.map((user) => (
                      <SelectItem key={user.id} value={user.id}>
                        {user.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError id="conn-jellyfinUser-error" message={fieldErrors.jellyfinUser} />
                {jellyfinLocked ? null : jellyfinValidated ? (
                  <p className="text-xs text-green-500 light:text-green-700">Admin API key validated — ready to save</p>
                ) : apiKey ? (
                  <p className="text-xs text-muted-foreground">
                    Test connection to validate your API key before saving
                  </p>
                ) : null}
              </div>
            )}
          </>
        )}

        {canEditHeaders && (
          <div className="px-4 py-3 border-b border-foreground/[0.06] space-y-2">
            <Label className="text-xs text-muted-foreground">Custom headers</Label>
            <p className="text-xs text-muted-foreground">
              Sent on every request to this instance — for reverse proxies (Cloudflare Access,
              Authelia, basic auth). Saved with the connection below.
            </p>
            {savedHeadersKept && <UrlChangeNote id="conn-headers-note" secret="header values" />}
            {headers.map((h) => (
              <div key={h.id} className="space-y-1">
                <div className="flex items-center gap-2">
                  <Input
                    placeholder="Header name"
                    aria-label={h.name ? `Header name: ${h.name}` : 'Header name'}
                    value={h.name}
                    onChange={(e) => patchHeader(h.id, { name: e.target.value })}
                    className="h-9 flex-1"
                    aria-invalid={headerErrors[h.id]?.name ? true : undefined}
                    aria-describedby={headerErrors[h.id]?.name ? `header-${h.id}-error` : undefined}
                  />
                  <Input
                    type="password"
                    placeholder="Value"
                    aria-label={h.name ? `Value for ${h.name}` : 'Header value'}
                    value={h.value}
                    onChange={(e) => patchHeader(h.id, { value: e.target.value })}
                    className="h-9 flex-1"
                    aria-invalid={headerErrors[h.id]?.value ? true : undefined}
                    aria-describedby={headerErrors[h.id]?.value ? `header-${h.id}-error` : undefined}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 shrink-0 text-muted-foreground"
                    onClick={() => removeHeader(h.id)}
                    aria-label={h.name ? `Remove header ${h.name}` : 'Remove header'}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <FieldError
                  id={`header-${h.id}-error`}
                  message={headerErrors[h.id]?.name ?? headerErrors[h.id]?.value}
                />
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              className="h-9"
              onClick={addHeader}
              disabled={headers.length >= MAX_HEADERS}
            >
              <Plus className="mr-2 h-3.5 w-3.5" />
              Add header
            </Button>
            {headers.length >= MAX_HEADERS && (
              <p className="text-xs text-muted-foreground">Maximum {MAX_HEADERS} headers per connection.</p>
            )}
          </div>
        )}

        {(showStepUp || jellyfinLocked) && (
          <div className="px-4 py-3 border-b border-foreground/[0.06]">
            {isAdminUser ? (
              <StepUpFields
                stepUp={stepUp}
                reason={existingConn && urlChanged
                  ? 'A new address signs out every account linked to a Jellyfin user, and decides who can sign in with Jellyfin.'
                  : 'Jellyfin decides who can sign in with Jellyfin.'}
              />
            ) : (
              <p className="text-xs text-muted-foreground">
                Only an admin can add Jellyfin or change its address, API key or default user.
              </p>
            )}
          </div>
        )}

        <div className="px-4 py-3 flex gap-2">
          <Button
            variant="outline"
            size="sm"
            className="flex-1 h-9"
            onClick={handleTest}
            disabled={testing || saving}
          >
            {testing ? (
              <>
                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                Testing…
              </>
            ) : (
              'Test'
            )}
          </Button>
          {/* A member has nothing to save on Jellyfin: every field is an admin's. */}
          {!jellyfinLocked && (
            <Button
              size="sm"
              className="flex-1 h-9"
              onClick={handleSave}
              disabled={testing || saving || (showStepUp && (!isAdminUser || !stepUp.ready))}
            >
              {saving ? (
                <>
                  <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                  Saving…
                </>
              ) : (
                'Save'
              )}
            </Button>
          )}
        </div>
      </GroupedSection>

      {isMultiInstance && editingConnId && (
        <GroupedSection title="Instance">
          <div className="px-4 py-3 flex gap-2">
            {!isDefault && (
              <Button
                variant="outline"
                size="sm"
                className="flex-1 h-9"
                onClick={handleMakeDefault}
              >
                Set as default
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="flex-1 h-9 text-red-500 light:text-red-700 hover:text-red-500"
              onClick={handleDelete}
            >
              Delete instance
            </Button>
          </div>
        </GroupedSection>
      )}

      {config.supportsExternalUrl && configured && (
        <GroupedSection
          title="External URL"
          footer="Synced across devices · Used for “Open in” links on detail pages"
        >
          <div className="px-4 py-3 space-y-2">
            <Input
              placeholder={`https://${config.label.toLowerCase()}.example.com`}
              value={externalUrl}
              onChange={(e) => setExternalUrl(e.target.value)}
              readOnly={externalUrlLocked}
              aria-describedby={externalUrlLocked ? 'external-url-locked' : undefined}
              className={externalUrlLocked ? 'h-10 cursor-default text-muted-foreground' : 'h-10'}
            />
            {externalUrlLocked ? (
              <p id="external-url-locked" className="text-xs text-muted-foreground">
                Only an admin can set Jellyfin&apos;s external URL.
              </p>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="h-9"
                onClick={handleSaveExternalUrl}
                disabled={savingExternalUrl}
              >
                {savingExternalUrl ? (
                  <>
                    <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                    Saving…
                  </>
                ) : (
                  'Save external URL'
                )}
              </Button>
            )}
          </div>
        </GroupedSection>
      )}
    </div>
  );
}
