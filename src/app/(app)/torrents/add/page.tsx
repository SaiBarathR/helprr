'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useIsMutating, useMutation, useQuery } from '@tanstack/react-query';
import { ApiError, jsonFetcher, withInstanceQuery } from '@/lib/query-fetch';
import { queryKeys } from '@/lib/query-keys';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { toast } from 'sonner';
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  File,
  FileUp,
  Folder,
  Link as LinkIcon,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { PageSpinner } from '@/components/ui/page-spinner';
import { MANUAL_DOWNLOAD_MUTATION_KEY, ManualDownloadForm, type FallbackDraft, type LinkPrefill } from '@/components/torrents/manual-download-form';
import { FallbackActions, fallbackMutationKey } from '@/components/torrents/fallback-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RadioGroup } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatBytes } from '@/lib/format';
import { scrollBehavior } from '@/lib/reduced-motion';
import { isQueryOffline } from '@/lib/network-error';
import { useCan } from '@/components/permission-provider';
import { useManualDownloadApps } from '@/components/use-visible-arr';
import type { AddTorrentOptions, ContentLayout, TorrentFile } from '@/lib/qbittorrent-client';
import { FolderPickerButton } from '../_components/folder-picker';
import { TagAdder } from '../_components/torrent-organize-sections';
import { useTorrentOptions } from '../_components/use-torrent';
import { useCategoryDetails } from '../_components/use-categories';
import { qbitInstanceKey, useQbitInstance } from '../_components/use-qbit-instance';
import { addSaveFolder } from '../_components/category-links';
import {
  buildFileTree,
  getAllFileIndices,
  getCheckState,
  type TreeNode,
  type DirNode,
  type FileNode,
} from '@/lib/torrent-file-tree';

/** One item of a several-at-once add, in the order sent. */
type AddItemResult =
  | { index: number; result: 'added'; hash: string; name?: string }
  | { index: number; result: 'exists'; hash: string }
  | { index: number; result: 'failed'; error: string };

type ApiResult = {
  success?: boolean;
  error?: string;
  hash?: string;
  /** The name qBittorrent lists for what was added. */
  name?: string;
  gone?: boolean;
  /** Several at once: how each one went. */
  results?: AddItemResult[];
};

/** What one add sends: the lines (magnets and links) or the files. */
type AddInput = { kind: 'magnet'; lines: string[] } | { kind: 'file'; files: File[] };

const NO_CATEGORY = '__none__';
// "Leave it to qBittorrent": the option is not sent, so its own preference applies.
const QBIT_DEFAULT = 'default';

const CONTENT_LAYOUTS: { value: ContentLayout; label: string }[] = [
  { value: 'Original', label: 'Original' },
  { value: 'Subfolder', label: 'Create subfolder' },
  { value: 'NoSubfolder', label: "Don't create subfolder" },
];

type SpeedUnit = 'KB/s' | 'MB/s';
type SpeedDraft = { value: string; unit: SpeedUnit };
const NO_SPEED_LIMIT: SpeedDraft = { value: '', unit: 'MB/s' };

// qBittorrent reads add-time limits as a 32-bit int of bytes per second (just under 2048 MB/s).
const MAX_SPEED_LIMIT = 2_147_483_647;
// What the server takes in one add (qBittorrent itself has no cap).
const MAX_TAGS = 50;
const MAX_ITEMS = 20;

/** Bytes per second; 0 when empty, null when it is not a speed qBittorrent takes. */
function speedLimitBytes({ value, unit }: SpeedDraft): number | null {
  if (!value.trim()) return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  // A tiny limit stays a limit instead of rounding to 0, which means none.
  const bytes = number > 0 ? Math.max(1, Math.round(number * (unit === 'MB/s' ? 1024 * 1024 : 1024))) : 0;
  return bytes > MAX_SPEED_LIMIT ? null : bytes;
}

async function parseApiResult(res: Response): Promise<ApiResult> {
  try {
    return await res.json() as ApiResult;
  } catch {
    return {};
  }
}

function magnetDisplayName(link: string): string | null {
  const queryStart = link.indexOf('?');
  if (queryStart < 0) return null;
  return new URLSearchParams(link.slice(queryStart + 1)).get('dn');
}

function linkLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** How an item is named in the results: never a link's query, which can hold a passkey. */
function lineLabel(line: string): string {
  if (/^magnet:/i.test(line)) return magnetDisplayName(line) || 'Magnet link';
  try {
    const url = new URL(line);
    const file = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '');
    return file ? `${url.hostname} · ${file}` : url.hostname;
  } catch {
    return line.slice(0, 60);
  }
}

function sameFile(a: File, b: File): boolean {
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}

function fileFromShare({ name, data }: { name: string; data: string }): File {
  // `File` here is the icon.
  return new globalThis.File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], name, { type: 'application/x-bittorrent' });
}

/** "Send again" from a linked download prefills its service, instance, title and release name. */
function linkPrefill(params: URLSearchParams): LinkPrefill | null {
  const service = params.get('linkService');
  const externalId = Number(params.get('linkExternalId'));
  if ((service !== 'RADARR' && service !== 'SONARR') || !Number.isInteger(externalId) || externalId <= 0) return null;
  return {
    service,
    instanceId: params.get('linkInstance') ?? undefined,
    externalId,
    title: params.get('linkTitle') ?? '',
    release: params.get('linkRelease') ?? '',
  };
}

export default function AddTorrentPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <AddTorrentPageContent />
    </Suspense>
  );
}

function AddTorrentPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // A share into the Android app opens here with its links, or with its files kept on the server.
  const [sharedFiles] = useState(() => searchParams.get('shared') === 'files');
  const [addMode, setAddMode] = useState<'magnet' | 'file'>(sharedFiles ? 'file' : 'magnet');
  const [linksText, setLinksText] = useState(() => searchParams.get('links') ?? '');
  const [torrentFiles, setTorrentFiles] = useState<File[]>([]);
  // How the last several-at-once add went, while some of it is left to fix.
  const [addResults, setAddResults] = useState<Array<{ label: string; result: AddItemResult }> | null>(null);
  // null until the user types or picks one: Save at then follows the category (categoryFolder).
  const [savePath, setSavePath] = useState<string | null>(null);
  const [category, setCategory] = useState(NO_CATEGORY);
  const [startTorrent, setStartTorrent] = useState(true);
  const [tags, setTags] = useState<string[]>([]);
  // Sequential with first and last pieces first: what a player needs to start early.
  const [inOrder, setInOrder] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [rename, setRename] = useState('');
  const [autoTmm, setAutoTmm] = useState<'on' | 'off' | typeof QBIT_DEFAULT>(QBIT_DEFAULT);
  const [contentLayout, setContentLayout] = useState<ContentLayout | typeof QBIT_DEFAULT>(QBIT_DEFAULT);
  const [dlLimit, setDlLimit] = useState<SpeedDraft>(NO_SPEED_LIMIT);
  const [upLimit, setUpLimit] = useState<SpeedDraft>(NO_SPEED_LIMIT);
  const [skipChecking, setSkipChecking] = useState(false);
  const [topOfQueue, setTopOfQueue] = useState(false);

  // Review step: set once the torrent is added stopped and files can be picked.
  const [reviewHash, setReviewHash] = useState<string | null>(null);
  // The qBittorrent it went to: the review acts there, whatever is picked since.
  const [reviewInstance, setReviewInstance] = useState<string | undefined>(undefined);
  // Helprr's own add goes to the qBittorrent chosen on the Torrents pages (or here).
  const qbit = useQbitInstance();
  const [reviewName, setReviewName] = useState<string | null>(null);

  // File selection review needs torrents.manage (file priorities + start) AND
  // torrents.delete (Cancel removes the added-stopped torrent). Without both,
  // only the previous direct-add behavior is offered.
  const canManage = useCan('torrents.manage');
  const canDelete = useCan('torrents.delete');
  const canReview = canManage && canDelete;
  // Speed limits are their own grant, also when adding.
  const canBandwidth = useCan('torrents.bandwidth');

  // Sending to Sonarr/Radarr adds a title and pushes a release on the user's behalf.
  const { movies: canAddMovies, series: canAddSeries } = useManualDownloadApps();
  const canAddTorrents = useCan('torrents.add');
  const canManageActivity = useCan('activity.manage');
  const canLink = canAddTorrents && canManageActivity && (canAddMovies || canAddSeries);
  // "Send again" for a library this user may not add to starts a fresh form instead.
  const [linkedPrefill] = useState(() => {
    const link = canLink ? linkPrefill(searchParams) : null;
    return link && (link.service === 'RADARR' ? canAddMovies : canAddSeries) ? link : null;
  });
  // A Sonarr/Radarr check or send, or a qBittorrent add, on its way ends on its own page: no switching meanwhile.
  const arrBusy = useIsMutating({ mutationKey: MANUAL_DOWNLOAD_MUTATION_KEY }) > 0;
  // The apps this user may send to that are connected; null while that isn't known.
  const arrInstances = useQuery({
    queryKey: queryKeys.arrInstances(),
    queryFn: jsonFetcher<Array<{ id: string; type: string; label: string; isDefault: boolean }>>('/api/instances'),
    enabled: canLink,
  });
  const connected = Array.isArray(arrInstances.data) ? arrInstances.data : null;
  const arrConnected = connected?.some(({ type }) => type === 'RADARR' || type === 'SONARR');
  const arrServices = connected
    ? (['RADARR', 'SONARR'] as const).filter((service) => (
        (service === 'RADARR' ? canAddMovies : canAddSeries) && connected.some(({ type }) => type === service)
      ))
    : null;
  const prefill = linkedPrefill && (!arrServices || arrServices.includes(linkedPrefill.service)) ? linkedPrefill : null;
  const [pickedDestination, setDestination] = useState<'arr' | 'client' | null>(null);
  const destination = pickedDestination ?? (canLink && arrServices?.length !== 0 ? 'arr' : 'client');
  // The advanced fallback: the Sonarr/Radarr choices, kept while the files are chosen.
  const [fallback, setFallback] = useState<FallbackDraft | null>(null);

  const sharedQuery = useQuery({
    queryKey: ['share', 'torrents'],
    queryFn: jsonFetcher<{ files: Array<{ name: string; data: string }> }>('/api/share/torrents'),
    enabled: sharedFiles && canAddTorrents,
    // Each share replaces the last one on the server: never show an earlier one from the cache.
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const [sharedTaken, setSharedTaken] = useState(false);
  if (!sharedTaken && sharedQuery.data) {
    setSharedTaken(true);
    setTorrentFiles(sharedQuery.data.files.slice(0, MAX_ITEMS).map(fileFromShare));
  }

  // Shared links can carry a passkey: once in the form, keep them out of the
  // address bar, the history and the cached page.
  useEffect(() => {
    if (!searchParams.has('links')) return;
    const rest = new URLSearchParams(searchParams);
    rest.delete('links');
    router.replace(rest.size > 0 ? `/torrents/add?${rest}` : '/torrents/add');
  }, [router, searchParams]);

  const lines = useMemo(() => linkLines(linksText), [linksText]);
  const itemCount = addMode === 'magnet' ? lines.length : torrentFiles.length;
  // Choose Files works on one torrent; several are added as they are.
  const several = itemCount > 1;
  // Sonarr and Radarr take one magnet link or one .torrent file.
  const arrMagnet = addMode === 'magnet' && lines.length === 1 && /^magnet:/i.test(lines[0]) ? lines[0] : '';
  const arrFile = addMode === 'file' && torrentFiles.length === 1 ? torrentFiles[0] : null;
  const arrUnsupported = addMode === 'magnet' ? lines.length > 0 && !arrMagnet : torrentFiles.length > 1;

  const categoriesQuery = useQuery({
    queryKey: ['qbittorrent', 'categories', qbitInstanceKey(qbit.instanceId)],
    queryFn: jsonFetcher<Record<string, { name: string; savePath: string }>>('/api/qbittorrent/categories', qbit.instanceId),
    staleTime: 60_000,
  });
  const categories = useMemo(
    () => Object.values(categoriesQuery.data ?? {}),
    [categoriesQuery.data],
  );
  // qBittorrent's save-path settings, only so the empty Save at field can show
  // where the torrent really goes: the picker above doesn't wait on them.
  const categoryDetails = useCategoryDetails().data;
  const selectedCategory = category === NO_CATEGORY ? undefined : category;
  // Under automatic management qBittorrent picks the folder from the category.
  const autoPicksFolder = autoTmm === 'on';
  const emptySavePathFolder = categoryDetails
    ? addSaveFolder(categoryDetails, selectedCategory, autoTmm === QBIT_DEFAULT ? undefined : autoPicksFolder)
    : null;
  // Like qBittorrent's own add dialog: in manual mode a category fills Save at
  // with its folder, until the user edits the field. Left empty, the torrent
  // went to the default save path, not the category's folder.
  const manualMode = autoTmm === 'off' || (autoTmm === QBIT_DEFAULT && categoryDetails?.autoTmmByDefault === false);
  const categoryFolder = manualMode && selectedCategory && categoryDetails
    ? addSaveFolder(categoryDetails, selectedCategory, true)
    : null;
  const shownSavePath = savePath ?? categoryFolder ?? '';

  const tagOptions = useTorrentOptions();
  const tagSuggestions = (tagOptions.data?.tags ?? [])
    .filter((tag) => !tags.includes(tag))
    .sort((a, b) => a.localeCompare(b));
  const advancedSet = [
    rename.trim(),
    autoTmm !== QBIT_DEFAULT,
    contentLayout !== QBIT_DEFAULT,
    canBandwidth && dlLimit.value.trim(),
    canBandwidth && upLimit.value.trim(),
    skipChecking,
    topOfQueue,
  ].filter(Boolean).length;

  const addMutation = useMutation({
    // `draft`: the Sonarr/Radarr choices when the files are picked for them (the advanced fallback).
    mutationFn: async ({ review, options, input, instanceId }: { review: boolean; options: AddTorrentOptions; input: AddInput; draft?: FallbackDraft; instanceId: string | undefined }) => {
      // With review, add .torrent files stopped so files can be deselected
      // before any data downloads. Magnets can't fetch metadata while stopped,
      // so they start with stopCondition=MetadataReceived: qBittorrent stops
      // them automatically once metadata arrives, before downloading data.
      // Direct add skips review and just honors the "Start torrent" checkbox.
      const paused = review ? input.kind === 'file' : !startTorrent;
      // From what is sent: the Sonarr/Radarr file picker sends no options, so its save path stays.
      const savepath = options.autoTMM === true ? undefined : shownSavePath.trim() || undefined;

      const res = input.kind === 'magnet'
        ? await fetch(withInstanceQuery('/api/qbittorrent', instanceId), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...options,
              urls: input.lines.join('\n'),
              category: selectedCategory,
              savepath,
              paused,
              stopCondition: review ? 'MetadataReceived' : undefined,
            }),
          })
        : await (() => {
            const formData = new FormData();
            for (const file of input.files) formData.append('file', file);
            if (selectedCategory) formData.append('category', selectedCategory);
            if (savepath) formData.append('savepath', savepath);
            formData.append('paused', String(paused));
            for (const [key, value] of Object.entries(options)) {
              if (value === undefined) continue;
              // One field per tag, so a tag never has to be split back out.
              if (Array.isArray(value)) for (const tag of value) formData.append(key, tag);
              else formData.append(key, String(value));
            }
            return fetch(withInstanceQuery('/api/qbittorrent', instanceId), { method: 'POST', body: formData });
          })();

      const data = await parseApiResult(res);
      // ApiError carries the status so a 401 reaches the global MutationCache
      // handler (redirect); a 200 with success:false toasts as a normal failure.
      if (!res.ok || data.error || (data.success !== true && !Array.isArray(data.results))) {
        throw new ApiError(res.status, data.error || 'Failed to add torrent');
      }
      return data;
    },
    onSuccess: (data, { review, draft, input, instanceId }) => {
      if (data.results) {
        showResults(input, data.results);
        return;
      }
      setAddResults(null);
      if (review) {
        if (data.hash) {
          // The files go to Sonarr/Radarr only when this add was for them.
          setFallback(draft ?? null);
          setReviewName(data.name ?? null);
          setReviewInstance(instanceId);
          setReviewHash(data.hash);
          return;
        }
        // The torrent was added (stopped) but the API returned no hash, so the
        // file-selection step can't run — say so instead of pretending the
        // direct add path was taken.
        toast.warning('Torrent added stopped, but file selection was unavailable');
        router.push('/torrents');
        return;
      }
      toast.success('Torrent added');
      router.push('/torrents');
    },
    onError: (err) => {
      // What is on screen now is what failed; the last list no longer is.
      setAddResults(null);
      if (err instanceof ApiError && err.status === 401) return;
      toast.error(err instanceof Error ? err.message : 'Failed to add torrent');
    },
  });
  const adding = addMutation.isPending;

  /** All in: say so and go back. Otherwise list how each went and leave only the ones not added to fix or retry. */
  function showResults(input: AddInput, results: AddItemResult[]) {
    const added = results.filter((item) => item.result === 'added').length;
    const existing = results.filter((item) => item.result === 'exists').length;
    const failedIndexes = new Set(results.filter((item) => item.result === 'failed').map((item) => item.index));
    if (failedIndexes.size === 0) {
      const parts = [added > 0 && `${added} torrent${added === 1 ? '' : 's'} added`, existing > 0 && `${existing} already in qBittorrent`].filter(Boolean);
      toast.success(parts.join(', '));
      router.push('/torrents');
      return;
    }
    const labels = input.kind === 'magnet' ? input.lines.map(lineLabel) : input.files.map((file) => file.name);
    setAddResults(results.map((result) => ({ label: labels[result.index] ?? `Item ${result.index + 1}`, result })));
    if (input.kind === 'magnet') setLinksText(input.lines.filter((_, index) => failedIndexes.has(index)).join('\n'));
    else setTorrentFiles(input.files.filter((_, index) => failedIndexes.has(index)));
    toast.error(`${failedIndexes.size} of ${results.length} not added`);
  }

  function addFiles(picked: File[]) {
    const next = [...torrentFiles];
    for (const file of picked) if (!next.some((kept) => sameFile(kept, file))) next.push(file);
    if (next.length > MAX_ITEMS) toast.error(`Up to ${MAX_ITEMS} files at once`);
    setTorrentFiles(next.slice(0, MAX_ITEMS));
  }

  /** The options as the server takes them; null after saying what is wrong. */
  function addOptions(): AddTorrentOptions | null {
    const dl = canBandwidth ? speedLimitBytes(dlLimit) : 0;
    const up = canBandwidth ? speedLimitBytes(upLimit) : 0;
    if (dl === null || up === null) {
      toast.error('Enter a speed limit from 0 to 2047 MB/s');
      return null;
    }
    return {
      tags: tags.length > 0 ? tags : undefined,
      rename: rename.trim() || undefined,
      sequentialDownload: inOrder || undefined,
      firstLastPiecePrio: inOrder || undefined,
      autoTMM: autoTmm === QBIT_DEFAULT ? undefined : autoTmm === 'on',
      contentLayout: contentLayout === QBIT_DEFAULT ? undefined : contentLayout,
      skipChecking: skipChecking || undefined,
      addToTopOfQueue: topOfQueue || undefined,
      dlLimit: dl || undefined,
      upLimit: up || undefined,
    };
  }

  function currentInput(): AddInput {
    return addMode === 'magnet' ? { kind: 'magnet', lines } : { kind: 'file', files: torrentFiles };
  }

  function handleAddTorrent(review: boolean) {
    if (addMode === 'magnet' && lines.length === 0) {
      toast.error('Please enter a magnet link or a .torrent link');
      return;
    }
    if (addMode === 'file' && torrentFiles.length === 0) {
      toast.error('Please select a .torrent file');
      return;
    }
    if (itemCount > MAX_ITEMS) {
      toast.error(`Up to ${MAX_ITEMS} torrents at once`);
      return;
    }
    const options = addOptions();
    if (options) addMutation.mutate({ review, options, input: currentInput(), instanceId: qbit.instanceId });
  }

  if (reviewHash) {
    // The name is only sent with a qBittorrent-only add, not the Sonarr/Radarr fallback.
    // A link's name is only known once qBittorrent lists it.
    const displayName = (!fallback && rename.trim()) ||
      (addMode === 'magnet'
        ? magnetDisplayName(lines[0] ?? '') || reviewName
        : torrentFiles[0]?.name.replace(/\.torrent$/i, '')) || 'New Torrent';
    return (
      <ReviewStep
        hash={reviewHash}
        instanceId={reviewInstance}
        displayName={displayName}
        startTorrent={startTorrent}
        stopOnMetadata={addMode === 'magnet'}
        fallback={fallback ? { draft: fallback, source: addMode === 'magnet' ? 'MAGNET' : 'TORRENT_FILE' } : undefined}
      />
    );
  }

  return (
    <div className="space-y-4 animate-content-in">
      <PageHeader title="Add Torrent" />

      <div className="rounded-xl border bg-card p-4 space-y-4">
        <p className="text-sm text-muted-foreground">
          Add torrents by magnet link, .torrent link or .torrent file, one or several at once.
        </p>
        {prefill && (
          <p className="text-xs text-muted-foreground">
            Sending {prefill.title} again: paste the magnet link or choose the .torrent file again. Helprr does not keep them.
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            aria-pressed={addMode === 'magnet'}
            variant={addMode === 'magnet' ? 'default' : 'outline'}
            size="sm"
            onClick={() => { setAddMode('magnet'); setAddResults(null); }}
            className="flex-1"
          >
            <LinkIcon className="mr-2 h-4 w-4" />
            Links
          </Button>
          <Button
            aria-pressed={addMode === 'file'}
            variant={addMode === 'file' ? 'default' : 'outline'}
            size="sm"
            onClick={() => { setAddMode('file'); setAddResults(null); }}
            className="flex-1"
          >
            <FileUp className="mr-2 h-4 w-4" />
            Torrent Files
          </Button>
        </div>

        {addResults && <AddResults items={addResults} onDismiss={() => setAddResults(null)} />}

        {addMode === 'magnet' ? (
          <div className="space-y-1.5">
            <Textarea
              aria-label="Magnet or .torrent links"
              placeholder={'magnet:?xt=urn:btih:…\nhttps://…/file.torrent'}
              value={linksText}
              onChange={(e) => setLinksText(e.target.value)}
              rows={3}
              className="min-h-24 break-all"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
            />
            <p className="text-xs text-muted-foreground">
              One per line: magnet links, or http(s) links to .torrent files.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".torrent"
              multiple
              className="hidden"
              onChange={(e) => {
                addFiles([...(e.target.files ?? [])]);
                // The same file can be picked again after it is removed.
                e.target.value = '';
              }}
            />
            {sharedFiles && sharedQuery.isPending && canAddTorrents && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Opening the shared files…
              </p>
            )}
            {sharedQuery.isError && (
              <p className="text-xs text-destructive">
                {sharedQuery.error instanceof Error ? sharedQuery.error.message : 'The shared files could not be opened'}
              </p>
            )}
            {torrentFiles.length > 0 && (
              <ul className="divide-y divide-border/50 rounded-lg border" aria-label="Chosen files">
                {torrentFiles.map((file, index) => (
                  <li key={`${file.name}-${file.size}-${file.lastModified}-${index}`} className="flex min-h-11 items-center gap-2 pl-3">
                    <File className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate text-sm">{file.name}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11 shrink-0"
                      aria-label={`Remove ${file.name}`}
                      disabled={adding}
                      onClick={() => setTorrentFiles((prev) => prev.filter((_, i) => i !== index))}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <Button
              variant="outline"
              className="w-full"
              onClick={() => fileInputRef.current?.click()}
              disabled={adding}
            >
              <FileUp className="mr-2 h-4 w-4" />
              {torrentFiles.length > 0 ? 'Add more .torrent files' : 'Choose .torrent files'}
            </Button>
          </div>
        )}

        {canLink && (
          <RadioGroup label="Where it goes" className="space-y-2">
            <DestinationOption
              selected={destination === 'arr'}
              disabled={arrBusy || adding}
              onSelect={() => setDestination('arr')}
              title="Send to Sonarr or Radarr"
              badge="Recommended"
              description="For a movie or an episode: it downloads through Sonarr or Radarr, which import and rename it into your library like anything they grab."
            />
            <DestinationOption
              selected={destination === 'client'}
              disabled={arrBusy || adding}
              onSelect={() => setDestination('client')}
              title="Add to qBittorrent only"
              description="It downloads where you choose, and you can pick which files. Nothing is imported."
            />
          </RadioGroup>
        )}

        {/* Kept mounted while hidden: a look at the other option keeps the title, the check and a sent request's id. */}
        {canLink && destination === 'arr' && arrServices?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {arrConnected ? "You can't add to the app that is connected." : 'Neither Sonarr nor Radarr is connected.'}
          </p>
        )}
        {canLink && destination === 'arr' && arrInstances.isPending && (
          <p className="text-sm text-muted-foreground" role="status">
            {isQueryOffline(arrInstances) ? "You're offline" : 'Loading Sonarr and Radarr…'}
          </p>
        )}
        {canLink && !arrInstances.isPending && arrServices?.length !== 0 && (
          <div hidden={destination !== 'arr'}>
            <ManualDownloadForm
              defaultService={arrServices?.length === 1 ? arrServices[0] : undefined}
              release={addMode === 'magnet' ? { kind: 'magnet', magnet: arrMagnet } : { kind: 'file', file: arrFile }}
              suggestedName={arrMagnet ? magnetDisplayName(arrMagnet) ?? '' : ''}
              prefill={prefill}
              // Picking files adds the torrent stopped first (the same step as "Choose Files").
              onChooseFiles={canReview ? (draft) => addMutation.mutate({ review: true, options: {}, draft, input: currentInput(), instanceId: qbit.instanceId }) : undefined}
              choosingFiles={adding}
              sourceHint={arrUnsupported
                ? 'Sonarr and Radarr take one magnet link or one .torrent file. For a .torrent link or several torrents, choose Add to qBittorrent only.'
                : undefined}
            />
          </div>
        )}
        {destination === 'client' && (
        <>
        <div className="space-y-3 pt-1">
          {qbit.multiInstance && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="qbit-instance">
                qBittorrent
              </label>
              <Select
                value={qbit.current?.id ?? ''}
                onValueChange={(id) => {
                  qbit.select(id);
                  // Categories are each qBittorrent's own.
                  setCategory(NO_CATEGORY);
                }}
                disabled={adding}
              >
                <SelectTrigger id="qbit-instance" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {qbit.instances.map((instance) => (
                    <SelectItem key={instance.id} value={instance.id}>
                      {instance.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="save-path">
              Save at
            </label>
            <div className="flex gap-2">
              <Input
                id="save-path"
                placeholder={emptySavePathFolder ?? (autoPicksFolder ? 'Set by the category' : 'qBittorrent default')}
                value={autoPicksFolder ? '' : shownSavePath}
                onChange={(e) => setSavePath(e.target.value)}
                disabled={autoPicksFolder}
              />
              <FolderPickerButton purpose="add" value={shownSavePath} onPick={setSavePath} disabled={autoPicksFolder} />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="category">
              Category
            </label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger id="category" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_CATEGORY}>None</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c.name} value={c.name}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">Tags</span>
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-x-2 gap-y-3">
                {tags.map((tag) => (
                  <Button
                    key={tag}
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="relative max-w-full touch-target-y"
                    aria-label={`Remove tag ${tag}`}
                    onClick={() => setTags((prev) => prev.filter((t) => t !== tag))}
                  >
                    <span className="truncate">{tag}</span>
                    <X className="h-3.5 w-3.5" />
                  </Button>
                ))}
              </div>
            )}
            <TagAdder
              className="space-y-3"
              suggestions={tagSuggestions}
              pending={false}
              onAdd={(tag) => {
                if (!tags.includes(tag) && tags.length >= MAX_TAGS) {
                  toast.error(`Up to ${MAX_TAGS} tags`);
                  return false;
                }
                setTags((prev) => (prev.includes(tag) ? prev : [...prev, tag]));
                return true;
              }}
            />
          </div>

          <CheckRow checked={startTorrent} onChange={setStartTorrent} label="Start torrent" />
          <CheckRow
            checked={inOrder}
            onChange={setInOrder}
            label="Download in order"
            hint="First and last pieces first, then the rest in order, so a video can play while it downloads."
          />

          <button
            type="button"
            className="flex min-h-11 w-full items-center gap-1.5 text-left text-sm font-medium"
            aria-expanded={showAdvanced}
            aria-controls="add-advanced"
            onClick={() => setShowAdvanced((open) => !open)}
          >
            {showAdvanced ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            Advanced
            {!showAdvanced && advancedSet > 0 && (
              <span className="text-xs font-normal text-muted-foreground">· {advancedSet} set</span>
            )}
          </button>

          {showAdvanced && (
            <div id="add-advanced" className="space-y-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground" htmlFor="rename">
                  Name in qBittorrent
                </label>
                <Input
                  id="rename"
                  placeholder="The torrent's own name"
                  value={rename}
                  maxLength={255}
                  onChange={(e) => setRename(e.target.value)}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground" htmlFor="auto-tmm">
                  Automatic management
                </label>
                <Select value={autoTmm} onValueChange={(value) => setAutoTmm(value as typeof autoTmm)}>
                  <SelectTrigger id="auto-tmm" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={QBIT_DEFAULT}>qBittorrent default</SelectItem>
                    <SelectItem value="on">On: the category picks the folder</SelectItem>
                    <SelectItem value="off">Off</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground" htmlFor="content-layout">
                  Content layout
                </label>
                <Select value={contentLayout} onValueChange={(value) => setContentLayout(value as typeof contentLayout)}>
                  <SelectTrigger id="content-layout" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={QBIT_DEFAULT}>qBittorrent default</SelectItem>
                    {CONTENT_LAYOUTS.map((layout) => (
                      <SelectItem key={layout.value} value={layout.value}>
                        {layout.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {canBandwidth && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <SpeedLimitField id="dl-limit" label="Download limit" draft={dlLimit} onChange={setDlLimit} />
                  <SpeedLimitField id="up-limit" label="Upload limit" draft={upLimit} onChange={setUpLimit} />
                </div>
              )}

              <CheckRow
                checked={skipChecking}
                onChange={setSkipChecking}
                label="Skip hash check"
                hint="Only when the complete files are already in the save folder."
              />
              <CheckRow checked={topOfQueue} onChange={setTopOfQueue} label="Add to top of queue" />
            </div>
          )}
        </div>

        <div className="space-y-2 pt-2">
          {canReview && !several && (
            <Button
              onClick={() => handleAddTorrent(true)}
              disabled={adding}
              className="w-full"
            >
              {adding && addMutation.variables?.review ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Adding...
                </>
              ) : (
                'Next: Choose Files'
              )}
            </Button>
          )}
          <div className="flex gap-2">
            <Button
              variant={canReview && !several ? 'outline' : 'default'}
              onClick={() => handleAddTorrent(false)}
              disabled={adding}
              className="flex-1"
            >
              {adding && !addMutation.variables?.review ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Adding...
                </>
              ) : several ? (
                `Add ${itemCount} Torrents`
              ) : (
                'Add Torrent'
              )}
            </Button>
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => router.push('/torrents')}
              disabled={adding}
            >
              Cancel
            </Button>
          </div>
        </div>
        </>
        )}
      </div>
    </div>
  );
}

/** How each of a several-at-once add went; the ones not added stay in the form above. */
function AddResults({ items, onDismiss }: {
  items: Array<{ label: string; result: AddItemResult }>;
  onDismiss: () => void;
}) {
  const failedCount = items.filter(({ result }) => result.result === 'failed').length;
  const ref = useRef<HTMLElement>(null);
  // It appears at the top of the form while a phone is still scrolled down at
  // the Add button, where only the toast said anything had failed. The scroll
  // margin clears the sticky page toolbar (about 3.5rem) below the inset.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
  }, [items]);
  return (
    <section
      ref={ref}
      className="space-y-2 rounded-lg border border-destructive/40 p-3 scroll-mt-[calc(var(--header-height,0px)+4.25rem)]"
      aria-live="polite"
    >
      <p className="flex items-center gap-2 text-sm font-medium text-destructive">
        <CircleAlert className="h-4 w-4 shrink-0" />
        {failedCount} of {items.length} not added
      </p>
      <ul className="space-y-1.5">
        {items.map(({ label, result }) => (
          <li key={result.index} className="flex gap-2 text-xs">
            {result.result === 'failed'
              ? <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
              : <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-green-500" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{label}</span>
              <span className={`block ${result.result === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>
                {result.result === 'added' ? 'Added' : result.result === 'exists' ? 'Already in qBittorrent' : result.error}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">The ones not added are left below to fix or try again.</p>
        <Button type="button" variant="ghost" size="sm" className="touch-target-y shrink-0" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </section>
  );
}

function CheckRow({ checked, onChange, label, hint }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex min-h-11 items-center gap-2 py-1">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="rounded border-border h-4 w-4 shrink-0"
      />
      <span>
        <span className="block text-sm">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

/** A speed limit typed in KB/s or MB/s; empty is no limit. */
function SpeedLimitField({ id, label, draft, onChange }: {
  id: string;
  label: string;
  draft: SpeedDraft;
  onChange: (draft: SpeedDraft) => void;
}) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-muted-foreground" htmlFor={id}>
        {label}
      </label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          min="0"
          step="0.1"
          placeholder="Unlimited"
          value={draft.value}
          onChange={(e) => onChange({ ...draft, value: e.target.value })}
          className="flex-1"
        />
        <Select value={draft.unit} onValueChange={(unit) => onChange({ ...draft, unit: unit as SpeedUnit })}>
          <SelectTrigger aria-label={`${label} unit`} className="w-24">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="KB/s">KB/s</SelectItem>
            <SelectItem value="MB/s">MB/s</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function DestinationOption({ selected, disabled, onSelect, title, badge, description }: {
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  title: string;
  badge?: string;
  description: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={`press-feedback flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors disabled:opacity-60 ${selected ? 'border-primary bg-primary/5' : 'border-border hover:bg-accent/40'}`}
    >
      <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-primary' : 'border-muted-foreground'}`}>
        {selected && <span className="h-2 w-2 rounded-full bg-primary" />}
      </span>
      <span className="space-y-0.5">
        <span className="flex items-center gap-2 text-sm font-medium">
          {title}
          {badge && <span className="rounded border border-primary/40 px-1 text-[10px] font-medium text-primary">{badge}</span>}
        </span>
        <span className="block text-xs text-muted-foreground">{description}</span>
      </span>
    </button>
  );
}

function ReviewStep({
  hash,
  instanceId,
  displayName,
  startTorrent,
  stopOnMetadata,
  fallback,
}: {
  hash: string;
  /** The qBittorrent the torrent was added to. */
  instanceId: string | undefined;
  displayName: string;
  startTorrent: boolean;
  stopOnMetadata: boolean;
  /** Sending to Sonarr/Radarr (the advanced fallback): its check and start replace Add / Cancel. */
  fallback?: { draft: FallbackDraft; source: 'MAGNET' | 'TORRENT_FILE' };
}) {
  const router = useRouter();
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  // null = untouched; top-level folders render expanded by default.
  const [expandedDirs, setExpandedDirs] = useState<Set<string> | null>(null);
  const [fileFilter, setFileFilter] = useState('');

  // Poll for files until metadata arrives (magnets fetch metadata even while
  // stopped); once the file list exists it's static, so polling stops.
  const filesQuery = useQuery({
    queryKey: ['qbittorrent', hash, 'add-review-files', qbitInstanceKey(instanceId)],
    queryFn: jsonFetcher<{ files: TorrentFile[] }>(`/api/qbittorrent/${hash}/files`, instanceId),
    select: (d) => d.files ?? [],
    refetchInterval: (query) => ((query.state.data?.files?.length ?? 0) > 0 ? false : 1500),
    refetchIntervalInBackground: false,
  });
  const files = useMemo(() => filesQuery.data ?? [], [filesQuery.data]);
  const hasMetadata = files.length > 0;

  // Magnets fetch metadata while running (stopped torrents can't). qBittorrent
  // 4.6+ auto-stops via stopCondition=MetadataReceived; this covers older
  // versions by stopping as soon as the file list first appears. The request
  // promise is kept so confirm can await it — otherwise a late-landing stop
  // could re-stop a torrent the user just started.
  const stopPendingRef = useRef(stopOnMetadata);
  const stopRequestRef = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!hasMetadata || !stopPendingRef.current) return;
    stopPendingRef.current = false;
    stopRequestRef.current = fetch(withInstanceQuery(`/api/qbittorrent/${hash}`, instanceId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' }),
    }).then(
      () => undefined,
      () => undefined, // best effort — confirm still applies priorities
    );
  }, [hasMetadata, hash, instanceId]);

  const defaultExpandedDirs = useMemo(() => {
    const roots = new Set<string>();
    for (const f of files) {
      const slash = f.name.indexOf('/');
      if (slash > 0) roots.add(f.name.slice(0, slash));
    }
    return roots;
  }, [files]);
  const effectiveExpandedDirs = expandedDirs ?? defaultExpandedDirs;

  const filterText = fileFilter.trim().toLowerCase();
  const tree = useMemo(() => {
    const visible = filterText
      ? files.filter((f) => f.name.toLowerCase().includes(filterText))
      : files;
    // Reuse the shared tree helpers by expressing local selection as priority.
    return buildFileTree(
      visible.map((f) => ({ ...f, priority: excluded.has(f.index) ? 0 : 1 })),
    );
  }, [files, excluded, filterText]);

  const selectedCount = files.length - excluded.size;
  const selectedSize = useMemo(
    () => files.reduce((sum, f) => (excluded.has(f.index) ? sum : sum + f.size), 0),
    [files, excluded],
  );

  const setSelected = useCallback((indices: number[], selected: boolean) => {
    setExcluded((prev) => {
      const next = new Set(prev);
      for (const index of indices) {
        if (selected) next.delete(index);
        else next.add(index);
      }
      return next;
    });
  }, []);

  const toggleDir = useCallback((path: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev ?? defaultExpandedDirs);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, [defaultExpandedDirs]);

  const confirmMutation = useMutation({
    mutationFn: async () => {
      // Let the fallback stop settle first so it can't land after our start.
      if (stopRequestRef.current) await stopRequestRef.current;
      if (excluded.size > 0) {
        const res = await fetch(withInstanceQuery(`/api/qbittorrent/${hash}/files/priority`, instanceId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: [...excluded], priority: 0 }),
        });
        if (!res.ok) {
          const data = await parseApiResult(res);
          throw new ApiError(res.status, data.error || 'Failed to skip deselected files');
        }
      }
      if (startTorrent) {
        const res = await fetch(withInstanceQuery(`/api/qbittorrent/${hash}`, instanceId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'start' }),
        });
        if (!res.ok) {
          const data = await parseApiResult(res);
          throw new ApiError(res.status, data.error || 'Failed to start torrent');
        }
      }
    },
    onSuccess: () => {
      toast.success('Torrent added');
      router.push('/torrents');
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) return;
      toast.error(err instanceof Error ? err.message : 'Failed to add torrent');
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(withInstanceQuery(`/api/qbittorrent/${hash}`, instanceId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', deleteFiles: false }),
      });
      if (!res.ok) {
        const data = await parseApiResult(res);
        // qBittorrent no longer has it, which is what Cancel wants.
        if (res.status === 404 && data.gone === true) return;
        throw new ApiError(res.status, data.error || 'Failed to remove torrent');
      }
    },
    onSuccess: () => {
      toast.success('Torrent removed');
      router.push('/torrents');
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) return;
      toast.error(err instanceof Error ? err.message : 'Failed to remove torrent');
    },
  });

  const busy = confirmMutation.isPending || cancelMutation.isPending;
  // The selection is what is being checked or started: it holds still meanwhile.
  const fallbackRunning = useIsMutating({ mutationKey: fallbackMutationKey(hash) }) > 0;
  const locked = busy || fallbackRunning;
  const selectedIndexes = useMemo(() => files.filter((f) => !excluded.has(f.index)).map((f) => f.index), [files, excluded]);
  const beforeStart = useCallback(async () => {
    if (stopRequestRef.current) await stopRequestRef.current;
  }, []);
  const cancelTorrent = useCallback(() => cancelMutation.mutate(), [cancelMutation]);

  return (
    <div className="space-y-3 animate-content-in">
      <PageHeader title="Choose Files" subtitle={displayName} showBack={false} />

      {!hasMetadata ? (
        <div className="rounded-xl border bg-card p-8 flex flex-col items-center gap-3 text-center">
          {filesQuery.isError ? (
            <p className="text-sm text-muted-foreground">
              {filesQuery.error instanceof Error ? filesQuery.error.message : 'Failed to fetch files'}
            </p>
          ) : (
            <>
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">Retrieving metadata from peers…</p>
              <p className="text-xs text-muted-foreground">
                The torrent stops once metadata arrives so you can pick files before downloading.
              </p>
            </>
          )}
          <Button
            variant="outline"
            className="w-full"
            onClick={() => cancelMutation.mutate()}
            disabled={busy}
          >
            {cancelMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Cancel
          </Button>
        </div>
      ) : (
        <>
          <fieldset disabled={locked} className="min-w-0 space-y-3">
          {/* Selection summary + bulk controls */}
          <div className="rounded-xl bg-card p-3 space-y-2.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {selectedCount} of {files.length} file{files.length !== 1 ? 's' : ''} selected
              </span>
              <span>{formatBytes(selectedSize)}</span>
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={() => setExcluded(new Set())}
              >
                Select All
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={() => setExcluded(new Set(files.map((f) => f.index)))}
              >
                Select None
              </Button>
            </div>
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Filter files…"
                value={fileFilter}
                onChange={(e) => setFileFilter(e.target.value)}
                className="pl-8 h-8 text-sm"
              />
            </div>
          </div>

          {/* File tree */}
          <div className="rounded-xl bg-card overflow-hidden">
            {tree.length === 0 ? (
              <p className="p-6 text-center text-xs text-muted-foreground">No files match the filter</p>
            ) : (
              tree.map((node) => (
                <ReviewNodeRow
                  key={node.type === 'file' ? `f-${node.file.index}` : `d-${node.path}`}
                  node={node}
                  depth={0}
                  expandedDirs={effectiveExpandedDirs}
                  forceExpand={filterText.length > 0}
                  onToggleDir={toggleDir}
                  onSetSelected={setSelected}
                />
              ))
            )}
          </div>
          </fieldset>

          {fallback ? (
            <FallbackActions
              hash={hash}
              draft={fallback.draft}
              source={fallback.source}
              selectedIndexes={selectedIndexes}
              disabled={busy}
              beforeStart={beforeStart}
              cancelling={cancelMutation.isPending}
              onCancel={cancelTorrent}
            />
          ) : (
          <div className="flex gap-2 pb-4">
            <Button
              className="flex-1"
              onClick={() => confirmMutation.mutate()}
              disabled={busy || selectedCount === 0}
            >
              {confirmMutation.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Adding...
                </>
              ) : startTorrent ? (
                'Add & Start'
              ) : (
                'Add Stopped'
              )}
            </Button>
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => cancelMutation.mutate()}
              disabled={busy}
            >
              {cancelMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Cancel
            </Button>
          </div>
          )}
        </>
      )}
    </div>
  );
}

interface ReviewNodeRowProps {
  node: TreeNode;
  depth: number;
  expandedDirs: Set<string>;
  forceExpand: boolean;
  onToggleDir: (path: string) => void;
  onSetSelected: (indices: number[], selected: boolean) => void;
}

function ReviewNodeRow(props: ReviewNodeRowProps) {
  if (props.node.type === 'file') {
    return <ReviewFileRow node={props.node} depth={props.depth} onSetSelected={props.onSetSelected} />;
  }
  return <ReviewDirRow {...props} node={props.node} />;
}

function ReviewDirRow({
  node,
  depth,
  expandedDirs,
  forceExpand,
  onToggleDir,
  onSetSelected,
}: ReviewNodeRowProps & { node: DirNode }) {
  const expanded = forceExpand || expandedDirs.has(node.path);
  const checkState = getCheckState(node);
  const indent = Math.min(depth, 4) * 16;

  return (
    <>
      <div className="border-b border-border/50">
        <div
          className="flex items-center gap-2 px-3 py-2.5"
          style={{ paddingLeft: `${12 + indent}px` }}
        >
          <input
            type="checkbox"
            checked={checkState === 'all'}
            aria-label={`Select ${node.name}`}
            ref={(el) => {
              if (el) el.indeterminate = checkState === 'indeterminate';
            }}
            onChange={() => onSetSelected(getAllFileIndices(node), checkState !== 'all')}
            className="rounded border-border h-4 w-4 shrink-0"
          />

          <button
            className="flex items-center gap-1.5 min-w-0 flex-1"
            aria-expanded={expanded}
            onClick={() => onToggleDir(node.path)}
          >
            {expanded ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="text-xs font-medium truncate">{node.name}</span>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[10px] text-muted-foreground whitespace-nowrap">
              {node.selectedCount}/{node.fileCount}
            </span>
            <span className="text-[10px] text-muted-foreground whitespace-nowrap">
              {formatBytes(node.totalSize)}
            </span>
          </div>
        </div>
      </div>

      {expanded &&
        node.children.map((child) => (
          <ReviewNodeRow
            key={child.type === 'file' ? `f-${child.file.index}` : `d-${child.path}`}
            node={child}
            depth={depth + 1}
            expandedDirs={expandedDirs}
            forceExpand={forceExpand}
            onToggleDir={onToggleDir}
            onSetSelected={onSetSelected}
          />
        ))}
    </>
  );
}

function ReviewFileRow({
  node,
  depth,
  onSetSelected,
}: {
  node: FileNode;
  depth: number;
  onSetSelected: (indices: number[], selected: boolean) => void;
}) {
  const { file } = node;
  const isSelected = file.priority > 0;
  const indent = Math.min(depth, 4) * 16;

  return (
    <div className="border-b border-border/50">
      <label
        className="flex items-start gap-2 px-3 py-2.5 cursor-pointer"
        style={{ paddingLeft: `${12 + indent}px` }}
      >
        <input
          type="checkbox"
          checked={isSelected}
          aria-label={`Select ${node.name}`}
          onChange={() => onSetSelected([file.index], !isSelected)}
          className="rounded border-border h-4 w-4 mt-0.5 shrink-0"
        />
        <File className="h-4 w-4 shrink-0 text-muted-foreground mt-0.5" />
        <span className="text-xs break-all line-clamp-2 leading-snug flex-1">{node.name}</span>
        <span className="text-[10px] text-muted-foreground shrink-0 mt-0.5">
          {formatBytes(file.size)}
        </span>
      </label>
    </div>
  );
}
