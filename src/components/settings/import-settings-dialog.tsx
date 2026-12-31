'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, FileJson, Loader2, Upload } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useMe } from '@/components/permission-provider';
import { StepUpFields, StepUpRefusal, isStepUpRefusal, useStepUp } from '@/components/settings/step-up-fields';
import { useUIStore, migrateUiPrefs, STORE_VERSION } from '@/lib/store';
import { validateDiscoverLayout } from '@/lib/discover-layout-config';
import {
  MAX_IMPORT_BYTES,
  UI_PREF_CATEGORY_IDS,
  UI_PREF_CATEGORY_LABELS,
  UI_PREF_CATEGORY_FIELDS,
  SERVICE_TYPE_LABELS,
  type UiPrefCategoryId,
  type SettingsExportPayload,
  validateImportFile,
} from '@/lib/settings-export';
import type { ServiceType } from '@prisma/client';
import type { ImportWarning } from '@/lib/settings-import/follow-up-tasks';
import { showImportNotice, showImportWarnings, type ImportNotice } from '@/components/settings/import-warnings';
import {
  AutoCleanupConfirmDialog,
  CLEANER_NAMES,
  startsAutomaticDeletion,
} from '@/app/(app)/cleanup/_components/auto-cleanup-confirm';
import { toAutoRunMode, type AutoRunMode } from '@/lib/cleanup/types';
import { jsonFetcher } from '@/lib/query-fetch';
import { forgetAppSettingsFetch } from '@/lib/app-settings-fetch';
import { queryKeys } from '@/lib/query-keys';
import { formatDateTime } from '@/lib/date-format';
import { BOOTSTRAP_ADMIN_ID } from '@/lib/bootstrap-admin-id';
import {
  DEFAULT_USERS_IMPORT_MODE,
  accountInFile,
  type AccountInFileMatch,
  type UsersImportMode,
} from '@/lib/settings-import/users-mode';
import { deferLoginRedirect, holdLoginRedirect } from '@/lib/query-client';

interface ImportSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Receives what the import saved but could not put into effect yet, and its
   * result notice (already shown as a toast), which a page that reloads to
   * apply the import keeps to show again after the reload.
   */
  onImported?: (warnings: ImportWarning[], notice: ImportNotice) => void;
}

interface ParsedFile {
  /** Tells each loaded file apart, so a read started for an earlier one cannot answer for it. */
  id: number;
  payload: SettingsExportPayload;
  warnings: string[];
  uiPrefsMigrated: Partial<Record<UiPrefCategoryId, Record<string, unknown>>>;
  availableUi: UiPrefCategoryId[];
  availableServices: ServiceType[];
}

type Cleaner = 'queue' | 'download';
const CLEANERS: Cleaner[] = ['queue', 'download'];

interface CleanerState {
  enabled: boolean;
  autoRunMode: AutoRunMode;
}

let filesLoaded = 0;

// A cleaner's config from the file, read the way the import stores it.
function importedCleaner(config: unknown): (CleanerState & { intervalMinutes: number }) | null {
  if (!config || typeof config !== 'object') return null;
  const c = config as Record<string, unknown>;
  return {
    enabled: Boolean(c.enabled),
    autoRunMode: toAutoRunMode(c.autoRunMode),
    intervalMinutes: Math.max(1, Number(c.intervalMinutes) || 60),
  };
}

function buildMigratedUiPrefs(
  payload: SettingsExportPayload
): Partial<Record<UiPrefCategoryId, Record<string, unknown>>> {
  if (!payload.uiPrefs) return {};
  if (payload.zustandVersion === STORE_VERSION) {
    return payload.uiPrefs;
  }
  // Run the migration chain on the flattened uiPrefs.
  const flat: Record<string, unknown> = {};
  for (const id of UI_PREF_CATEGORY_IDS) {
    const cat = payload.uiPrefs[id];
    if (cat) Object.assign(flat, cat);
  }
  const migrated = migrateUiPrefs(flat, payload.zustandVersion);
  // Re-bucket back into categories using the current category map.
  const result: Partial<Record<UiPrefCategoryId, Record<string, unknown>>> = {};
  for (const id of UI_PREF_CATEGORY_IDS) {
    const fields = UI_PREF_CATEGORY_FIELDS[id];
    const bucket: Record<string, unknown> = {};
    let hasAny = false;
    for (const f of fields) {
      if (f in migrated) {
        bucket[f] = migrated[f];
        hasAny = true;
      }
    }
    if (hasAny) result[id] = bucket;
  }
  return result;
}

const USERS_MODE_OPTIONS: { mode: UsersImportMode; title: string; description: string }[] = [
  {
    mode: 'keep-first-admin',
    title: "Keep this install's first admin",
    description: "Accounts are matched by username and the rest added. This install's first admin is never changed.",
  },
  {
    mode: 'match-username',
    title: 'Match by username',
    description: "Accounts are matched by username and the rest added. This install's first admin changes only if the file has its username.",
  },
  {
    mode: 'restore',
    title: 'Restore',
    description: "The file's first admin replaces this install's first admin. For a backup of this same install.",
  },
];

/** What the import does to the importer's own account, in plain words. */
function importerWarning(match: AccountInFileMatch, myUsername: string | undefined): string {
  const renamed = myUsername !== undefined && match.username !== myUsername;
  // A sign-in proxy names the account by username, so a rename ends its
  // session. Whether this session came from one is not known here.
  const proxy = ` If you sign in through a proxy, it must then send “${match.username}”: until it does, you are signed out.`;
  if (match.hasPassword) {
    return renamed
      ? `This changes your own account: you become “${match.username}” with the file's password, and are signed out now if it differs from yours.${proxy}`
      : "This changes your own account: it gets the file's password, and you are signed out now if it differs from yours.";
  }
  return renamed
    ? `This changes your own account: its username becomes “${match.username}”, and your password stays.${proxy}`
    : 'This updates your own account from the file. Your role and password stay.';
}

/** What the import does to this install's first admin when someone else imports. */
function firstAdminWarning(match: AccountInFileMatch, currentName?: string): string {
  const who = currentName ? `This install's first admin “${currentName}”` : "This install's first admin";
  const renamed = match.username !== currentName;
  if (match.hasPassword) {
    return renamed
      ? `${who} becomes “${match.username}” with the file's password, and is signed out if it differs.`
      : `${who} gets the file's password, and is signed out if it differs.`;
  }
  return renamed ? `${who} becomes “${match.username}”. Its password stays.` : `${who} is updated from the file. It stays an admin.`;
}

function AmberNote({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2">
      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500 mt-0.5" />
      <p className="text-xs text-amber-800 dark:text-amber-200">{children}</p>
    </div>
  );
}

/** A push subscription lookup that failed or did not answer in time. */
const LOOKUP_UNKNOWN = Symbol('lookup unknown');

export function ImportSettingsDialog({ open, onOpenChange, onImported }: ImportSettingsDialogProps) {
  // Global sections (app settings, services, users, …) are admin-only; the
  // server enforces this too — members with settings.backup import only their
  // own watchlist, scheduled alerts, and device-local UI prefs.
  const me = useMe();
  const isAdmin = me?.role === 'admin';
  const fileRef = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [selectedUi, setSelectedUi] = useState<Set<UiPrefCategoryId>>(new Set());
  const [selectedAppSettings, setSelectedAppSettings] = useState(false);
  const [selectedDiscoverLayout, setSelectedDiscoverLayout] = useState(false);
  const [selectedCleanup, setSelectedCleanup] = useState(false);
  const [selectedTwitch, setSelectedTwitch] = useState(false);
  const [selectedYoutube, setSelectedYoutube] = useState(false);
  const [selectedDashboardLayouts, setSelectedDashboardLayouts] = useState(false);
  const [selectedWatchlist, setSelectedWatchlist] = useState(false);
  const [selectedScheduledAlerts, setSelectedScheduledAlerts] = useState(false);
  const [selectedAnimeMappings, setSelectedAnimeMappings] = useState(false);
  const [selectedUsers, setSelectedUsers] = useState(false);
  const [usersMode, setUsersMode] = useState<UsersImportMode>(DEFAULT_USERS_IMPORT_MODE);
  const [selectedServices, setSelectedServices] = useState<Set<ServiceType>>(new Set());
  const [selectedSourceDevice, setSelectedSourceDevice] = useState<string>('');
  const [importing, setImporting] = useState(false);
  // This browser's push subscription: undefined while it is being looked up,
  // null when there is none.
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null | undefined>(undefined);
  // What an import waits for while the lookup is under way: the endpoint, or
  // LOOKUP_UNKNOWN when it failed or has not answered within 3 s.
  const endpointLookup = useRef<Promise<string | null | typeof LOOKUP_UNKNOWN>>(Promise.resolve(null));
  // Each opening looks the subscription up afresh; an earlier opening's answer
  // arriving late is ignored.
  const lookupGeneration = useRef(0);
  const [pendingConfirm, setPendingConfirm] = useState<{ replaceAll: boolean } | null>(null);
  // The cleaners still to confirm before an import that turns on their
  // automatic deletion, one dialog each.
  const [pendingCleanup, setPendingCleanup] = useState<{ replaceAll: boolean; cleaners: Cleaner[] } | null>(null);
  const applyImportedUiPrefs = useUIStore((s) => s.applyImportedUiPrefs);
  const setDiscoverLayout = useUIStore((s) => s.setDiscoverLayout);
  const queryClient = useQueryClient();
  // Importing user accounts asks for your password (and code); so does a new
  // Jellyfin address or key, which only the server can tell (it then asks).
  // Asked only while open for an admin (members cannot import either).
  const stepUp = useStepUp(open && isAdmin ? undefined : false);
  const clearStepUp = stepUp.clear;

  useEffect(() => {
    if (!open) {
      clearStepUp();
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear the previous import selections and confirmations when the dialog closes
      setParsed(null);
      setFileError(null);
      setSelectedUi(new Set());
      setSelectedAppSettings(false);
      setSelectedDiscoverLayout(false);
      setSelectedCleanup(false);
      setSelectedTwitch(false);
      setSelectedYoutube(false);
      setSelectedDashboardLayouts(false);
      setSelectedWatchlist(false);
      setSelectedScheduledAlerts(false);
      setSelectedAnimeMappings(false);
      setSelectedUsers(false);
      setUsersMode(DEFAULT_USERS_IMPORT_MODE);
      setSelectedServices(new Set());
      setSelectedSourceDevice('');
      setPendingConfirm(null);
      setPendingCleanup(null);
      setCurrentEndpoint(undefined);
      // A lookup still running from this opening must not answer the next one.
      lookupGeneration.current += 1;
      return;
    }
    const generation = ++lookupGeneration.current;
    // No push support means no subscription; a lookup that fails says nothing.
    const lookup: Promise<string | null | typeof LOOKUP_UNKNOWN> =
      typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window
        ? navigator.serviceWorker.ready
          .then((reg) => reg.pushManager.getSubscription())
          .then((sub) => sub?.endpoint ?? null)
          .catch(() => LOOKUP_UNKNOWN)
        : Promise.resolve(null);
    // A late answer still updates this opening.
    void lookup.then((endpoint) => {
      if (endpoint !== LOOKUP_UNKNOWN && lookupGeneration.current === generation) setCurrentEndpoint(endpoint);
    });
    // `ready` never settles without a registered worker, so an import waits
    // at most 3 s.
    endpointLookup.current = Promise.race([
      lookup,
      new Promise<typeof LOOKUP_UNKNOWN>((resolve) => setTimeout(() => resolve(LOOKUP_UNKNOWN), 3000)),
    ]);
    // Leaving the page ends this opening too, so a run still waiting stops.
    return () => { lookupGeneration.current += 1; };
  }, [open, clearStepUp]);

  async function handleFile(file: File) {
    clearStepUp();
    setFileError(null);
    setParsed(null);
    if (file.size > MAX_IMPORT_BYTES) {
      setFileError(`File too large (max ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)} MiB).`);
      return;
    }
    try {
      const text = await file.text();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        setFileError('File is not valid JSON.');
        return;
      }
      const result = validateImportFile(raw);
      if (!result.ok) {
        setFileError(result.error);
        return;
      }
      const payload = result.payload;
      const uiPrefsMigrated = buildMigratedUiPrefs(payload);
      const availableUi = (Object.keys(uiPrefsMigrated) as UiPrefCategoryId[])
        .filter((id) => uiPrefsMigrated[id] && Object.keys(uiPrefsMigrated[id]!).length > 0);
      // A file may carry several connections of the same type (multi-instance);
      // import is per-type, so dedupe to avoid duplicate checkboxes / key clashes.
      const availableServices = [...new Set((payload.serviceConnections ?? []).map((c) => c.type))];

      setParsed({
        id: ++filesLoaded,
        payload,
        warnings: result.warnings,
        uiPrefsMigrated,
        availableUi,
        availableServices,
      });
      setSelectedUi(new Set(availableUi));
      setSelectedAppSettings(isAdmin && !!payload.appSettings);
      setSelectedDiscoverLayout(isAdmin && !!payload.discoverLayout);
      setSelectedCleanup(isAdmin && !!payload.cleanup);
      setSelectedTwitch(isAdmin && !!payload.twitch);
      setSelectedYoutube(isAdmin && !!payload.youtube);
      setSelectedDashboardLayouts(isAdmin && !!payload.dashboardLayouts);
      // Watchlist, anime mappings, and user accounts are content/sensitive —
      // leave off by default; the user can opt in. "Replace everything" still
      // pulls them in.
      setSelectedWatchlist(false);
      setSelectedScheduledAlerts(false);
      setSelectedAnimeMappings(false);
      setSelectedUsers(false);
      setUsersMode(DEFAULT_USERS_IMPORT_MODE);
      setSelectedServices(new Set(isAdmin ? availableServices : []));
      const devices = payload.notificationPrefs ?? [];
      setSelectedSourceDevice(isAdmin ? devices[0]?.deviceName ?? '' : '');
    } catch (err) {
      setFileError((err as Error)?.message || 'Failed to read file.');
    }
  }

  function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) void handleFile(file);
    // Reset so the same file can be re-selected
    if (fileRef.current) fileRef.current.value = '';
  }

  function toggleUi(id: UiPrefCategoryId) {
    setSelectedUi((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleService(type: ServiceType) {
    setSelectedServices((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }

  const availableNotifDevices = useMemo(
    () => parsed?.payload.notificationPrefs ?? [],
    [parsed]
  );
  // What each cleaner does now, read for each file loaded, to tell whether the
  // file would start its automatic deletion.
  const fileCleanup = isAdmin ? parsed?.payload.cleanup : undefined;
  const currentCleaners = useQuery({
    queryKey: ['settings-import', 'current-cleaners', parsed?.id],
    queryFn: async ({ signal }) => {
      const [queue, download] = await Promise.all(
        CLEANERS.map((cleaner) => jsonFetcher<CleanerState>(`/api/cleanup/${cleaner}/config`)({ signal })),
      );
      return { queue, download };
    },
    enabled: open && !!fileCleanup,
    staleTime: 0,
  });
  // Only a finished read counts. While one runs, waits to go online or has
  // failed, the state is unknown, counted as off, and the import asks.
  const readingCleaners = currentCleaners.fetchStatus !== 'idle';
  const knownCleaners = !readingCleaners && currentCleaners.isSuccess ? currentCleaners.data : undefined;
  const cleanersTurnedOn = useMemo(() => CLEANERS.filter((cleaner) => {
    const next = importedCleaner(cleaner === 'queue' ? fileCleanup?.queueConfig : fileCleanup?.downloadConfig);
    return next !== null && startsAutomaticDeletion(knownCleaners?.[cleaner], next);
  }), [fileCleanup, knownCleaners]);

  const hasSelection = useMemo(() => (
    !!parsed && (
      selectedUi.size > 0
      || selectedAppSettings
      || selectedDiscoverLayout
      || selectedCleanup
      || selectedTwitch
      || selectedYoutube
      || selectedDashboardLayouts
      || selectedWatchlist
      || selectedScheduledAlerts
      || selectedAnimeMappings
      || selectedUsers
      || selectedServices.size > 0
      || (currentEndpoint !== null && !!selectedSourceDevice && selectedSourceDevice !== '__none__' && availableNotifDevices.length > 0)
    )
  ), [parsed, selectedUi, selectedAppSettings, selectedDiscoverLayout, selectedCleanup, selectedTwitch, selectedYoutube, selectedDashboardLayouts, selectedWatchlist, selectedScheduledAlerts, selectedAnimeMappings, selectedUsers, selectedServices, selectedSourceDevice, availableNotifDevices, currentEndpoint]);

  // What the chosen mode does to the importer's own account and, when someone
  // else imports, to this install's first admin. This install's accounts give
  // the first admin's username and the names a Restore entry would clash with.
  const fileAccounts = parsed?.payload.users?.accounts;
  const localUsers = useQuery({
    queryKey: queryKeys.users(),
    queryFn: jsonFetcher<{ id: string; username: string }[]>('/api/users'),
    enabled: open && isAdmin && Array.isArray(fileAccounts),
  });
  const here = localUsers.data;
  const usersModeWarnings = useMemo(() => {
    if (!me || !Array.isArray(fileAccounts)) return [];
    const othersThan = (id: string) => {
      const others = (here ?? []).filter((u) => u.id !== id);
      return { usernames: new Set(others.map((u) => u.username)), ids: new Set(others.map((u) => u.id)) };
    };
    const warnings: string[] = [];
    const mine = accountInFile(usersMode, fileAccounts, me, othersThan(me.id));
    if (mine) warnings.push(importerWarning(mine, me.username));
    if (me.id !== BOOTSTRAP_ADMIN_ID) {
      const firstAdmin = here?.find((u) => u.id === BOOTSTRAP_ADMIN_ID);
      if (firstAdmin) {
        const match = accountInFile(usersMode, fileAccounts, firstAdmin, othersThan(firstAdmin.id));
        if (match) warnings.push(firstAdminWarning(match, firstAdmin.username));
      } else if (!here) {
        // This install's accounts could not be read: say what the file alone
        // shows. Without the first admin's own entry, Restore too reaches it
        // through an entry with its username.
        const match = usersMode === 'restore' ? accountInFile('restore', fileAccounts, { id: BOOTSTRAP_ADMIN_ID }) : null;
        if (match) warnings.push(firstAdminWarning(match));
        if (usersMode === 'match-username' || (usersMode === 'restore' && !match)) {
          warnings.push("If the file has an account with this install's first admin's username, that admin takes its details and any password in it.");
        }
      }
    }
    return warnings;
  }, [me, fileAccounts, usersMode, here]);

  function importsUsers(replaceAll: boolean): boolean {
    return isAdmin && !!parsed?.payload.users && (replaceAll || selectedUsers);
  }
  /** Whether this import sends user accounts, or the server asked for the step-up. */
  function needsStepUp(replaceAll: boolean): boolean {
    return importsUsers(replaceAll) || stepUp.asked;
  }

  function requestImport(replaceAll: boolean) {
    if (!parsed) return;
    const willOverwriteServiceSecrets = isAdmin && parsed.payload.includesSecrets && (
      replaceAll
        ? parsed.availableServices.length > 0
        : selectedServices.size > 0
    );
    // Importing user accounts overwrites role/status/permissions on matching
    // accounts (and passwords when the file carries hashes), so trip the
    // confirmation whenever any accounts will be applied — not only on password
    // presence.
    const hasUsers = (parsed.payload.users?.accounts ?? []).length > 0;
    const willOverwriteUsers = isAdmin && hasUsers && (
      replaceAll ? !!parsed.payload.users : selectedUsers
    );
    if (willOverwriteServiceSecrets || willOverwriteUsers || needsStepUp(replaceAll)) {
      setPendingConfirm({ replaceAll });
      return;
    }
    confirmCleanupThenImport(replaceAll);
  }

  // An import that turns on a cleaner's automatic deletion asks first, as a
  // save on the Cleanup page does.
  function confirmCleanupThenImport(replaceAll: boolean) {
    const importsCleanup = replaceAll ? !!fileCleanup : selectedCleanup;
    if (importsCleanup && cleanersTurnedOn.length > 0) {
      setPendingCleanup({ replaceAll, cleaners: cleanersTurnedOn });
      return;
    }
    void runImport(replaceAll);
  }

  function confirmCleaner() {
    if (!pendingCleanup) return;
    const [, ...rest] = pendingCleanup.cleaners;
    if (rest.length > 0) {
      setPendingCleanup({ ...pendingCleanup, cleaners: rest });
      return;
    }
    setPendingCleanup(null);
    void runImport(pendingCleanup.replaceAll);
  }

  async function runImport(replaceAll: boolean) {
    if (!parsed) return;
    // Closing (or closing and reopening) the dialog ends this run's opening.
    const opening = lookupGeneration.current;
    let useUi = selectedUi;
    let useAppSettings = selectedAppSettings;
    let useDiscoverLayout = selectedDiscoverLayout;
    let useCleanup = selectedCleanup;
    let useTwitch = selectedTwitch;
    let useYoutube = selectedYoutube;
    let useDashboardLayouts = selectedDashboardLayouts;
    let useWatchlist = selectedWatchlist;
    let useScheduledAlerts = selectedScheduledAlerts;
    let useAnimeMappings = selectedAnimeMappings;
    let useUsers = selectedUsers;
    let useServices = selectedServices;
    let useDevice = selectedSourceDevice;
    if (replaceAll) {
      // "Replace everything" still respects the admin-only boundary: for a
      // member it replaces only what they could select by hand.
      useUi = new Set(parsed.availableUi);
      useAppSettings = isAdmin && !!parsed.payload.appSettings;
      useDiscoverLayout = isAdmin && !!parsed.payload.discoverLayout;
      useCleanup = isAdmin && !!parsed.payload.cleanup;
      useTwitch = isAdmin && !!parsed.payload.twitch;
      useYoutube = isAdmin && !!parsed.payload.youtube;
      useDashboardLayouts = isAdmin && !!parsed.payload.dashboardLayouts;
      useWatchlist = !!parsed.payload.watchlist;
      useScheduledAlerts = !!parsed.payload.scheduledAlerts;
      useAnimeMappings = isAdmin && !!parsed.payload.animeMappings;
      useUsers = isAdmin && !!parsed.payload.users;
      useServices = new Set(isAdmin ? parsed.availableServices : []);
      useDevice = isAdmin ? availableNotifDevices[0]?.deviceName ?? '' : '';
      setSelectedUi(useUi);
      setSelectedAppSettings(useAppSettings);
      setSelectedDiscoverLayout(useDiscoverLayout);
      setSelectedCleanup(useCleanup);
      setSelectedTwitch(useTwitch);
      setSelectedYoutube(useYoutube);
      setSelectedDashboardLayouts(useDashboardLayouts);
      setSelectedWatchlist(useWatchlist);
      setSelectedScheduledAlerts(useScheduledAlerts);
      setSelectedAnimeMappings(useAnimeMappings);
      setSelectedUsers(useUsers);
      setSelectedServices(useServices);
      setSelectedSourceDevice(useDevice);
    }

    setImporting(true);
    let releaseLoginRedirect: (() => void) | null = null;
    try {
      // 1. Pre-compute UI prefs merge; defer the local mutation until after the server import succeeds
      //    so a server failure can't leave UI state half-applied.
      let mergedUiPrefs: Record<string, unknown> | null = null;
      let importWarnings: ImportWarning[] = [];
      let signedOut = false;
      let notice: ImportNotice = { type: 'info', message: 'Nothing to import.' };
      if (useUi.size > 0) {
        const merged: Record<string, unknown> = {};
        for (const id of useUi) {
          const cat = parsed.uiPrefsMigrated[id];
          if (cat) Object.assign(merged, cat);
        }
        mergedUiPrefs = merged;
      }

      // 2. Send DB-side parts to import endpoint
      // Device rules apply to this browser's push subscription; with none the
      // menu is disabled and the server would only skip them. A lookup still
      // under way is waited for, so a quick Apply does not drop them. One that
      // failed or has not answered still sends them, and the server reports
      // the skip.
      const deviceWanted = !!useDevice && useDevice !== '__none__' && availableNotifDevices.length > 0;
      const endpoint = !deviceWanted ? null : currentEndpoint === undefined ? await endpointLookup.current : currentEndpoint;
      if (lookupGeneration.current !== opening) return;
      const sourceDevice = endpoint !== null ? availableNotifDevices.find((d) => d.deviceName === useDevice) : undefined;
      const body: Record<string, unknown> = {};
      if (useAppSettings && parsed.payload.appSettings) {
        body.appSettings = parsed.payload.appSettings;
      }
      if (useServices.size > 0 && parsed.payload.serviceConnections) {
        body.serviceConnections = parsed.payload.serviceConnections.filter((c) =>
          useServices.has(c.type)
        );
      }
      if (sourceDevice) {
        body.notificationDevice = sourceDevice;
        if (typeof endpoint === 'string') body.currentDeviceEndpoint = endpoint;
      }
      if (useTwitch && parsed.payload.twitch) {
        body.twitch = parsed.payload.twitch;
      }
      if (useYoutube && parsed.payload.youtube) {
        body.youtube = parsed.payload.youtube;
      }

      if (useCleanup && parsed.payload.cleanup) {
        body.cleanup = parsed.payload.cleanup;
      }
      if (useDiscoverLayout && parsed.payload.discoverLayout) {
        body.discoverLayout = parsed.payload.discoverLayout;
      }
      if (useDashboardLayouts && parsed.payload.dashboardLayouts) {
        body.dashboardLayouts = parsed.payload.dashboardLayouts;
      }
      if (useWatchlist && parsed.payload.watchlist) {
        body.watchlist = parsed.payload.watchlist;
      }
      if (useScheduledAlerts && parsed.payload.scheduledAlerts) {
        body.scheduledAlerts = parsed.payload.scheduledAlerts;
      }
      if (useAnimeMappings && parsed.payload.animeMappings) {
        body.animeMappings = parsed.payload.animeMappings;
      }
      if (useUsers && parsed.payload.users) {
        body.users = parsed.payload.users;
        body.usersMode = usersMode;
      }
      if (body.users || stepUp.asked) Object.assign(body, stepUp.body());

      const needsServerCall = body.appSettings || body.serviceConnections || body.notificationDevice || body.cleanup || body.twitch || body.youtube || body.discoverLayout || body.dashboardLayouts || body.watchlist || body.scheduledAlerts || body.animeMappings || body.users;
      if (needsServerCall) {
        // Importing users can end this session as soon as the import commits,
        // before the answer arrives (the follow-ups run first). A 401 from a
        // query meanwhile must not load Sign in and abort this request.
        if (body.users) releaseLoginRedirect = deferLoginRedirect();
        const res = await fetch('/api/settings/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          const refused = json && typeof json === 'object' ? stepUp.onRefused(json, res.status) : false;
          // Asked for the step-up it did not know it needed (a new Jellyfin
          // address), or the password or code was refused: back to the confirm
          // step, which shows the fields and why, instead of a toast.
          if (refused) {
            setPendingConfirm({ replaceAll });
            throw new StepUpRefusal(json?.error);
          }
          throw new Error(json?.error || 'Import failed');
        }
        stepUp.clear();
        if (mergedUiPrefs) applyImportedUiPrefs(mergedUiPrefs);
        const signedOutAs: { username: string; renamedBehindProxy: boolean } | null =
          json?.importerSignedOut && typeof json.importerSignedOut === 'object' ? json.importerSignedOut : null;
        // This session has ended. Any request now gets a 401, which would load
        // Sign in at once and take the message below with it. Held before the
        // release below, so a 401 that waited during the request stays waiting.
        if (signedOutAs) holdLoginRedirect();
        if (json?.discoverLayoutApplied && parsed.payload.discoverLayout) {
          const validatedLayout = validateDiscoverLayout(parsed.payload.discoverLayout);
          if (validatedLayout) setDiscoverLayout(validatedLayout);
          // Signed out, the refetch would only fail.
          if (!signedOutAs) void queryClient.invalidateQueries({ queryKey: queryKeys.discover('layout') });
        }
        const skipped: string[] = Array.isArray(json?.skipped) ? json.skipped : [];
        const successMsg = json?.discoverLayoutApplied
          ? 'Settings imported (incl. discover layout).'
          : 'Settings imported.';
        importWarnings = Array.isArray(json?.warnings) ? json.warnings : [];
        if (signedOutAs) {
          signedOut = true;
          // One message that stays until you go to Sign in, with the notes and
          // the follow-up warnings (not retryable without a session) in it.
          const details = [...skipped, ...importWarnings.map((w) => w.message)];
          // A full load, as for any ended session: it drops every cached query.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          const signIn = () => window.location.assign('/login');
          toast.warning(
            signedOutAs.renamedBehindProxy
              ? `${successMsg} Your username is now “${signedOutAs.username}”, so you are signed out. Have your sign-in proxy send it, then sign in.`
              : `${successMsg} Your password changed, so you are signed out. Sign in as “${signedOutAs.username}” with the imported password.`,
            {
              description: details.length > 0
                ? <ul className="list-disc space-y-1 pl-4">{details.map((d, i) => <li key={i}>{d}</li>)}</ul>
                : undefined,
              duration: Infinity,
              action: { label: 'Sign in', onClick: signIn },
              // Closed without the button: this page can do nothing more.
              onDismiss: signIn,
            },
          );
        } else if (skipped.length > 0) {
          notice = { type: 'warning', message: `Imported with notes: ${skipped.join('; ')}` };
        } else {
          notice = { type: 'success', message: successMsg };
        }
      } else if (mergedUiPrefs) {
        applyImportedUiPrefs(mergedUiPrefs);
        notice = { type: 'success', message: 'UI preferences imported.' };
      }

      // Signed out, the warnings are in that message, and the page's reload
      // would only land on Sign in and hide why.
      if (!signedOut) {
        showImportNotice(notice);
        if (onImported) onImported(importWarnings, notice);
        else showImportWarnings(importWarnings);
      }
      // Not a later opening's to close.
      if (lookupGeneration.current === opening) onOpenChange(false);
    } catch (err) {
      if (!isStepUpRefusal(err)) toast.error((err as Error)?.message || 'Import failed');
    } finally {
      // Not signed out (or it failed): a 401 that came during the request is
      // a real sign-out and goes to Sign in now.
      releaseLoginRedirect?.();
      // Even on a failed request: the server may have saved part of it.
      forgetAppSettingsFetch();
      setImporting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Import Settings</DialogTitle>
          <DialogDescription>
            Pick a settings JSON file, then choose which sections to apply.
          </DialogDescription>
        </DialogHeader>

        {!parsed && (
          <div className="py-4 space-y-3">
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={onFileChange}
            />
            <Button
              variant="outline"
              className="w-full h-20 flex-col gap-2"
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="h-5 w-5" />
              <span className="text-sm">Choose a JSON file…</span>
            </Button>
            {fileError && (
              <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-500 mt-0.5" />
                <p className="text-xs text-red-800 dark:text-red-200">{fileError}</p>
              </div>
            )}
          </div>
        )}

        {parsed && (
          <div className="space-y-5 py-2">
            <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
              <FileJson className="h-4 w-4 text-muted-foreground" />
              <div className="text-xs text-muted-foreground">
                Exported {formatDateTime(parsed.payload.exportedAt)}
                {parsed.payload.includesSecrets && ' · contains secrets'}
                {parsed.payload.zustandVersion !== STORE_VERSION && ` · migrated from v${parsed.payload.zustandVersion}`}
              </div>
            </div>

            {parsed.warnings.length > 0 && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500 mt-0.5" />
                <div className="text-xs text-amber-200 space-y-0.5">
                  {parsed.warnings.map((w, i) => <div key={i}>{w}</div>)}
                </div>
              </div>
            )}

            {parsed.availableUi.length > 0 && (
              <section>
                <div className="text-sm font-medium mb-2">UI Preferences</div>
                <div className="space-y-2 ml-1">
                  {parsed.availableUi.map((id) => (
                    <label key={id} className="flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={selectedUi.has(id)}
                        onCheckedChange={() => toggleUi(id)}
                      />
                      <span className="text-sm">{UI_PREF_CATEGORY_LABELS[id]}</span>
                    </label>
                  ))}
                </div>
              </section>
            )}

            {isAdmin && parsed.payload.appSettings && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedAppSettings}
                    onCheckedChange={(v) => setSelectedAppSettings(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">App Settings</div>
                    <div className="text-xs text-muted-foreground">
                      Polling intervals, theme, timezone, logging, image cache, upcoming-release timing.
                      Discover homepage layout is a separate option below.
                    </div>
                  </div>
                </label>
              </section>
            )}

            {isAdmin && parsed.payload.discoverLayout && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedDiscoverLayout}
                    onCheckedChange={(v) => setSelectedDiscoverLayout(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">Discover Layout</div>
                    <div className="text-xs text-muted-foreground">
                      Section order, hidden builtin sections, and custom carousels (with their saved filters).
                    </div>
                  </div>
                </label>
              </section>
            )}

            {isAdmin && parsed.payload.twitch && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedTwitch}
                    onCheckedChange={(v) => setSelectedTwitch(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">Twitch</div>
                    <div className="text-xs text-muted-foreground">
                      Settings, rules and {parsed.payload.twitch.subscriptions?.length ?? 0} subscription(s).
                    </div>
                  </div>
                </label>
              </section>
            )}

            {isAdmin && parsed.payload.youtube && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedYoutube}
                    onCheckedChange={(v) => setSelectedYoutube(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">YouTube</div>
                    <div className="text-xs text-muted-foreground">
                      Settings, rules, {parsed.payload.youtube.subscriptions?.length ?? 0} channel(s) and {parsed.payload.youtube.playlists?.length ?? 0} playlist(s).
                    </div>
                  </div>
                </label>
              </section>
            )}

            {isAdmin && parsed.payload.cleanup && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedCleanup}
                    onCheckedChange={(v) => setSelectedCleanup(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">Cleanup</div>
                    <div className="text-xs text-muted-foreground">
                      Queue &amp; download cleaner configs plus {(parsed.payload.cleanup.stallRules?.length ?? 0)
                      + (parsed.payload.cleanup.slowRules?.length ?? 0)
                      + (parsed.payload.cleanup.seedingRules?.length ?? 0)} rule(s). Replaces existing rules.
                    </div>
                    {!readingCleaners && cleanersTurnedOn.length > 0 && (
                      <div className="mt-1 text-xs text-amber-600 dark:text-amber-500">
                        Turns on automatic deletion for the {cleanersTurnedOn.map((c) => CLEANER_NAMES[c]).join(' and ')}.
                        You&apos;ll be asked to confirm.
                      </div>
                    )}
                  </div>
                </label>
              </section>
            )}

            {isAdmin && parsed.payload.dashboardLayouts && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedDashboardLayouts}
                    onCheckedChange={(v) => setSelectedDashboardLayouts(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">Dashboard Layouts</div>
                    <div className="text-xs text-muted-foreground">
                      {parsed.payload.dashboardLayouts.layouts.length} layout(s).
                      Built-ins updated in place; user layouts upserted by name. Existing user layouts not in the file are kept.
                    </div>
                  </div>
                </label>
              </section>
            )}

            {parsed.payload.watchlist && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedWatchlist}
                    onCheckedChange={(v) => setSelectedWatchlist(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">Watchlist</div>
                    <div className="text-xs text-muted-foreground">
                      {parsed.payload.watchlist.items.length} item(s) and {parsed.payload.watchlist.tags.length} tag(s).
                      Merged with existing watchlist; items match on (source, externalId, mediaType).
                    </div>
                  </div>
                </label>
              </section>
            )}

            {parsed.payload.scheduledAlerts && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedScheduledAlerts}
                    onCheckedChange={(v) => setSelectedScheduledAlerts(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">Scheduled alerts</div>
                    <div className="text-xs text-muted-foreground">
                      {parsed.payload.scheduledAlerts.alerts.length} release reminder(s), restored to your account.
                      Already-covered and past reminders are skipped.
                    </div>
                  </div>
                </label>
              </section>
            )}

            {isAdmin && parsed.payload.animeMappings && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedAnimeMappings}
                    onCheckedChange={(v) => setSelectedAnimeMappings(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">Anime mappings</div>
                    <div className="text-xs text-muted-foreground">
                      {parsed.payload.animeMappings.mappings.length} Sonarr ↔ AniList mapping(s).
                      Re-attached by Sonarr instance label (falls back to the default instance).
                    </div>
                  </div>
                </label>
              </section>
            )}

            {isAdmin && parsed.payload.users && (
              <section>
                <label className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={selectedUsers}
                    onCheckedChange={(v) => setSelectedUsers(v === true)}
                  />
                  <div>
                    <div className="text-sm font-medium">Users &amp; accounts</div>
                    <div className="text-xs text-muted-foreground">
                      {parsed.payload.users.accounts.length} account(s) with roles, permissions, per-user settings,
                      and (v2 exports) each user&apos;s watchlist, scheduled alerts &amp; personal dashboard layouts.
                      {parsed.payload.users.accounts.some((a) => typeof a.passwordHash === 'string' && a.passwordHash.length > 0)
                        ? ' Includes password hashes.'
                        : ' No passwords in file — accounts without an existing one need an admin to set it.'}
                    </div>
                  </div>
                </label>
                {/* Applies to "Replace everything" too, so it shows while unticked. */}
                <RadioGroup label="How to import user accounts" className="mt-3 space-y-2">
                  {USERS_MODE_OPTIONS.map((option) => (
                    <UsersModeOption
                      key={option.mode}
                      selected={usersMode === option.mode}
                      disabled={importing}
                      onSelect={() => setUsersMode(option.mode)}
                      title={option.title}
                      description={option.description}
                    />
                  ))}
                </RadioGroup>
                {usersModeWarnings.length > 0 && (
                  <div className="mt-2 space-y-2" data-testid="users-mode-warnings">
                    {usersModeWarnings.map((w) => <AmberNote key={w}>{w}</AmberNote>)}
                  </div>
                )}
              </section>
            )}

            {isAdmin && parsed.availableServices.length > 0 && (
              <section>
                <div className="text-sm font-medium mb-2">
                  Service Connections
                  {!parsed.payload.includesSecrets && (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      (no keys in file — existing keys preserved)
                    </span>
                  )}
                </div>
                <div className="space-y-2 ml-1">
                  {parsed.availableServices.map((type) => (
                    <label key={type} className="flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={selectedServices.has(type)}
                        onCheckedChange={() => toggleService(type)}
                      />
                      <span className="text-sm">{SERVICE_TYPE_LABELS[type]}</span>
                    </label>
                  ))}
                </div>
              </section>
            )}

            {isAdmin && availableNotifDevices.length > 0 && (
              <section>
                <div className="text-sm font-medium mb-2">Notification Preferences</div>
                <p className="text-xs text-muted-foreground mb-2">
                  Apply rules from this source device to the current browser.
                </p>
                <Select
                  value={selectedSourceDevice}
                  onValueChange={setSelectedSourceDevice}
                  disabled={!currentEndpoint}
                >
                  <SelectTrigger aria-label="Source device" className="w-full">
                    <SelectValue placeholder="Select a source device…" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">Don&apos;t import notification prefs</SelectItem>
                    {availableNotifDevices.map((d) => (
                      <SelectItem key={d.deviceName} value={d.deviceName}>
                        {d.deviceName} ({d.rules.length} rules)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {currentEndpoint === null && (
                  <p className="text-xs text-amber-400 light:text-amber-700 mt-2">
                    No push subscription on this browser. Enable notifications first to import these.
                  </p>
                )}
              </section>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={importing}>
            Cancel
          </Button>
          {parsed && (
            <>
              <Button variant="outline" onClick={() => requestImport(true)} disabled={importing}>
                Replace everything
              </Button>
              <Button onClick={() => requestImport(false)} disabled={importing || !hasSelection}>
                {importing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Apply selected
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
      <Dialog open={pendingConfirm !== null} onOpenChange={(o) => { if (!o) setPendingConfirm(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Overwrite credentials &amp; accounts?</DialogTitle>
            <DialogDescription>
              This will overwrite existing data with values from the import file — service connection API keys and/or user accounts (roles, status, permissions, and any included passwords). Continue?
            </DialogDescription>
          </DialogHeader>
          {pendingConfirm && importsUsers(pendingConfirm.replaceAll) && (
            <div className="space-y-2 text-sm">
              <p>
                User accounts: <span className="font-medium">{USERS_MODE_OPTIONS.find((o) => o.mode === usersMode)?.title}</span>
              </p>
              {usersModeWarnings.map((w) => <AmberNote key={w}>{w}</AmberNote>)}
            </div>
          )}
          {pendingConfirm && needsStepUp(pendingConfirm.replaceAll) && (
            <StepUpFields
              stepUp={stepUp}
              reason={importsUsers(pendingConfirm.replaceAll) ? 'User accounts can include admins and their passwords.' : 'A new Jellyfin address decides who can sign in with Jellyfin.'}
            />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingConfirm(null)} disabled={importing}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                const replaceAll = pendingConfirm?.replaceAll ?? false;
                setPendingConfirm(null);
                confirmCleanupThenImport(replaceAll);
              }}
              disabled={importing || (pendingConfirm !== null && needsStepUp(pendingConfirm.replaceAll) && !stepUp.ready)}
            >
              {importing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Continue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {pendingCleanup && (
        <AutoCleanupConfirmDialog
          open
          onOpenChange={(o) => { if (!o) setPendingCleanup(null); }}
          cleaner={pendingCleanup.cleaners[0]}
          intervalMinutes={importedCleaner(pendingCleanup.cleaners[0] === 'queue'
            ? fileCleanup?.queueConfig
            : fileCleanup?.downloadConfig)?.intervalMinutes ?? 60}
          busy={importing}
          onConfirm={confirmCleaner}
        />
      )}
    </Dialog>
  );
}

// The same option card as Add torrent's destination choice.
function UsersModeOption({ selected, disabled, onSelect, title, description }: {
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  title: string;
  description: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={`press-feedback flex min-h-11 w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors disabled:opacity-60 ${selected ? 'border-primary bg-primary/5' : 'border-border hover:bg-accent/40'}`}
    >
      <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-primary' : 'border-muted-foreground'}`}>
        {selected && <span className="h-2 w-2 rounded-full bg-primary" />}
      </span>
      <span className="space-y-0.5">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{description}</span>
      </span>
    </button>
  );
}
