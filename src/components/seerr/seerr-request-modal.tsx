'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { jsonFetcher } from '@/lib/query-fetch';
import { Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Drawer, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useMe } from '@/components/permission-provider';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { readAddDefaults, saveAddDefaults } from '@/lib/add-defaults';
import { unofferedChoices } from '@/lib/seerr-choices';
import { SEERR_MEDIA_STATUS, type SeerrMediaStatus, type SeerrServiceData, type SeerrSeasonInfo } from '@/types/seerr';

// 'approve-pending' approves a Helprr-side pending request (creates it in Seerr).
export type RequestModalMode = 'create' | 'approve' | 'edit' | 'approve-pending';

interface SeerrRequestModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: RequestModalMode;
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  title: string;
  /** Required for approve/edit (Seerr request id). */
  requestId?: number;
  /** Required for 'approve-pending' (Helprr PendingRequest id). */
  pendingId?: string;
  /** The options are those of a 4K server. */
  is4k?: boolean;
  /** Pre-fill (approve/edit) from the existing request. */
  initialSeasons?: number[];
  initialProfileId?: number | null;
  initialRootFolder?: string | null;
  /** The request's own server, whose options are shown. */
  initialServerId?: number | null;
  /** Shown only when it can need a choice: a member can have sent it past the sheet. */
  initialLanguageProfileId?: number | null;
  initialTags?: number[];
  initialRequestedById?: number | null;
  onDone?: () => void;
}

interface SeerrUserOption {
  id: number;
  name: string;
}

function statusLabel(status: SeerrMediaStatus | null): string {
  switch (status) {
    case SEERR_MEDIA_STATUS.PENDING:
      return 'Pending';
    case SEERR_MEDIA_STATUS.PROCESSING:
      return 'Processing';
    case SEERR_MEDIA_STATUS.PARTIALLY_AVAILABLE:
      return 'Partially Available';
    case SEERR_MEDIA_STATUS.AVAILABLE:
      return 'Available';
    default:
      return 'Not Requested';
  }
}

const TITLES: Record<RequestModalMode, (mt: 'movie' | 'tv') => string> = {
  create: (mt) => (mt === 'movie' ? 'Request Movie' : 'Request Series'),
  approve: () => 'Pending Request',
  edit: () => 'Edit Request',
  'approve-pending': () => 'Pending Request',
};

// The Select value for "whatever Seerr uses itself", sent as null. Not for a request
// already in Seerr: an edit cannot empty a choice there, it would keep the old one.
const SEERR_DEFAULT = 'default';

/** Under a choice Seerr does not offer: what the member chose, and what to do about it. */
function UnofferedNote({ id, chosen, serverGone, open }: { id: string; chosen: string; serverGone: boolean; open: boolean }) {
  return (
    <p id={id} className={`line-clamp-3 break-words text-xs ${open ? 'text-destructive' : 'text-muted-foreground'}`}>
      {`Requested with ${chosen}${serverGone ? ' on that server' : ', which Seerr does not offer'}.${open ? ' Choose again.' : ''}`}
    </p>
  );
}

export function SeerrRequestModal({
  open,
  onOpenChange,
  mode,
  mediaType,
  tmdbId,
  title,
  requestId,
  pendingId,
  is4k = false,
  initialSeasons,
  initialServerId,
  initialProfileId,
  initialRootFolder,
  initialLanguageProfileId,
  initialTags,
  initialRequestedById,
  onDone,
}: SeerrRequestModalProps) {
  const me = useMe();
  // A bottom drawer on phones, like Helprr's other sheets; a dialog on wider screens.
  const isMobile = useIsMobile();
  const isAdmin = me?.role === 'admin';
  const isTv = mediaType === 'tv';
  const service = isTv ? 'sonarr' : 'radarr';
  const rememberScope = `seerr-${service}` as const;

  // Form state.
  const [selectedSeasons, setSelectedSeasons] = useState<Set<number>>(new Set(initialSeasons ?? []));
  const [profileId, setProfileId] = useState<number | null>(initialProfileId ?? null);
  const [rootFolder, setRootFolder] = useState<string | null>(initialRootFolder ?? null);
  const [languageProfileId, setLanguageProfileId] = useState<number | null>(initialLanguageProfileId ?? null);
  const [tags, setTags] = useState<number[]>(initialTags ?? []);
  // Which of the member's choices the admin has replaced (or, for a tag, removed).
  const [replaced, setReplaced] = useState<Set<string>>(new Set());
  const [requestAs, setRequestAs] = useState<number | null>(initialRequestedById ?? null);
  const [submitting, setSubmitting] = useState(false);

  const serviceParams = new URLSearchParams({
    ...(is4k ? { is4k: 'true' } : {}),
    ...(initialServerId != null ? { serverId: String(initialServerId) } : {}),
  }).toString();
  const serviceQuery = useQuery({
    queryKey: ['seerr', 'service', service, is4k, initialServerId ?? null],
    queryFn: jsonFetcher<SeerrServiceData>(`/api/seerr/service/${service}${serviceParams ? `?${serviceParams}` : ''}`),
    enabled: open,
  });
  const seasonsQuery = useQuery({
    queryKey: ['seerr', 'tv', tmdbId, is4k],
    queryFn: jsonFetcher<{ seasons: SeerrSeasonInfo[] }>(`/api/seerr/tv/${tmdbId}${is4k ? '?is4k=true' : ''}`),
    enabled: open && isTv,
  });
  const usersQuery = useQuery({
    queryKey: ['seerr', 'users'],
    queryFn: jsonFetcher<{ results?: Array<{ id: number; displayName?: string; username?: string }> }>(
      '/api/seerr/users?take=100',
    ),
    enabled: open && isAdmin,
  });

  const serviceData = serviceQuery.data ?? null;
  // Sends a request already in Seerr to another server than it has: its own is gone
  // there, or none was stored. What it has belongs to the old one.
  const movesServer = (mode === 'approve' || mode === 'edit')
    && serviceData?.serverId != null && serviceData.serverId !== (initialServerId ?? null);
  // The request's choices that Seerr does not offer (any more). Each stays on
  // screen until the approver replaces it; the server refuses them too.
  const unoffered = (mode === 'approve-pending' || movesServer) && serviceData
    ? unofferedChoices(serviceData, {
        serverId: initialServerId,
        profileId: initialProfileId,
        rootFolder: initialRootFolder,
        languageProfileId: initialLanguageProfileId,
        tags: initialTags,
      })
    : {};
  const serverGone = unoffered.serverId != null;
  const profileOpen = unoffered.profileId != null && !replaced.has('profile');
  const folderOpen = !!unoffered.rootFolder && !replaced.has('folder');
  // Sonarr 4 has no language profiles, so a request moved to one has nothing to choose.
  const languageShown = serviceData != null && initialLanguageProfileId != null
    && (mode === 'approve-pending' || (unoffered.languageProfileId != null && serviceData.languageProfiles.length > 0));
  const languageOpen = languageShown && unoffered.languageProfileId != null && !replaced.has('language');
  const openTags = (unoffered.tags ?? []).filter((id) => tags.includes(id) && !replaced.has(`tag-${id}`));
  const markReplaced = (choice: string) => setReplaced((prev) => new Set(prev).add(choice));
  const seasonsInfo = useMemo(() => seasonsQuery.data?.seasons ?? [], [seasonsQuery.data]);
  const users: SeerrUserOption[] = useMemo(
    () =>
      (usersQuery.data?.results ?? []).map((u) => ({
        id: u.id,
        name: u.displayName || u.username || `User ${u.id}`,
      })),
    [usersQuery.data],
  );

  const loading =
    serviceQuery.isLoading || (isTv && seasonsQuery.isLoading) || (isAdmin && usersQuery.isLoading);

  // Any of the option fetches failing matches the old single catch toast.
  useEffect(() => {
    if (serviceQuery.isError || seasonsQuery.isError || usersQuery.isError) {
      toast.error('Failed to load request options');
    }
  }, [serviceQuery.isError, seasonsQuery.isError, usersQuery.isError]);

  // Fit the form to what Seerr offers, whenever that arrives or changes while the
  // sheet is open. A choice still offered is kept, so a background refetch does
  // not undo it; one no longer offered, or made for another server, goes back to
  // the request's own (marked below when Seerr does not offer it either) or to
  // the default. A new request starts from the last profile/folder requested on
  // this Seerr server while it still offers them, then Seerr's own default.
  const isNewRequest = initialTags == null;
  const [fittedTo, setFittedTo] = useState<SeerrServiceData | null>(null);
  if (!open && fittedTo) setFittedTo(null);
  if (open && serviceData && fittedTo !== serviceData) {
    const first = fittedTo === null;
    // The requests already in Seerr keep what they have there, on the server they have.
    const fits = mode === 'create' || mode === 'approve-pending' || movesServer;
    const moved = fits && !first && fittedTo.serverId !== serviceData.serverId;
    const gone = fits ? unofferedChoices(serviceData, { profileId, rootFolder, languageProfileId, tags }) : {};
    const remembered = mode === 'create'
      ? readAddDefaults(rememberScope, serviceData.serverId != null ? String(serviceData.serverId) : null)
      : {};
    const stillReplaced = new Set(moved ? [] : replaced);
    setFittedTo(serviceData);

    let profile = profileId;
    if (moved || gone.profileId != null) {
      profile = initialProfileId ?? null;
      stillReplaced.delete('profile');
    }
    if (profile == null && initialProfileId == null) {
      profile = serviceData.profiles.find((p) => String(p.id) === remembered.profileId)?.id ?? serviceData.defaultProfileId;
    }
    setProfileId(profile);

    let folder = rootFolder;
    if (moved || gone.rootFolder) {
      folder = initialRootFolder ?? null;
      stillReplaced.delete('folder');
    }
    if (folder == null && !initialRootFolder) {
      folder = serviceData.rootFolders.find((r) => r.path === remembered.rootFolder)?.path ?? serviceData.defaultRootFolder;
    }
    setRootFolder(folder);

    if (moved || gone.languageProfileId != null) {
      setLanguageProfileId(initialLanguageProfileId ?? null);
      stillReplaced.delete('language');
    }

    // Only auto-fill default tags for a NEW request (initialTags nullish). An
    // existing request opened with an explicit [] tags must stay tagless.
    const kept = moved
      ? initialTags ?? []
      : tags.filter((id) => !gone.tags?.includes(id) || initialTags?.includes(id));
    setTags(isNewRequest && (first || moved) && kept.length === 0 ? serviceData.defaultTags : kept);
    setReplaced(stillReplaced);
  }

  // Request as the user's own Seerr account by default, also when their
  // identity arrives after the service data. Its own effect, so that arrival
  // does not seed the tags again (an emptied selection looks unseeded).
  const ownSeerrUserId = me?.seerrUserId;
  useEffect(() => {
    if (!open || !serviceQuery.data) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default request-as to the linked Seerr user only while no user is selected
    setRequestAs((prev) => {
      if (prev != null) return prev;
      const own = ownSeerrUserId ? Number.parseInt(ownSeerrUserId, 10) : NaN;
      return Number.isInteger(own) ? own : prev;
    });
  }, [open, serviceQuery.data, ownSeerrUserId]);

  const selectableSeasons = useMemo(
    () => seasonsInfo.filter((s) => s.status !== SEERR_MEDIA_STATUS.AVAILABLE),
    [seasonsInfo]
  );
  const allSelected = selectableSeasons.length > 0 && selectableSeasons.every((s) => selectedSeasons.has(s.seasonNumber));

  function toggleSeason(n: number) {
    setSelectedSeasons((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
  }
  function toggleAll() {
    setSelectedSeasons((prev) => {
      if (selectableSeasons.every((s) => prev.has(s.seasonNumber))) return new Set();
      return new Set(selectableSeasons.map((s) => s.seasonNumber));
    });
  }

  function toggleTag(id: number) {
    setTags((prev) => (prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]));
  }

  const seasonsPayload = useMemo(
    () => [...selectedSeasons].sort((a, b) => a - b),
    [selectedSeasons]
  );

  const canSubmit =
    !submitting && !loading
    && !profileOpen && !folderOpen && !languageOpen && openTags.length === 0
    && (!isTv || mode !== 'create' || seasonsPayload.length > 0);

  async function submit() {
    setSubmitting(true);
    try {
      const overrides: Record<string, unknown> = {
        mediaType,
        ...(serviceData?.serverId != null ? { serverId: serviceData.serverId } : {}),
        ...(profileId != null ? { profileId } : {}),
        ...(rootFolder ? { rootFolder } : {}),
        ...(movesServer && languageShown ? { languageProfileId } : {}),
        tags,
        ...(isAdmin && requestAs != null ? { requestAs } : {}),
      };
      if (isTv) overrides.seasons = seasonsPayload;
      // For a choice left out, the server uses the member's; null is Seerr's default.
      if (mode === 'approve-pending') {
        Object.assign(overrides, { profileId, rootFolder, languageProfileId });
        if (serviceData) overrides.serverId = serviceData.serverId;
      }

      let res: Response;
      if (mode === 'create') {
        res = await fetch('/api/seerr/requests', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...overrides, tmdbId }),
        });
      } else if (mode === 'approve') {
        res = await fetch(`/api/seerr/requests/${requestId}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(overrides),
        });
      } else if (mode === 'approve-pending') {
        res = await fetch(`/api/seerr/pending-requests/${pendingId}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(overrides),
        });
      } else {
        res = await fetch(`/api/seerr/requests/${requestId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(overrides),
        });
      }

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(data.error ?? 'Request failed');
        // Seerr may have stopped offering a choice since this sheet opened: load what it offers now.
        if (res.status === (mode === 'approve-pending' ? 409 : 400)) {
          void serviceQuery.refetch();
        }
        return;
      }
      // A member's create can be held for approval (gate) → distinct toast.
      if (mode === 'create') {
        saveAddDefaults(rememberScope, serviceData?.serverId != null ? String(serviceData.serverId) : null, {
          ...(profileId != null ? { profileId: String(profileId) } : {}),
          ...(rootFolder ? { rootFolder } : {}),
        });
        const data = (await res.json().catch(() => ({}))) as { pending?: boolean };
        toast.success(data.pending ? 'Submitted for approval' : 'Requested');
      } else {
        toast.success(mode === 'edit' ? 'Saved' : 'Approved');
      }
      onOpenChange(false);
      onDone?.();
    } catch {
      toast.error('Request failed');
    } finally {
      setSubmitting(false);
    }
  }

  const submitLabel =
    mode === 'approve' || mode === 'approve-pending'
      ? 'Approve Request'
      : mode === 'edit'
        ? 'Save'
        : isTv
          ? seasonsPayload.length > 0
            ? `Request ${seasonsPayload.length} Season${seasonsPayload.length === 1 ? '' : 's'}`
            : 'Select Season(s)'
          : 'Request';

  const availableTagOptions = (serviceData?.tags ?? []).filter((t) => !tags.includes(t.id));

  const heading = (
    <>
      {TITLES[mode](mediaType)}
      <span className="block text-base font-normal text-muted-foreground">{title}{is4k ? ' · 4K' : ''}</span>
    </>
  );
  const body = loading ? (
    <div className="py-10 text-center">
      <Loader2 className="h-6 w-6 animate-spin mx-auto" />
    </div>
  ) : (
    <div className="space-y-5">
      {isTv && seasonsInfo.length > 0 && (
        <div className="rounded-lg border border-border overflow-hidden">
          <div className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-3 bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground">
            <Switch checked={allSelected} onCheckedChange={toggleAll} aria-label="Select all seasons" />
            <span>SEASON</span>
            <span># EPISODES</span>
            <span className="text-right">STATUS</span>
          </div>
          {seasonsInfo.map((s) => {
            const available = s.status === SEERR_MEDIA_STATUS.AVAILABLE;
            return (
              <div
                key={s.seasonNumber}
                className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-3 border-t border-border px-3 py-2.5 text-sm"
              >
                <Switch
                  checked={selectedSeasons.has(s.seasonNumber)}
                  onCheckedChange={() => toggleSeason(s.seasonNumber)}
                  disabled={available}
                  aria-label={`Season ${s.seasonNumber}`}
                />
                <span>Season {s.seasonNumber}</span>
                <span className="text-muted-foreground">{s.episodeCount}</span>
                <span className="text-right">
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">
                    {statusLabel(s.status)}
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="space-y-4">
        <p className="text-sm font-semibold">Advanced</p>

        {serverGone && (
          <p className="text-xs text-muted-foreground">
            Requested on a server Seerr does not offer. {mode === 'edit' ? 'Saving' : 'Approving'} sends it to the default server.
          </p>
        )}

        {((serviceData?.profiles.length ?? 0) > 0 || unoffered.profileId != null) && (
          <div className="space-y-1.5">
            <Label>Quality Profile</Label>
            <Select
              value={profileOpen ? '' : profileId != null ? String(profileId) : unoffered.profileId != null ? SEERR_DEFAULT : undefined}
              onValueChange={(v) => {
                setProfileId(v === SEERR_DEFAULT ? null : Number(v));
                markReplaced('profile');
              }}
            >
              <SelectTrigger
                aria-label="Quality Profile"
                aria-invalid={profileOpen || undefined}
                aria-describedby={unoffered.profileId != null ? 'unoffered-profile' : undefined}
              >
                <SelectValue placeholder={profileOpen ? 'Choose a profile' : 'Default'} />
              </SelectTrigger>
              <SelectContent>
                {unoffered.profileId != null && !movesServer && <SelectItem value={SEERR_DEFAULT}>Seerr&apos;s default</SelectItem>}
                {serviceData?.profiles.map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {unoffered.profileId != null && (
              <UnofferedNote id="unoffered-profile" chosen={`profile ${unoffered.profileId}`} serverGone={serverGone} open={profileOpen} />
            )}
          </div>
        )}

        {((serviceData?.rootFolders.length ?? 0) > 1 || unoffered.rootFolder) && (
          <div className="space-y-1.5">
            <Label>Root Folder</Label>
            <Select
              value={folderOpen ? '' : rootFolder ?? (unoffered.rootFolder ? SEERR_DEFAULT : undefined)}
              onValueChange={(v) => {
                setRootFolder(v === SEERR_DEFAULT ? null : v);
                markReplaced('folder');
              }}
            >
              <SelectTrigger
                aria-label="Root Folder"
                aria-invalid={folderOpen || undefined}
                aria-describedby={unoffered.rootFolder ? 'unoffered-folder' : undefined}
              >
                <SelectValue placeholder={folderOpen ? 'Choose a folder' : 'Default'} />
              </SelectTrigger>
              <SelectContent>
                {unoffered.rootFolder && !movesServer && <SelectItem value={SEERR_DEFAULT}>Seerr&apos;s default</SelectItem>}
                {serviceData?.rootFolders.map((r) => (
                  <SelectItem key={r.id} value={r.path}>
                    {r.path}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {unoffered.rootFolder && (
              <UnofferedNote id="unoffered-folder" chosen={unoffered.rootFolder} serverGone={serverGone} open={folderOpen} />
            )}
          </div>
        )}

        {/* The request sheet offers no language profile, so this one was sent past it. */}
        {languageShown && (
          <div className="space-y-1.5">
            <Label>Language Profile</Label>
            <Select
              value={languageOpen ? '' : languageProfileId != null ? String(languageProfileId) : SEERR_DEFAULT}
              onValueChange={(v) => {
                setLanguageProfileId(v === SEERR_DEFAULT ? null : Number(v));
                markReplaced('language');
              }}
            >
              <SelectTrigger
                aria-label="Language Profile"
                aria-invalid={languageOpen || undefined}
                aria-describedby={unoffered.languageProfileId != null ? 'unoffered-language' : undefined}
              >
                <SelectValue placeholder="Choose a language profile" />
              </SelectTrigger>
              <SelectContent>
                {!movesServer && <SelectItem value={SEERR_DEFAULT}>Seerr&apos;s default</SelectItem>}
                {serviceData.languageProfiles.map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {unoffered.languageProfileId != null && (
              <UnofferedNote id="unoffered-language" chosen={`language profile ${unoffered.languageProfileId}`} serverGone={serverGone} open={languageOpen} />
            )}
          </div>
        )}

        {((serviceData?.tags.length ?? 0) > 0 || unoffered.tags) && (
          <div className="space-y-1.5">
            <Label>Tags</Label>
            <div className="flex flex-wrap items-center gap-1.5">
              {openTags.map((id) => (
                <button
                  key={`unoffered-${id}`}
                  type="button"
                  aria-label={`Remove tag ${id}, which Seerr does not offer`}
                  onClick={() => {
                    setTags((prev) => prev.filter((t) => t !== id));
                    markReplaced(`tag-${id}`);
                  }}
                  className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive"
                >
                  Tag {id}
                  <X className="h-3 w-3" />
                </button>
              ))}
              {tags.filter((id) => !openTags.includes(id)).map((id) => {
                const t = serviceData?.tags.find((x) => x.id === id);
                if (!t) return null;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => toggleTag(id)}
                    className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-xs text-primary"
                  >
                    {t.label}
                    <X className="h-3 w-3" />
                  </button>
                );
              })}
              {availableTagOptions.length > 0 && (
                <Select value="" onValueChange={(v) => toggleTag(Number(v))}>
                  <SelectTrigger aria-label="Add tag" className="h-7 w-auto gap-1 px-2 text-xs">
                    <SelectValue placeholder="+ Add tag" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableTagOptions.map((t) => (
                      <SelectItem key={t.id} value={String(t.id)}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            {openTags.length > 0 && (
              <p className="text-xs text-destructive">
                {serverGone ? 'Red tags belong to that server. Remove them.' : 'Seerr does not offer the red tags. Remove them.'}
              </p>
            )}
          </div>
        )}

        {isAdmin && users.length > 0 && (
          <div className="space-y-1.5">
            <Label>Request As</Label>
            <Select
              value={requestAs != null ? String(requestAs) : undefined}
              onValueChange={(v) => setRequestAs(Number(v))}
            >
              <SelectTrigger aria-label="Request as">
                <SelectValue placeholder="Select user" />
              </SelectTrigger>
              <SelectContent>
                {users.map((u) => (
                  <SelectItem key={u.id} value={String(u.id)}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
    </div>
  );
  const cancelButton = (
    <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
      {mode === 'create' ? 'Cancel' : 'Close'}
    </Button>
  );
  const submitButton = (
    <Button onClick={submit} disabled={!canSubmit}>
      {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
      {submitLabel}
    </Button>
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent>
          <DrawerHeader className="text-left">
            <DrawerTitle>{heading}</DrawerTitle>
          </DrawerHeader>
          <div className="flex-1 min-h-0 overflow-y-auto px-4">{body}</div>
          <DrawerFooter>
            {submitButton}
            {cancelButton}
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
        </DialogHeader>

        {body}

        <DialogFooter>
          {cancelButton}
          {submitButton}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
