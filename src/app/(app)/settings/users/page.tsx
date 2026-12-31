'use client';

import { Fragment, useState, useEffect, useRef } from 'react';
import Link from '@/components/ui/app-link';
import { ChevronLeft, Copy, KeyRound, Link2, Loader2, Pencil, Plus, Share, Trash2 } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { jsonFetcher, ApiError } from '@/lib/query-fetch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { GroupedSection } from '@/components/settings/grouped-section';
import { QuickContextMenu } from '@/components/ui/quick-context-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { CAPABILITY_GROUPS, type Capability } from '@/lib/capabilities';
import { API_TOKEN_SCOPES } from '@/lib/api-token-scopes';
import { API_TOKENS_KEY } from '@/components/settings/api-tokens-section';
import {
  LOCAL_PASSWORD_MIN_LENGTH,
  localPasswordValidationError,
} from '@/lib/password-policy';
import { useMe } from '@/components/permission-provider';
import { StepUpFields, StepUpRefusal, isStepUpRefusal, useStepUp } from '@/components/settings/step-up-fields';
import { formatDate, formatDateTime } from '@/lib/date-format';
import { skipAutoFocusOnTouch } from '@/lib/touch-autofocus';

interface SafeUser {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  status: 'active' | 'pending' | 'disabled';
  template: string;
  jellyfinUserId: string | null;
  seerrUserId: string | null;
  hasPassword: boolean;
  hasJellyfinLink: boolean;
  hasJellyfinConnection: boolean;
  twoStepEnabled: boolean;
  createdAt: string;
  /** The outstanding invite or reset link, if any; its token is never sent again. */
  passwordLink: { purpose: 'invite' | 'reset'; expiresAt: string } | null;
}

/** A link just made: the only time its token is known to the browser. */
interface IssuedLink {
  token: string;
  purpose: 'invite' | 'reset';
  expiresAt: string;
  /** The configured APP_ORIGIN; null or missing: this page's own address. */
  origin?: string | null;
}

interface ExternalUser {
  id: string;
  name: string;
}

const NONE = '__none__';

function formatExpiry(iso: string): string {
  return formatDateTime(iso);
}

function linkIsLive(link: SafeUser['passwordLink']): boolean {
  return link !== null && new Date(link.expiresAt).getTime() > Date.now();
}

function linkSummary(link: SafeUser['passwordLink']): string {
  if (!link) return '';
  const name = link.purpose === 'invite' ? 'invite' : 'reset link';
  return linkIsLive(link) ? ` · ${name} out` : ` · ${name} expired`;
}

export default function UsersAdminPage() {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<SafeUser | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<SafeUser | null>(null);
  const me = useMe();

  const {
    data: users = null,
    isError,
    error: queryError,
  } = useQuery({
    queryKey: queryKeys.users(),
    queryFn: jsonFetcher<SafeUser[]>('/api/users'),
    // A link is used on someone else's phone: look again now and then while
    // one is out, so "invite out" turns into the account without a reload.
    refetchInterval: (query) =>
      query.state.data?.some((u) => u.passwordLink && linkIsLive(u.passwordLink)) ? 15_000 : false,
  });
  const error = isError
    ? queryError instanceof ApiError
      ? `HTTP ${queryError.status}`
      : queryError instanceof Error
        ? queryError.message
        : 'Failed to load users'
    : null;

  const deleteMutation = useMutation({
    mutationFn: async (user: SafeUser) => {
      const res = await fetch(`/api/users/${user.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new ApiError(res.status, data.error ?? 'Failed to delete user');
      }
    },
    onSuccess: (_data, user) => {
      toast.success(`Deleted ${user.displayName}`);
      setConfirmDelete(null);
      queryClient.invalidateQueries({ queryKey: queryKeys.users() });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Failed to delete user'),
  });

  // Your own two-step sign-in, from the list: giving admin asks for a code while it is on.
  const myTwoStep = users?.find((u) => u.id === me?.id)?.twoStepEnabled === true;

  function handleDelete(user: SafeUser) {
    return deleteMutation.mutateAsync(user).catch(() => {});
  }

  return (
    <div className="animate-content-in pb-12">
      <div className="px-1 pt-1 pb-2">
        <Link
          href="/settings"
          className="inline-flex items-center gap-1 text-sm text-primary -ml-1 min-h-[44px] px-1"
        >
          <ChevronLeft className="h-5 w-5" />
          Settings
        </Link>
      </div>

      <div className="px-4 mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Users</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Household members, roles, and per-page permissions.
          </p>
        </div>
        <Button size="sm" onClick={() => setCreating(true)}>
          <Plus className="mr-2 h-4 w-4" />
          Add
        </Button>
      </div>

      {error && (
        <GroupedSection>
          <div className="px-4 py-3 text-sm text-red-400 light:text-red-700">{error}</div>
        </GroupedSection>
      )}

      {users === null && !error ? (
        <GroupedSection>
          <div className="px-4 py-6 text-center text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2" />
            Loading users…
          </div>
        </GroupedSection>
      ) : (
        <GroupedSection>
          {users?.map((u) => (
            <QuickContextMenu
              key={u.id}
              label={`${u.displayName} actions`}
              actions={[
                {
                  id: 'edit',
                  label: 'Edit user',
                  icon: <Pencil />,
                  onSelect: () => setEditing(u),
                },
                {
                  id: 'delete',
                  label: 'Delete user',
                  icon: <Trash2 />,
                  destructive: true,
                  disabled: deleteMutation.isPending,
                  onSelect: () => setConfirmDelete(u),
                },
              ]}
            >
              <button
                className="grouped-row w-full text-left hover:bg-foreground/[0.03] transition-colors"
                onClick={() => setEditing(u)}
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium truncate">
                    {u.displayName}{' '}
                    <span className="text-muted-foreground font-normal">@{u.username}</span>
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    {/* Only the role is capitalised: "Admin · two-step on", not "Two-Step On". */}
                    {u.role.charAt(0).toUpperCase() + u.role.slice(1)}
                    {u.status !== 'active' ? ` · ${u.status}` : ''}
                    {linkSummary(u.passwordLink)}
                    {u.twoStepEnabled ? ' · two-step on' : u.hasPassword ? ' · two-step off' : ''}
                    {u.hasJellyfinLink ? ' · Jellyfin linked' : ''}
                    {u.hasJellyfinLink && !u.hasJellyfinConnection ? ' · not connected (cannot watch)' : ''}
                  </div>
                </div>
              </button>
            </QuickContextMenu>
          ))}
          {users?.length === 0 && (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              No users yet.
            </div>
          )}
        </GroupedSection>
      )}

      {creating && (
        <CreateUserDialog
          onClose={() => setCreating(false)}
          myTwoStep={myTwoStep}
          onCreated={() => {
            setCreating(false);
            void queryClient.invalidateQueries({ queryKey: queryKeys.users() });
          }}
        />
      )}

      {editing && (
        <EditUserDialog
          // The list's copy, so a link made or revoked here shows at once.
          user={users?.find((u) => u.id === editing.id) ?? editing}
          myTwoStep={myTwoStep}
          onClose={() => setEditing(null)}
          onSaved={() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.users() });
          }}
          onRequestDelete={(u) => {
            setEditing(null);
            setConfirmDelete(u);
          }}
        />
      )}

      <ConfirmDialog
        open={confirmDelete !== null}
        onOpenChange={(o) => !o && setConfirmDelete(null)}
        title={confirmDelete ? `Delete ${confirmDelete.displayName}?` : 'Delete user?'}
        description="This removes the account and all of its personal data (watchlist, devices, sessions)."
        confirmLabel="Delete"
        destructive
        onConfirm={() => (confirmDelete ? handleDelete(confirmDelete) : Promise.resolve())}
      />
    </div>
  );
}

function useExternalUsers(open: boolean) {
  // Both services may be unconfigured; the queries tolerate failure and fall
  // back to [] (the global onError only redirects on 401, not 4xx/5xx here —
  // and these endpoints 200 with empty when unconfigured). The `.data ?? []`
  // keeps an unconfigured/erroring service from breaking the dialog.
  const { data: jellyfin } = useQuery({
    queryKey: ['jellyfin', 'users'],
    queryFn: jsonFetcher<{ users?: Array<{ Id?: string; Name?: string }> }>('/api/jellyfin/users'),
    enabled: open,
    retry: false,
    select: (data): ExternalUser[] =>
      (Array.isArray(data?.users) ? data.users : [])
        .filter((u) => u.Id && u.Name)
        .map((u) => ({ id: u.Id as string, name: u.Name as string })),
  });
  const { data: seerr } = useQuery({
    queryKey: ['seerr', 'users'],
    queryFn: jsonFetcher<
      | { results?: Array<{ id?: number; displayName?: string; username?: string }> }
      | Array<{ id?: number; displayName?: string; username?: string }>
    >('/api/seerr/users'),
    enabled: open,
    retry: false,
    select: (raw): ExternalUser[] => {
      const list = Array.isArray(raw) ? raw : raw.results ?? [];
      return list
        .filter((u) => u.id != null)
        .map((u) => ({ id: String(u.id), name: u.displayName || u.username || `User ${u.id}` }));
    },
  });

  return { jellyfin: jellyfin ?? [], seerr: seerr ?? [] };
}

function ExternalLinkFields({
  jellyfinUserId,
  seerrUserId,
  onJellyfin,
  onSeerr,
  disabled,
}: {
  jellyfinUserId: string | null;
  seerrUserId: string | null;
  onJellyfin: (v: string | null) => void;
  onSeerr: (v: string | null) => void;
  disabled?: boolean;
}) {
  const { jellyfin, seerr } = useExternalUsers(true);
  return (
    <>
      <div className="space-y-2">
        <Label>Jellyfin account</Label>
        <Select
          value={jellyfinUserId ?? NONE}
          onValueChange={(v) => onJellyfin(v === NONE ? null : v)}
          disabled={disabled}
        >
          <SelectTrigger aria-label="Jellyfin account">
            <SelectValue placeholder="Not linked" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Not linked</SelectItem>
            {jellyfin.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                {u.name}
              </SelectItem>
            ))}
            {jellyfinUserId && !jellyfin.some((u) => u.id === jellyfinUserId) && (
              <SelectItem value={jellyfinUserId}>{jellyfinUserId} (current)</SelectItem>
            )}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          Enables &quot;Sign in with Jellyfin&quot; and scopes their Jellyfin data.
        </p>
      </div>
      <div className="space-y-2">
        <Label>Seerr account</Label>
        <Select value={seerrUserId ?? NONE} onValueChange={(v) => onSeerr(v === NONE ? null : v)} disabled={disabled}>
          <SelectTrigger aria-label="Seerr account">
            <SelectValue placeholder="Not linked" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Not linked</SelectItem>
            {seerr.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                {u.name}
              </SelectItem>
            ))}
            {seerrUserId && !seerr.some((u) => u.id === seerrUserId) && (
              <SelectItem value={seerrUserId}>{seerrUserId} (current)</SelectItem>
            )}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          Requests are attributed to this Seerr user and counted against their quota.
        </p>
      </div>
    </>
  );
}

/**
 * A freshly made invite or reset link, with ways to pass it on. It is shown
 * once: Helprr keeps only a fingerprint of it, so a lost link is replaced.
 */
function IssuedLinkPanel({ link, username }: { link: IssuedLink; username: string }) {
  // On APP_ORIGIN when it is set, so a link made over the LAN still works for the
  // person it is sent to. The token is in the fragment, which browsers never send to a server.
  const url = `${link.origin || window.location.origin}/invite#${link.token}`;
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy. Select the link and copy it.');
    }
  }

  async function share() {
    try {
      await navigator.share({ title: 'Helprr', url });
    } catch {
      // Dismissed, or the share sheet failed: the link is still on screen.
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <Label htmlFor="issued-link">
        {link.purpose === 'invite' ? `Invite link for @${username}` : `Password reset link for @${username}`}
      </Label>
      <Input id="issued-link" value={url} readOnly onFocus={(e) => e.currentTarget.select()} />
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
          <Copy className="mr-2 h-4 w-4" />
          Copy
        </Button>
        {canShare && (
          <Button type="button" size="sm" variant="outline" onClick={() => void share()}>
            <Share className="mr-2 h-4 w-4" />
            Share
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Works once, until {formatExpiry(link.expiresAt)}.
        {link.purpose === 'reset' && ' Using it signs them out everywhere.'}
        {' '}Send it only to them. It is shown only now; if it gets lost, make a new one.
      </p>
    </div>
  );
}

function CreateUserDialog({
  myTwoStep,
  onClose,
  onCreated,
}: {
  myTwoStep: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  // Default: the person chooses their own password from a link.
  const [invite, setInvite] = useState(true);
  const [issued, setIssued] = useState<{ link: IssuedLink; username: string } | null>(null);
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'member'>('member');
  const [jellyfinUserId, setJellyfinUserId] = useState<string | null>(null);
  const [seerrUserId, setSeerrUserId] = useState<string | null>(null);
  const passwordError = !invite && password ? localPasswordValidationError(password) : null;
  const stepUp = useStepUp(myTwoStep);
  const needsStepUp = role === 'admin';

  const createMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          displayName,
          password: invite ? undefined : password || undefined,
          invite,
          role,
          template: role,
          jellyfinUserId,
          seerrUserId,
          ...(needsStepUp ? stepUp.body() : {}),
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; needsStepUp?: boolean; needsCode?: boolean };
        if (stepUp.onRefused(data, res.status)) throw new StepUpRefusal(data.error);
        throw new ApiError(res.status, data.error ?? 'Failed to create user');
      }
      return (await res.json()) as SafeUser & { linkToken?: string; linkOrigin?: string | null };
    },
    onSuccess: (created) => {
      toast.success('User created');
      if (created.linkToken && created.passwordLink) {
        // Stay open on the link; closing the dialog refreshes the list.
        setIssued({
          link: { token: created.linkToken, ...created.passwordLink, origin: created.linkOrigin },
          username: created.username,
        });
        return;
      }
      onCreated();
    },
    onError: (err) => {
      if (!isStepUpRefusal(err)) toast.error(err instanceof Error ? err.message : 'Failed to create user');
    },
  });
  const busy = createMutation.isPending;

  function submit() {
    if (passwordError) {
      toast.error(passwordError);
      return;
    }
    createMutation.mutate();
  }

  if (issued) {
    return (
      <Dialog open onOpenChange={(o) => !o && onCreated()}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Send the invite</DialogTitle>
          </DialogHeader>
          <IssuedLinkPanel link={issued.link} username={issued.username} />
          <p className="text-xs text-muted-foreground">
            Until they use it, the account is pending and cannot sign in.
          </p>
          <DialogFooter>
            <Button onClick={onCreated}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto" onOpenAutoFocus={skipAutoFocusOnTouch}>
        <DialogHeader>
          <DialogTitle>Add user</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="cu-username">Username</Label>
            <Input id="cu-username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cu-name">Display name</Label>
            <Input id="cu-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <Label htmlFor="cu-invite">Invite link</Label>
              <p className="text-xs text-muted-foreground">
                They open a link and choose their own password. Turn off to set one yourself, or for
                Jellyfin-only sign in.
              </p>
            </div>
            <Switch id="cu-invite" checked={invite} onCheckedChange={setInvite} />
          </div>
          {!invite && (
            <div className="space-y-2">
              <Label htmlFor="cu-pw">Password</Label>
              <Input
                id="cu-pw"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Leave blank for Jellyfin-only sign in"
                minLength={LOCAL_PASSWORD_MIN_LENGTH}
                autoComplete="new-password"
              />
              <p className={passwordError ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                {passwordError ?? `Use at least ${LOCAL_PASSWORD_MIN_LENGTH} characters, or leave blank for Jellyfin-only sign in.`}
              </p>
            </div>
          )}
          <div className="space-y-2">
            <Label>Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as 'admin' | 'member')}>
              <SelectTrigger aria-label="Role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="member">Member</SelectItem>
                <SelectItem value="admin">Admin</SelectItem>
              </SelectContent>
            </Select>
            {needsStepUp && <StepUpFields stepUp={stepUp} reason="A new admin can do everything you can." />}
          </div>
          <ExternalLinkFields
            jellyfinUserId={jellyfinUserId}
            seerrUserId={seerrUserId}
            onJellyfin={(id) => {
              setJellyfinUserId(id);
              // A Jellyfin account signs in with Jellyfin: no invite link needed.
              if (id) setInvite(false);
            }}
            onSeerr={setSeerrUserId}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy || passwordError !== null || (needsStepUp && !stepUp.ready)}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {invite ? 'Create and get link' : 'Create'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface UserPermissions {
  template: string;
  effective: Partial<Record<Capability, boolean>>;
}

type UserDetails = Partial<Pick<SafeUser, 'username' | 'displayName' | 'role' | 'status' | 'jellyfinUserId' | 'seerrUserId'>>;

function EditUserDialog({
  user,
  myTwoStep,
  onClose,
  onSaved,
  onRequestDelete,
}: {
  user: SafeUser;
  myTwoStep: boolean;
  onClose: () => void;
  onSaved: () => void;
  onRequestDelete: (u: SafeUser) => void;
}) {
  const queryClient = useQueryClient();
  // Only what was changed here. The other fields show the list's copy and are
  // not sent, so a page opened before another admin's save cannot undo it.
  const [edits, setEdits] = useState<UserDetails>({});
  const { username, displayName, role, status, jellyfinUserId, seerrUserId } = { ...user, ...edits };
  const edit = <K extends keyof UserDetails>(key: K, value: SafeUser[K]) => setEdits((current) => {
    const next: UserDetails = { ...current, [key]: value };
    if (value === user[key]) delete next[key];
    return next;
  });
  const [password, setPassword] = useState('');
  const passwordError = password ? localPasswordValidationError(password) : null;
  const [linkSectionKey, setLinkSectionKey] = useState(0);
  // A reset here revokes every session of the user, so editing yourself signs this device out too.
  const me = useMe();
  const isSelf = me?.id === user.id;
  // Making them admin, or a password, Jellyfin link or username for another admin, asks for your password (and code).
  const stepUp = useStepUp(myTwoStep);
  const promoting = role === 'admin' && user.role !== 'admin';
  // Turning a disabled admin back on asks too.
  const reenablingAdmin = user.role === 'admin' && user.status === 'disabled' && status === 'active';
  const needsStepUp = promoting
    || reenablingAdmin
    || (user.role === 'admin' && !isSelf && (password.length > 0 || jellyfinUserId !== user.jellyfinUserId || username.trim() !== user.username))
    || stepUp.asked;

  // Permissions editor state. Seeded from the permissions query, then driven by
  // the template/toggle mutations (which return the authoritative effective set).
  const [template, setTemplate] = useState(user.template);
  const [effective, setEffective] = useState<UserPermissions['effective'] | null>(null);
  // What the server last said, read when a save is sent: the save is this plus
  // the one change, and names it as `loaded`, so the server refuses it when
  // another admin changed something since.
  const loadedRef = useRef<UserPermissions | null>(null);

  const permsKey = ['users', 'permissions', user.id];
  const permsQuery = useQuery({
    queryKey: permsKey,
    queryFn: jsonFetcher<UserPermissions>(`/api/users/${user.id}/permissions`),
  });

  useEffect(() => {
    if (permsQuery.data) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- seed editable state from the permissions query
      setTemplate(permsQuery.data.template);
      setEffective(permsQuery.data.effective);
      loadedRef.current = permsQuery.data;
    }
  }, [permsQuery.data]);

  async function putPermissions(change: Record<string, unknown>, failure: string): Promise<UserPermissions> {
    // Read before anything is awaited, so it is the copy `change` was made from.
    const loaded = loadedRef.current;
    // A read still on its way would bring back what was there before this save.
    await queryClient.cancelQueries({ queryKey: permsKey });
    const res = await fetch(`/api/users/${user.id}/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...change, loaded: loaded ? { template: loaded.template, effective: loaded.effective } : undefined }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string; needsStepUp?: boolean; needsCode?: boolean };
      if (templateStepUp.onRefused(data, res.status)) throw new StepUpRefusal(data.error);
      // Somebody changed them meanwhile: show what they are now.
      if (res.status === 409) void queryClient.invalidateQueries({ queryKey: permsKey });
      throw new ApiError(res.status, data.error ?? failure);
    }
    return (await res.json()) as UserPermissions;
  }

  function showSaved(saved: UserPermissions) {
    setTemplate(saved.template);
    setEffective(saved.effective);
    loadedRef.current = saved;
    queryClient.setQueryData<UserPermissions>(permsKey, saved);
    // Whether their API tokens work follows api.tokens.
    void queryClient.invalidateQueries({ queryKey: queryKeys.userApiTokens(user.id) });
  }

  const isAdmin = role === 'admin';

  const saveIdentityMutation = useMutation({
    mutationFn: async (sent: UserDetails) => {
      const res = await fetch(`/api/users/${user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...sent,
          password: password || undefined,
          ...(needsStepUp ? stepUp.body() : {}),
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; needsStepUp?: boolean; needsCode?: boolean };
        if (stepUp.onRefused(data, res.status)) throw new StepUpRefusal(data.error);
        throw new ApiError(res.status, data.error ?? 'Failed to save user');
      }
      return (await res.json()) as Partial<SafeUser>;
    },
    onSuccess: (saved, sent) => {
      toast.success('Saved');
      stepUp.clear();
      // A saved password or status, or making them admin, ends any link; drop one still on screen.
      if (password || sent.status || sent.role === 'admin') setLinkSectionKey((key) => key + 1);
      setPassword('');
      // What was saved is the list's copy now, so it is no longer a change.
      queryClient.setQueryData<SafeUser[]>(queryKeys.users(), (list) => list?.map((u) => (u.id === user.id ? { ...u, ...saved } : u)));
      setEdits({});
      onSaved();
      // Role change realigns template/overrides server-side; reload the editor.
      queryClient.invalidateQueries({
        queryKey: ['users', 'permissions', user.id],
      });
    },
    onError: (err) => {
      if (!isStepUpRefusal(err)) toast.error(err instanceof Error ? err.message : 'Failed to save user');
    },
  });
  const busy = saveIdentityMutation.isPending;

  // The Admin template (every capability) for a member asks for your password
  // (and code) first, so picking it waits for them instead of applying at once.
  const templateStepUp = useStepUp(myTwoStep);
  const [pendingAdminTemplate, setPendingAdminTemplate] = useState(false);

  const applyTemplateMutation = useMutation({
    mutationFn: (next: string) => putPermissions(
      { template: next, ...(next === 'admin' ? templateStepUp.body() : {}) },
      'Failed to apply template',
    ),
    onSuccess: (data) => {
      showSaved(data);
      setPendingAdminTemplate(false);
      templateStepUp.clear();
      toast.success('Template applied');
    },
    onError: (err) => {
      if (!isStepUpRefusal(err)) toast.error(err instanceof Error ? err.message : 'Failed to apply template');
    },
  });

  const toggleCapMutation = useMutation({
    // Serialize this user's permission writes so two fast toggles run in order and
    // an out-of-order response can't clobber the later one.
    scope: { id: `user-perms-${user.id}` },
    mutationFn: ({ cap, value }: { cap: Capability; value: boolean }) => putPermissions(
      {
        permissions: { ...loadedRef.current?.effective, [cap]: value },
        // Turning on every capability is the Admin template by another way: the
        // server asks for your password (and code), and the next toggle sends them.
        ...(templateStepUp.asked ? templateStepUp.body() : {}),
      },
      'Failed to update permission',
    ),
    onSuccess: (data) => {
      showSaved(data);
      if (templateStepUp.asked) templateStepUp.clear();
    },
  });

  const permBusy = applyTemplateMutation.isPending || toggleCapMutation.isPending;
  // The Prowlarr search routes take manage as well, so with manage on the
  // search switch shows on and can't be turned off on its own.
  const searchInManage = effective?.['prowlarr.manage'] === true;

  function saveIdentity() {
    if (passwordError) {
      toast.error(passwordError);
      return;
    }
    saveIdentityMutation.mutate(edits);
  }

  function applyTemplate(next: string) {
    if (next === 'admin' && template !== 'admin') {
      setPendingAdminTemplate(true);
      return;
    }
    const backingOut = pendingAdminTemplate && next === template;
    setPendingAdminTemplate(false);
    templateStepUp.clear();
    // Picking the template it has while the Admin one waits only backs out of
    // that: applying it would clear their overrides.
    if (!backingOut) applyTemplateMutation.mutate(next);
  }

  function toggleCap(cap: Capability, value: boolean) {
    if (!effective) return;
    setEffective((cur) => (cur ? { ...cur, [cap]: value } : cur)); // optimistic
    toggleCapMutation.mutate({ cap, value }, {
      onError: (err) => {
        if (!isStepUpRefusal(err)) toast.error(err instanceof Error ? err.message : 'Failed to update permission');
        // Revert only this cap functionally so a failed toggle can't drop a
        // concurrent successful one.
        setEffective((cur) => (cur ? { ...cur, [cap]: !value } : cur));
      },
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto" onOpenAutoFocus={skipAutoFocusOnTouch}>
        <DialogHeader>
          <DialogTitle>
            {user.displayName} <span className="text-muted-foreground font-normal">@{user.username}</span>
          </DialogTitle>
        </DialogHeader>

        {/* Locked while a save runs: a field put back meanwhile would look unchanged.
            A Radix select does not follow the fieldset, so each gets its own. */}
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="eu-username">Username</Label>
            <Input id="eu-username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => edit('username', e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="eu-name">Display name</Label>
            <Input id="eu-name" value={displayName} onChange={(e) => edit('displayName', e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Role</Label>
              <Select value={role} onValueChange={(v) => edit('role', v as typeof role)} disabled={busy}>
                <SelectTrigger aria-label="Role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="member">Member</SelectItem>
                  <SelectItem value="admin">Admin</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Status</Label>
              <Select value={status} onValueChange={(v) => edit('status', v as typeof status)} disabled={busy}>
                <SelectTrigger aria-label="Status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="disabled">Disabled</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="eu-pw">Reset password</Label>
            <Input
              id="eu-pw"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Leave blank to keep current"
              minLength={LOCAL_PASSWORD_MIN_LENGTH}
              autoComplete="new-password"
            />
            <p className={passwordError ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
              {passwordError ?? `Use at least ${LOCAL_PASSWORD_MIN_LENGTH} characters; leave blank to keep the current password.`}
            </p>
            {isSelf && (
              <p className="text-xs text-amber-500 light:text-amber-700">
                Setting your own password here signs you out everywhere, including this device.
                {me?.hasLocalPassword && (
                  <>
                    {' '}To stay signed in, use{' '}
                    <Link href="/settings/account" className="text-primary underline-offset-2 hover:underline">
                      Account → Change password
                    </Link>
                    .
                  </>
                )}
              </p>
            )}
          </div>
          <ExternalLinkFields
            jellyfinUserId={jellyfinUserId}
            seerrUserId={seerrUserId}
            onJellyfin={(v) => edit('jellyfinUserId', v)}
            onSeerr={(v) => edit('seerrUserId', v)}
            disabled={busy}
          />
          {needsStepUp && (
            <StepUpFields
              stepUp={stepUp}
              reason={promoting || reenablingAdmin ? 'An admin can do everything you can.' : 'This is a way into another admin’s account.'}
            />
          )}
          <Button
            onClick={saveIdentity}
            disabled={busy || passwordError !== null || (needsStepUp && !stepUp.ready)}
            className="w-full"
          >
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save details
          </Button>
        </fieldset>

        <PasswordLinkSection key={linkSectionKey} user={user} isSelf={isSelf} myTwoStep={myTwoStep} />

        <TwoStepSection user={user} isSelf={isSelf} myTwoStep={myTwoStep} />

        <UserApiTokensSection user={user} />

        <div className="mt-4 border-t border-border pt-4 space-y-3">
          {/* Wraps the select under the label on a 320px phone instead of past the dialog's edge. */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label>Permissions</Label>
            <Select
              value={pendingAdminTemplate ? 'admin' : template}
              onValueChange={(v) => void applyTemplate(v)}
              disabled={permBusy || isAdmin}
            >
              <SelectTrigger aria-label="Permissions">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="member">Member template</SelectItem>
                <SelectItem value="admin">Admin template</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {!pendingAdminTemplate && templateStepUp.asked && !isAdmin && (
            <StepUpFields
              stepUp={templateStepUp}
              reason="Every capability is the same as the Admin template. Then switch it on again."
            />
          )}

          {pendingAdminTemplate && !isAdmin && (
            <div className="space-y-2">
              <StepUpFields stepUp={templateStepUp} reason="The Admin template gives every capability, as admin does." />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  onClick={() => applyTemplateMutation.mutate('admin')}
                  disabled={permBusy || !templateStepUp.ready}
                >
                  {applyTemplateMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Apply Admin template
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setPendingAdminTemplate(false);
                    templateStepUp.clear();
                  }}
                  disabled={permBusy}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {isAdmin ? (
            <p className="text-xs text-muted-foreground">
              Admins always have every capability and can&apos;t be restricted.
            </p>
          ) : effective === null ? (
            permsQuery.isError ? (
              <div className="py-4 text-center space-y-2">
                <p className="text-xs text-muted-foreground">Couldn&apos;t load permissions.</p>
                <Button variant="outline" size="sm" onClick={() => void permsQuery.refetch()}>
                  Retry
                </Button>
              </div>
            ) : (
              <div className="py-4 text-center">
                <Loader2 className="h-4 w-4 animate-spin mx-auto" />
              </div>
            )
          ) : (
            CAPABILITY_GROUPS.map((group) => (
              <div key={group.id} className="space-y-1">
                <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide pt-2">
                  {group.title}
                </div>
                {group.items.map((item) => (
                  <Fragment key={item.cap}>
                    <div className="flex items-center justify-between py-1.5">
                      <span className="text-sm pr-3">{item.label}</span>
                      <Switch
                        checked={effective[item.cap as Capability] === true || (item.cap === 'prowlarr.search' && searchInManage)}
                        onCheckedChange={(v) => void toggleCap(item.cap as Capability, v)}
                        disabled={permBusy || (item.cap === 'prowlarr.search' && searchInManage)}
                        aria-label={item.label}
                      />
                    </div>
                    {item.cap === 'prowlarr.search' && searchInManage && (
                      <p className="pb-1.5 text-xs text-muted-foreground">Included in Manage Prowlarr.</p>
                    )}
                    {item.cap === 'prowlarr.search'
                      && (effective['prowlarr.search'] === true || searchInManage)
                      && effective['prowlarr.view'] !== true && (
                      <p className="pb-1.5 text-xs text-amber-500 light:text-amber-700">
                        Can search, but can&apos;t open the Prowlarr page: turn on View Prowlarr too.
                      </p>
                    )}
                    {item.cap === 'requests.create'
                      && effective['requests.create'] === true
                      && effective['discover.view'] !== true && (
                      <p className="pb-1.5 text-xs text-amber-500 light:text-amber-700">
                        Can request, but can&apos;t browse Discover: they can only find new titles by searching.
                      </p>
                    )}
                  </Fragment>
                ))}
              </div>
            ))
          )}
        </div>

        <DialogFooter className="mt-4">
          <Button
            variant="outline"
            className="text-destructive hover:text-destructive"
            onClick={() => onRequestDelete(user)}
            disabled={busy}
          >
            <Trash2 className="mr-2 h-4 w-4" />
            Delete
          </Button>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Invite link for a pending user, password-reset link for an active local one.
 * Uses the saved user, not the unsaved form: the server decides which link
 * applies, and a saved status or password change ends any link.
 */
function PasswordLinkSection({ user, isSelf, myTwoStep }: { user: SafeUser; isSelf: boolean; myTwoStep: boolean }) {
  const queryClient = useQueryClient();
  const [issued, setIssued] = useState<IssuedLink | null>(null);
  const purpose = user.status === 'pending' ? 'invite' : user.status === 'active' && user.hasPassword ? 'reset' : null;
  // Your own reset link while your two-step sign-in is on turns it off, so the
  // server asks for your password and a code (also when this list was stale).
  const [serverAsked, setServerAsked] = useState(false);
  const selfFactors = isSelf && purpose === 'reset' && (user.twoStepEnabled || serverAsked);
  // A link for another admin asks for your password, and a code while your two-step sign-in is on.
  const otherAdminStepUp = useStepUp(myTwoStep);
  const otherAdmin = !isSelf && (user.role === 'admin' || otherAdminStepUp.asked);
  const needsFactors = selfFactors || otherAdmin;
  const needsCode = selfFactors || otherAdminStepUp.needsCode;
  const { currentPassword, setCurrentPassword, code, setCode } = otherAdminStepUp;

  const issueMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/users/${user.id}/password-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: needsFactors ? JSON.stringify({ currentPassword, ...(needsCode ? { code: code.trim() } : {}) }) : '{}',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          needsSecondFactor?: boolean;
          needsStepUp?: boolean;
          needsCode?: boolean;
        };
        if (data.needsSecondFactor === true) setServerAsked(true);
        if (otherAdminStepUp.onRefused(data, res.status)) throw new StepUpRefusal(data.error);
        throw new ApiError(res.status, data.error ?? 'Failed to make the link');
      }
      return (await res.json()) as IssuedLink;
    },
    onSuccess: (link) => {
      setIssued(link);
      setCurrentPassword('');
      setCode('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.users() });
    },
    onError: (err) => {
      if (!isStepUpRefusal(err)) toast.error(err instanceof Error ? err.message : 'Failed to make the link');
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/users/${user.id}/password-link`, { method: 'DELETE' });
      if (!res.ok) throw new ApiError(res.status, 'Failed to revoke the link');
    },
    onSuccess: () => {
      setIssued(null);
      toast.success('Link revoked');
      void queryClient.invalidateQueries({ queryKey: queryKeys.users() });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Failed to revoke the link'),
  });

  if (!purpose) return null;
  const busy = issueMutation.isPending || revokeMutation.isPending;
  const outstanding = user.passwordLink;
  const label = purpose === 'invite' ? 'Invite link' : 'Password reset link';

  return (
    <div className="mt-4 border-t border-border pt-4 space-y-3">
      <div className="space-y-1">
        <Label>{label}</Label>
        <p className="text-xs text-muted-foreground">
          {outstanding
            ? linkIsLive(outstanding)
              ? `A link is out until ${formatExpiry(outstanding.expiresAt)}. Making a new one ends it.`
              : 'The last link expired.'
            : purpose === 'invite'
              ? 'They choose their own password from the link, then the account becomes active.'
              : user.twoStepEnabled
                ? 'They choose a new password from the link; it signs them out everywhere and turns off two-step sign-in.'
                : 'They choose a new password from the link; it signs them out everywhere.'}
        </p>
        {isSelf && purpose === 'reset' && (
          <p className="text-xs text-amber-500 light:text-amber-700">Using a reset link for yourself signs out this device too.</p>
        )}
      </div>
      {needsFactors && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {selfFactors
              ? 'Your two-step sign-in is on, and the link turns it off. Confirm it is you first.'
              : `This link is a way into another admin’s account. Confirm it is you with your password${needsCode ? ' and a code' : ''}.`}
          </p>
          <Input
            type="password"
            aria-label="Your current password"
            placeholder="Current password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
          {needsCode && (
            <Input
              type="text"
              aria-label="Authenticator or recovery code"
              placeholder="Code or recovery code"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={24}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
          {otherAdminStepUp.error && <p role="alert" className="text-sm text-destructive">{otherAdminStepUp.error}</p>}
        </div>
      )}
      {issued && <IssuedLinkPanel link={issued} username={user.username} />}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => issueMutation.mutate()}
          disabled={busy || (needsFactors && (currentPassword.length === 0 || (needsCode && code.trim().length === 0)))}
        >
          {issueMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Link2 className="mr-2 h-4 w-4" />}
          {outstanding || issued ? 'New link' : 'Make link'}
        </Button>
        {(outstanding || issued) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="text-destructive hover:text-destructive"
            onClick={() => revokeMutation.mutate()}
            disabled={busy}
          >
            Revoke
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Whether the saved user has two-step sign-in on, and turning it off for
 * someone who lost their phone. Your own is turned off in Settings -> Account,
 * with your password and a code.
 */
function TwoStepSection({ user, isSelf, myTwoStep }: { user: SafeUser; isSelf: boolean; myTwoStep: boolean }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  // Another admin's asks for your password, and a code while your two-step sign-in is on.
  const stepUp = useStepUp(myTwoStep);
  const needsStepUp = user.role === 'admin' || stepUp.asked;

  const turnOffMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/users/${user.id}/totp`, {
        method: 'DELETE',
        ...(needsStepUp && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(stepUp.body()) }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; needsStepUp?: boolean; needsCode?: boolean };
        if (stepUp.onRefused(data, res.status)) throw new StepUpRefusal(data.error);
        throw new ApiError(res.status, data.error ?? 'Failed to turn off two-step sign-in');
      }
    },
    onSuccess: () => {
      toast.success(`Two-step sign-in is off for ${user.displayName}`);
      setConfirming(false);
      stepUp.clear();
    },
    onError: (err) => {
      // A refused password or code shows under its field: close the confirm over it.
      if (isStepUpRefusal(err)) setConfirming(false);
      else toast.error(err instanceof Error ? err.message : 'Failed to turn off two-step sign-in');
    },
    // Also after a 409: it may already be off (a reset link, another admin).
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.users() }),
  });

  return (
    <div className="mt-4 border-t border-border pt-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <Label>Two-step sign-in</Label>
        <span className="text-sm text-muted-foreground">{user.twoStepEnabled ? 'On' : 'Off'}</span>
      </div>
      {user.twoStepEnabled && (
        isSelf ? (
          <p className="text-xs text-muted-foreground">
            Turn yours off in{' '}
            <Link href="/settings/account" className="text-primary underline-offset-2 hover:underline">
              Account → Two-step sign-in
            </Link>
            .
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              Lost their phone and recovery codes? Turn it off; they then sign in with their password alone.
            </p>
            {needsStepUp && <StepUpFields stepUp={stepUp} reason="This is a way into another admin’s account." />}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="text-destructive hover:text-destructive"
              onClick={() => setConfirming(true)}
              disabled={turnOffMutation.isPending || (needsStepUp && !stepUp.ready)}
            >
              Turn off
            </Button>
            <ConfirmDialog
              open={confirming}
              onOpenChange={(o) => !turnOffMutation.isPending && setConfirming(o)}
              title={`Turn off two-step sign-in for ${user.displayName}?`}
              description="Their authenticator app and recovery codes stop working, and they are signed out everywhere. They can turn it on again in Settings → Account."
              confirmLabel="Turn off"
              destructive
              busy={turnOffMutation.isPending}
              onConfirm={() => turnOffMutation.mutateAsync().catch(() => {})}
            />
          </>
        )
      )}
    </div>
  );
}

interface UserApiToken {
  id: string;
  name: string;
  scopes: string[];
  activeScopes: string[];
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

const API_SCOPE_LABEL = new Map<string, string>(API_TOKEN_SCOPES.map((def) => [def.scope, def.label]));

function describeUserApiToken(token: UserApiToken, now: number): string {
  const expired = token.expiresAt !== null && new Date(token.expiresAt).getTime() <= now;
  const lastUsed = token.lastUsedAt ? new Date(token.lastUsedAt) : null;
  return [
    `Made ${formatDate(token.createdAt)}`,
    lastUsed && !Number.isNaN(lastUsed.getTime())
      ? `last used ${formatDistanceToNow(lastUsed, { addSuffix: true })}`
      : 'not used yet',
    expired ? 'expired' : token.expiresAt ? `expires ${formatDate(token.expiresAt)}` : 'no expiry',
  ].join(' · ');
}

/**
 * The saved user's personal API tokens (never their values or hashes), and
 * turning one off, for a token on a lost phone or one they forgot about.
 */
function UserApiTokensSection({ user }: { user: SafeUser }) {
  const queryClient = useQueryClient();
  const [turningOff, setTurningOff] = useState<UserApiToken | null>(null);
  const [now] = useState(() => Date.now());
  const tokensQuery = useQuery({
    queryKey: queryKeys.userApiTokens(user.id),
    queryFn: jsonFetcher<{ tokens: UserApiToken[]; allowed: boolean }>(`/api/users/${user.id}/api-tokens`),
  });

  const turnOffMutation = useMutation({
    mutationFn: async (token: UserApiToken) => {
      const res = await fetch(`/api/users/${user.id}/api-tokens/${encodeURIComponent(token.id)}`, { method: 'DELETE' });
      // Already gone (turned off meanwhile) is what was asked for.
      if (!res.ok && res.status !== 404) throw new ApiError(res.status, 'Failed to turn off the API token');
      return token;
    },
    onSuccess: (token) => {
      toast.success(`“${token.name}” turned off`);
      setTurningOff(null);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Failed to turn off the API token'),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.userApiTokens(user.id) });
      // An admin's own tokens are on Settings → Sessions too.
      void queryClient.invalidateQueries({ queryKey: API_TOKENS_KEY });
    },
  });

  const tokens = tokensQuery.data?.tokens ?? [];
  return (
    <div className="mt-4 border-t border-border pt-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <Label>API tokens</Label>
        {tokensQuery.data && <span className="text-sm text-muted-foreground">{tokens.length}</span>}
      </div>
      {tokensQuery.isPending ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      ) : tokensQuery.isError ? (
        <p className="text-xs text-destructive">Couldn&apos;t load their API tokens.</p>
      ) : (
        <>
          {!tokensQuery.data.allowed && (
            <p className="text-xs text-muted-foreground">
              {tokens.length > 0
                ? 'These don’t work: “Make personal API tokens” is off for them.'
                : 'They can’t make API tokens: “Make personal API tokens” is off for them.'}
            </p>
          )}
          {tokens.length === 0 && tokensQuery.data.allowed && (
            <p className="text-xs text-muted-foreground">None.</p>
          )}
          {tokens.map((token) => (
            <div key={token.id} className="flex items-start gap-2">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium truncate">{token.name}</div>
                <div className="text-xs text-muted-foreground">{describeUserApiToken(token, now)}</div>
                <div className="text-xs text-muted-foreground">
                  {token.scopes.map((scope) => API_SCOPE_LABEL.get(scope) ?? scope).join(', ')}
                </div>
                {tokensQuery.data.allowed && token.scopes.some((scope) => !token.activeScopes.includes(scope)) && (
                  <div className="text-xs text-amber-500 light:text-amber-700">
                    Not used now, as they no longer have access:{' '}
                    {token.scopes.filter((scope) => !token.activeScopes.includes(scope)).map((scope) => API_SCOPE_LABEL.get(scope) ?? scope).join(', ')}
                  </div>
                )}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0 text-destructive hover:text-destructive"
                aria-label={`Turn off ${token.name}`}
                onClick={() => setTurningOff(token)}
                disabled={turnOffMutation.isPending}
              >
                Turn off
              </Button>
            </div>
          ))}
        </>
      )}
      <ConfirmDialog
        open={turningOff !== null}
        onOpenChange={(o) => !o && !turnOffMutation.isPending && setTurningOff(null)}
        title={turningOff ? `Turn off “${turningOff.name}” for ${user.displayName}?` : 'Turn off token?'}
        description="Anything using it is refused from its next request. They can make a new one if they are allowed to."
        confirmLabel="Turn off"
        destructive
        busy={turnOffMutation.isPending}
        onConfirm={() => (turningOff ? turnOffMutation.mutateAsync(turningOff).then(() => undefined, () => undefined) : undefined)}
      />
    </div>
  );
}
