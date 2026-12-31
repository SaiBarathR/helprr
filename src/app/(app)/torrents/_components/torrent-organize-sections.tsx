'use client';

import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, ChevronsDown, ChevronsUp, ChevronUp, Loader2, Plus, X } from 'lucide-react';
import { GroupedSection } from '@/components/settings/grouped-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { QueueMove } from '@/lib/qbittorrent-client';
import { scrollBehavior } from '@/lib/reduced-motion';
import { FolderPickerButton } from './folder-picker';
import { newTagProblem } from './torrent-tags';
import { useTorrentAction, useTorrentOptions } from './use-torrent';

// Shared by one torrent's Settings page and the bulk page; `hash` is one hash
// or several joined with '|'.

/** The save path; tapping it opens an inline editor that moves the files. */
export function TorrentLocationSection({
  hash,
  savePath,
  onSaved,
}: {
  hash: string;
  /** null when the torrents are in different folders. */
  savePath: string | null;
  onSaved: (location: string) => void;
}) {
  const runAction = useTorrentAction();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);

  const pick = (path: string) => {
    setValue(path);
    // The sheet covered the page while picking: bring Move back into view,
    // above the floating bottom nav (the row's scroll margin), once it closes.
    setTimeout(() => actionsRef.current?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() }), 350);
  };

  const save = async (event: FormEvent) => {
    // A form, so the keyboard's return key saves too.
    event.preventDefault();
    const location = value.trim();
    if (!location) {
      toast.error('Enter a folder');
      return;
    }
    setSaving(true);
    const ok = await runAction({ hash, action: 'setLocation', location });
    setSaving(false);
    if (!ok) return;
    setEditing(false);
    onSaved(location);
    toast.success('Moving to the new location');
  };

  return (
    <GroupedSection title="Location">
      {editing ? (
        <form className="grouped-row grouped-row-stacked gap-3" onSubmit={save}>
          <span className="text-sm">Save Path</span>
          <div className="flex gap-2">
            <Input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="/downloads/movies"
              aria-label="Save Path"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
            />
            <FolderPickerButton purpose="location" value={value} onPick={pick} disabled={saving} />
          </div>
          <p className="text-xs text-muted-foreground">
            qBittorrent moves the files there and turns off Auto Torrent Management. The folder must be inside one of
            its download folders.
          </p>
          <div ref={actionsRef} className="flex gap-2 scroll-mb-[calc(var(--footer-height)+1rem)]">
            <Button type="submit" size="sm" className="flex-1 pointer-coarse:h-11" disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label="Moving" /> : 'Move'}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => setEditing(false)} disabled={saving}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          className="grouped-row w-full gap-3 text-left hover:bg-foreground/[0.03] active:bg-foreground/5 transition-colors"
          onClick={() => {
            setValue(savePath ?? '');
            setEditing(true);
          }}
        >
          <span className="text-sm shrink-0">Save Path</span>
          <span className="flex min-w-0 items-center gap-1 text-sm text-muted-foreground">
            <span className="truncate">{savePath ?? 'Mixed'}</span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          </span>
        </button>
      )}
    </GroupedSection>
  );
}

/** The torrents' tags: remove one, add a new one, or add one qBittorrent already has. */
export function TorrentTagsSection({
  hash,
  tagsByTorrent,
  onChanged,
}: {
  hash: string;
  /** Each torrent's tags, one entry per torrent. */
  tagsByTorrent: string[][];
  onChanged: (action: 'addTags' | 'removeTags', tag: string) => void;
}) {
  const runAction = useTorrentAction();
  const options = useTorrentOptions();
  const [pending, setPending] = useState(false);

  const total = tagsByTorrent.length;
  const counts = new Map<string, number>();
  for (const tags of tagsByTorrent) {
    for (const tag of new Set(tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const applied = [...counts.keys()].sort((a, b) => a.localeCompare(b));
  const suggestions = (options.data?.tags ?? [])
    .filter((tag) => (counts.get(tag) ?? 0) < total)
    .sort((a, b) => a.localeCompare(b));

  const change = async (action: 'addTags' | 'removeTags', tag: string) => {
    setPending(true);
    const ok = await runAction({ hash, action, tags: [tag] });
    setPending(false);
    if (ok) {
      onChanged(action, tag);
      toast.success(action === 'addTags' ? `Tagged “${tag}”` : `Removed tag “${tag}”`);
    }
    return ok;
  };

  return (
    <GroupedSection title="Tags">
      {applied.length === 0 && (
        <div className="grouped-row">
          <span className="text-sm text-muted-foreground">No tags</span>
        </div>
      )}
      {applied.map((tag) => {
        const count = counts.get(tag) ?? 0;
        return (
          <div key={tag} className="grouped-row gap-3">
            <span className="min-w-0 truncate text-sm">{tag}</span>
            <span className="flex shrink-0 items-center gap-2">
              {count < total && <span className="text-xs text-muted-foreground">{count} of {total}</span>}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove tag ${tag}`}
                disabled={pending}
                onClick={() => void change('removeTags', tag)}
              >
                <X className="h-4 w-4" />
              </Button>
            </span>
          </div>
        );
      })}
      <TagAdder
        className="grouped-row grouped-row-stacked gap-3"
        suggestions={suggestions}
        pending={pending}
        onAdd={async (tag, typed) => {
          const ok = await change('addTags', tag);
          // qBittorrent made the tag if it was new; offer it next time.
          if (ok && typed) void options.refetch();
          return ok;
        }}
      />
    </GroupedSection>
  );
}

/** Name a new tag or tap one qBittorrent already has; the typed name clears once `onAdd` takes it. */
export function TagAdder({
  className,
  suggestions,
  pending,
  onAdd,
}: {
  className?: string;
  suggestions: string[];
  pending: boolean;
  /** `typed`: a name from the field, which may be a tag qBittorrent doesn't have yet. */
  onAdd: (tag: string, typed: boolean) => Promise<boolean> | boolean;
}) {
  const [value, setValue] = useState('');

  const addNew = async (event: FormEvent) => {
    event.preventDefault();
    const problem = newTagProblem(value);
    if (problem) {
      toast.error(problem);
      return;
    }
    if (await onAdd(value.trim(), true)) setValue('');
  };

  return (
    <form className={className} onSubmit={addNew}>
      <div className="flex gap-2">
        <Input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="New tag"
          aria-label="New tag"
          autoCapitalize="off"
          autoCorrect="off"
          className="flex-1"
        />
        <Button type="submit" disabled={pending || !value.trim()}>
          Add
        </Button>
      </div>
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-x-2 gap-y-3">
          {suggestions.map((tag) => (
            <Button
              key={tag}
              type="button"
              variant="outline"
              size="sm"
              className="max-w-full"
              aria-label={`Add tag ${tag}`}
              disabled={pending}
              onClick={() => void onAdd(tag, false)}
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="truncate">{tag}</span>
            </Button>
          ))}
        </div>
      )}
    </form>
  );
}

const QUEUE_MOVES: { move: QueueMove; label: string; done: string; Icon: typeof ChevronUp }[] = [
  { move: 'topPrio', label: 'Top', done: 'Moved to the top of the queue', Icon: ChevronsUp },
  { move: 'increasePrio', label: 'Up', done: 'Moved up the queue', Icon: ChevronUp },
  { move: 'decreasePrio', label: 'Down', done: 'Moved down the queue', Icon: ChevronDown },
  { move: 'bottomPrio', label: 'Bottom', done: 'Moved to the bottom of the queue', Icon: ChevronsDown },
];

/** Moves the torrents in qBittorrent's queue; only possible while its queueing is on. */
export function TorrentQueueSection({
  hash,
  positions,
  onMoved,
}: {
  hash: string;
  /** Each torrent's queue position (qBittorrent's `priority`; 0 when it is not queued). */
  positions: number[];
  onMoved?: () => void;
}) {
  const runAction = useTorrentAction();
  const options = useTorrentOptions();
  const [pending, setPending] = useState(false);
  const queueingOff = options.data?.queueingEnabled === false;
  // qBittorrent queues only unfinished torrents and ignores a move of any other,
  // which still answered "Moved to the bottom of the queue".
  // Only once queueing is known to be on: with it off every position is 0 too.
  const noneQueued = options.data?.queueingEnabled === true && positions.length > 0 && positions.every((position) => position <= 0);
  const position = positions.length === 1 ? positions[0] : undefined;

  const move = async ({ move: action, done }: (typeof QUEUE_MOVES)[number]) => {
    setPending(true);
    const ok = await runAction({ hash, action });
    setPending(false);
    if (ok) {
      toast.success(done);
      onMoved?.();
    }
  };

  return (
    <GroupedSection title="Queue">
      {position !== undefined && !queueingOff && (
        <div className="grouped-row">
          <span className="text-sm">Position</span>
          <span className="text-sm text-muted-foreground">{position > 0 ? position : 'Not queued'}</span>
        </div>
      )}
      <div className="grouped-row">
        {/* Two by two on phones: a quarter of a phone's row is narrower than
            "Bottom" and its icon. */}
        <div className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4">
          {QUEUE_MOVES.map((entry) => (
            <Button
              key={entry.move}
              type="button"
              variant="outline"
              className="px-2"
              aria-label={entry.done.replace('Moved', 'Move')}
              disabled={queueingOff || noneQueued || pending}
              onClick={() => void move(entry)}
            >
              <entry.Icon className="h-4 w-4" />
              {entry.label}
            </Button>
          ))}
        </div>
      </div>
      {queueingOff && (
        <div className="grouped-row">
          <span className="text-xs text-muted-foreground">
            Queueing is off in qBittorrent. Turn on Torrent Queueing in its BitTorrent options to order torrents.
          </span>
        </div>
      )}
      {noneQueued && (
        <div className="grouped-row">
          <span className="text-xs text-muted-foreground">
            {positions.length === 1 ? "This torrent isn't" : 'None of these torrents is'} in qBittorrent&apos;s queue.
            It queues only torrents that are still downloading.
          </span>
        </div>
      )}
    </GroupedSection>
  );
}
