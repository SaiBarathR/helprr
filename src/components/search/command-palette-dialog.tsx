'use client';

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { Loader2, Clock, History, X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from '@/components/ui/command';
import { useMe, hasCapability } from '@/components/permission-provider';
import { FadeInImage } from '@/components/media/fade-in-image';
import { isProtectedApiImageSrc, toCachedImageSrc } from '@/lib/image';
import { suggestScopes } from '@/lib/search/parse-query';
import { canUseSearchProvider, resolveProviderFromAlias } from '@/lib/search/provider-defs';
import {
  SEARCH_MODULE_ORDER,
  isSearchModuleProvider,
  type SearchModule,
  type SearchProviderResult,
  type SearchProviderResponse,
  type SearchResult,
  type SearchResponse,
} from '@/lib/search/types';
import {
  SEARCH_MODULE_DEF,
  SEARCH_PROVIDER_ORDER,
  SEARCH_PROVIDER_UI,
  type SearchProviderUiDef,
} from '@/components/search/registry';
import { useSearchPalette } from '@/components/search/search-store';
import { useSearchHistory } from '@/lib/hooks/use-search-history';
import { useRequestedMedia } from '@/components/seerr/requested-media-provider';

const LOCAL_DEBOUNCE_MS = 280;
const MIN_LOCAL_QUERY = 2;

const couldNotSearch = (labels: string[]) => `Couldn't search all of ${new Intl.ListFormat('en').format(labels)}.`;
// A library can be missing one of its apps; any other place answers or it doesn't.
const couldNotSearchScope = ({ id, label }: SearchProviderUiDef) => (isSearchModuleProvider(id) ? couldNotSearch([label]) : `Couldn't search ${label}.`);

function providerAvailable(me: ReturnType<typeof useMe>, def: SearchProviderUiDef): boolean {
  if (!me || !canUseSearchProvider(def, (cap) => hasCapability(me, cap), me.seerrConfigured)) return false;
  if (def.requiresTmdb && !me.tmdbConfigured) return false;
  if (def.requiresSeerr && !me.seerrConfigured) return false;
  return true;
}

export function CommandPaletteDialog() {
  const open = useSearchPalette((s) => s.open);
  const setOpen = useSearchPalette((s) => s.setOpen);
  const me = useMe();
  const router = useRouter();

  const [query, setQuery] = useState('');
  const [localResults, setLocalResults] = useState<SearchResult[]>([]);
  const [providerResults, setProviderResults] = useState<SearchProviderResult[]>([]);
  const [loading, setLoading] = useState(false);
  // What to say about a place that could not be searched, so a missing title isn't read as "not there".
  const [incomplete, setIncomplete] = useState<string | null>(null);
  const [rateLimited, setRateLimited] = useState<SearchProviderResponse['rateLimited']>(undefined);
  const [activeScope, setActiveScope] = useState<SearchProviderUiDef | null>(null);

  const { recent, add: addHistory } = useSearchHistory('global');

  const trimmedQuery = query.trim();

  // Scope suggestions for short alias-like input. Suggestions only — typing
  // never activates a scope, so titles starting with an alias stay searchable.
  const scopeSuggestions = useMemo(() => {
    if (activeScope || !trimmedQuery) return [];
    return suggestScopes(trimmedQuery)
      .map((def) => SEARCH_PROVIDER_UI[def.id])
      .filter((def) => providerAvailable(me, def));
  }, [activeScope, trimmedQuery, me]);

  // The scope Tab commits: exact alias match, or the only remaining suggestion.
  const tabTarget = useMemo(() => {
    const exact = scopeSuggestions.find((def) => def.alias === trimmedQuery.toLowerCase());
    return exact ?? (scopeSuggestions.length === 1 ? scopeSuggestions[0] : undefined);
  }, [scopeSuggestions, trimmedQuery]);

  const availableProviders = useMemo(
    () => SEARCH_PROVIDER_ORDER.map((id) => SEARCH_PROVIDER_UI[id]).filter((def) => providerAvailable(me, def)),
    [me]
  );

  // Sources outside the library (TMDB, AniList), offered after library matches.
  const remoteProviders = useMemo(
    () => availableProviders.filter((def) => def.cost === 'remote'),
    [availableProviders]
  );

  // Footer hint: name the remote sources (tm, ani) when the user has them.
  const hintScopes = (remoteProviders.length > 0 ? remoteProviders : availableProviders).slice(0, 2);

  // With no library match, skip the library scopes that were just searched;
  // provider order already puts the remote sources first.
  const fallbackProviders = useMemo(
    () => availableProviders.filter((def) => !isSearchModuleProvider(def.id)),
    [availableProviders]
  );

  // Reset transient state whenever the palette closes.
  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- discard transient query, results, and scope when the palette closes
      setQuery('');
      setLocalResults([]);
      setProviderResults([]);
      setLoading(false);
      setRateLimited(undefined);
      setIncomplete(null);
      setActiveScope(null);
    }
  }, [open]);

  // Debounced fetch — scoped when a scope chip is active, local otherwise.
  useEffect(() => {
    const q = query.trim();

    if (activeScope) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear local results before a scoped search and preserve its debounce lifecycle
      setLocalResults([]);
      if (!providerAvailable(me, activeScope) || q.length < activeScope.minQuery) {
        setProviderResults([]);
        setRateLimited(undefined);
        setIncomplete(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      const controller = new AbortController();
      const timer = setTimeout(async () => {
        try {
          const res = await fetch(
            `/api/search/providers/${activeScope.id}?q=${encodeURIComponent(q)}&limit=20`,
            { signal: controller.signal }
          );
          if (!res.ok) throw new Error('provider search failed');
          const data = (await res.json()) as SearchProviderResponse;
          if (!controller.signal.aborted) {
            setProviderResults(data.results ?? []);
            setRateLimited(data.rateLimited);
            setIncomplete(data.degraded?.length && !data.rateLimited ? couldNotSearchScope(activeScope) : null);
          }
        } catch {
          if (!controller.signal.aborted) {
            setProviderResults([]);
            setRateLimited(undefined);
            setIncomplete(couldNotSearchScope(activeScope));
          }
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }, activeScope.debounceMs);
      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    }

    setProviderResults([]);
    setRateLimited(undefined);
    if (q.length < MIN_LOCAL_QUERY) {
      setLocalResults([]);
      setIncomplete(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal });
        if (!res.ok) throw new Error('search failed');
        const data = (await res.json()) as SearchResponse;
        if (!controller.signal.aborted) {
          setLocalResults(data.results ?? []);
          setIncomplete(data.degraded?.length ? couldNotSearch(data.degraded.map((module) => SEARCH_MODULE_DEF[module].label)) : null);
        }
      } catch {
        if (!controller.signal.aborted) {
          setLocalResults([]);
          setIncomplete('Search failed.');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, LOCAL_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, activeScope, me]);

  const select = useCallback(
    (route: string, term?: string) => {
      if (term?.trim()) addHistory(term.trim());
      setOpen(false);
      router.push(route);
    },
    [router, setOpen, addHistory]
  );

  const applyScope = useCallback((def: SearchProviderUiDef, preserveQuery = false) => {
    setActiveScope(def);
    if (!preserveQuery) setQuery('');
  }, []);

  // Scoped history is stored as `alias: query` — the colon keeps it
  // distinguishable from a literal search that happens to start with an alias.
  const selectRecent = useCallback(
    (term: string) => {
      const scoped = term.match(/^([a-z]{2,3}):\s*(.*)$/i);
      const def = scoped ? resolveProviderFromAlias(scoped[1]) : undefined;
      if (def && providerAvailable(me, SEARCH_PROVIDER_UI[def.id])) {
        setActiveScope(SEARCH_PROVIDER_UI[def.id]);
        setQuery(scoped![2]);
      } else {
        setQuery(term);
      }
    },
    [me]
  );

  const onInputKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Tab' && !e.shiftKey && tabTarget) {
        e.preventDefault();
        applyScope(tabTarget);
      } else if (e.key === 'Backspace' && activeScope && query === '') {
        setActiveScope(null);
      }
    },
    [tabTarget, applyScope, activeScope, query]
  );

  const grouped = useMemo(() => {
    const byModule = new Map<SearchModule, SearchResult[]>();
    for (const result of localResults) {
      const primary = result.modules[0]?.module;
      if (!primary) continue;
      const def = SEARCH_MODULE_DEF[primary];
      if (!def || !hasCapability(me, def.capability)) continue;
      const list = byModule.get(primary);
      if (list) list.push(result);
      else byModule.set(primary, [result]);
    }
    return SEARCH_MODULE_ORDER.flatMap((module) => {
      const list = byModule.get(module);
      return list && list.length ? [{ module, list }] : [];
    });
  }, [localResults, me]);

  const hasLocalResults = grouped.length > 0;
  const hasProviderResults = providerResults.length > 0;
  const placeholder = activeScope
    ? `Search ${activeScope.label}…`
    : 'Search or type a scope (tm, ani, tor…)';

  const showRateLimit = !!rateLimited && !!activeScope && !loading;

  const showEmptyLocal =
    !loading &&
    !activeScope &&
    trimmedQuery.length >= MIN_LOCAL_QUERY &&
    !hasLocalResults;

  const showEmptyScoped =
    !loading &&
    !!activeScope &&
    trimmedQuery.length >= (activeScope?.minQuery ?? MIN_LOCAL_QUERY) &&
    !hasProviderResults &&
    !showRateLimit;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        keyboardAnchorTop="12%"
        // A column, so the list (not the whole palette) shrinks above the keyboard.
        className="flex flex-col overflow-hidden p-0 top-[12%] translate-y-0 sm:max-w-xl"
      >
          <DialogTitle className="sr-only">Search</DialogTitle>
          <DialogDescription className="sr-only">
            Search your library, or type a scope alias like tm and press Tab to search a specific source.
          </DialogDescription>
          <Command shouldFilter={false} className="min-h-0 bg-transparent">
            <div className="relative border-b border-border">
              {activeScope && (
                <div className="flex items-center gap-2 px-3 pt-2">
                  <button
                    type="button"
                    aria-label={`Clear ${activeScope.label} scope`}
                    onClick={() => setActiveScope(null)}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <activeScope.icon className="size-3" />
                    {activeScope.label}
                    {activeScope.cost === 'remote' && (
                      <span className="text-[10px] uppercase tracking-wide text-amber-600 dark:text-amber-400">
                        remote
                      </span>
                    )}
                    <X className="size-3" />
                  </button>
                </div>
              )}
              <CommandInput
                value={query}
                onValueChange={setQuery}
                onKeyDown={onInputKeyDown}
                placeholder={placeholder}
              />
              {loading && (
                <Loader2 className="absolute right-3 top-3.5 size-4 animate-spin text-muted-foreground" />
              )}
            </div>
            <CommandList className="max-h-[min(60vh,420px)]">
              {!activeScope && !trimmedQuery && (
                <>
                  {recent.length > 0 && (
                    <CommandGroup heading="Recent">
                      {recent.map((term) => (
                        <CommandItem key={term} value={`recent-${term}`} onSelect={() => selectRecent(term)}>
                          <History className="size-4 shrink-0 text-muted-foreground" />
                          <span className="truncate">{term}</span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  )}
                  <CommandGroup heading="Search scopes">
                    {availableProviders.map((def) => (
                      <ScopeHelpItem key={def.id} def={def} onSelect={() => applyScope(def)} />
                    ))}
                  </CommandGroup>
                </>
              )}

              {scopeSuggestions.length > 0 && (
                <CommandGroup heading="Search scopes">
                  {scopeSuggestions.map((def) => (
                    <ScopeHelpItem
                      key={def.id}
                      def={def}
                      onSelect={() => applyScope(def)}
                      hint={def.id === tabTarget?.id ? 'Press Tab to search this scope' : undefined}
                    />
                  ))}
                </CommandGroup>
              )}

              {activeScope && !trimmedQuery && (
                <div className="px-4 py-6 text-center text-sm text-muted-foreground">
                  Type to search {activeScope.label}. Backspace or tap the chip to clear the scope.
                </div>
              )}

              {showRateLimit && (
                <div className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
                  <Clock className="size-4 shrink-0" />
                  <span>
                    {activeScope?.label} is rate-limited — try again in ~{rateLimited!.retryAfterSeconds}s
                  </span>
                </div>
              )}

              {showEmptyLocal && (
                <>
                  <div className="px-4 py-3 text-center text-sm text-muted-foreground">
                    {incomplete ?? <>No library matches found for &ldquo;{trimmedQuery}&rdquo;.</>}
                  </div>
                  {fallbackProviders.length > 0 && (
                    <CommandGroup heading="Try searching in">
                      {fallbackProviders.map((def) => (
                        <ScopeHelpItem
                          key={def.id}
                          def={def}
                          value={`fallback-${def.id}`}
                          onSelect={() => applyScope(def, true)}
                          hint={`Search ${def.label} for “${trimmedQuery}”`}
                        />
                      ))}
                    </CommandGroup>
                  )}
                </>
              )}
              {showEmptyScoped && <CommandEmpty>{incomplete ?? 'No matches in this scope.'}</CommandEmpty>}

              {hasLocalResults &&
                grouped.map(({ module, list }) => {
                  const def = SEARCH_MODULE_DEF[module];
                  return (
                    <CommandGroup key={module} heading={def.label}>
                      {list.map((result) => (
                        <LocalResultRow
                          key={result.id}
                          result={result}
                          onSelect={(route) => select(route, trimmedQuery)}
                        />
                      ))}
                    </CommandGroup>
                  );
                })}

              {incomplete && (hasLocalResults || hasProviderResults) && (
                <div className="px-4 py-2 text-center text-xs text-muted-foreground">{incomplete}</div>
              )}

              {hasLocalResults && remoteProviders.length > 0 && (
                <CommandGroup heading="Not in your library?">
                  {remoteProviders.map((def) => (
                    <ScopeHelpItem
                      key={def.id}
                      def={def}
                      value={`remote-${def.id}`}
                      onSelect={() => applyScope(def, true)}
                      hint={`Search ${def.label} for “${trimmedQuery}”`}
                    />
                  ))}
                </CommandGroup>
              )}

              {hasProviderResults && activeScope && (
                <CommandGroup heading={activeScope.label}>
                  {providerResults.map((result) => (
                    <ProviderResultRow
                      key={result.id}
                      result={result}
                      onSelect={(route) => select(route, `${activeScope.alias}: ${trimmedQuery}`)}
                    />
                  ))}
                </CommandGroup>
              )}
            </CommandList>
            {!activeScope && hintScopes.length > 0 && (
              <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
                Type {hintScopes.map((def, i) => (
                  <span key={def.id}>{i > 0 && ', '}<ScopeKbd>{def.alias}</ScopeKbd></span>
                ))}… to search one place
              </p>
            )}
          </Command>
      </DialogContent>
    </Dialog>
  );
}

function ScopeKbd({ children }: { children: string }) {
  return (
    <kbd className="rounded border border-border bg-muted px-1 py-0.5 text-[10px] font-mono text-muted-foreground">
      {children}
    </kbd>
  );
}

function ScopeHelpItem({
  def,
  onSelect,
  hint,
  value,
}: {
  def: SearchProviderUiDef;
  onSelect: () => void;
  hint?: string;
  /** cmdk value; override when the same scope can render twice (e.g. as a suggestion too). */
  value?: string;
}) {
  const Icon = def.icon;
  return (
    <CommandItem value={value ?? `scope-${def.id}`} onSelect={onSelect} className="gap-3">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="font-medium">{def.label}</span>
          <ScopeKbd>{def.alias}</ScopeKbd>
        </div>
        <div className="truncate text-xs text-muted-foreground">{hint ?? def.description}</div>
      </div>
    </CommandItem>
  );
}

function LocalResultRow({
  result,
  onSelect,
}: {
  result: SearchResult;
  onSelect: (route: string) => void;
}) {
  const poster = toCachedImageSrc(result.poster, result.posterService, { width: 92 });
  const primaryRoute = result.modules[0]?.route;
  if (!primaryRoute) return null;

  return (
    <CommandItem value={result.id} onSelect={() => onSelect(primaryRoute)} className="gap-3">
      <div className="relative h-12 w-8 shrink-0 overflow-hidden rounded bg-muted">
        {poster && (
          <FadeInImage src={poster} alt="" fill sizes="32px" className="object-cover" unoptimized={isProtectedApiImageSrc(poster)} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{result.title}</div>
        {result.subtitle && (
          <div className="truncate text-xs text-muted-foreground">{result.subtitle}</div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {result.modules.map(({ module }) => {
          const def = SEARCH_MODULE_DEF[module];
          const Icon = def.icon;
          return (
            <span
              key={module}
              title={def.label}
              className="flex items-center gap-1 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground"
            >
              <Icon className="size-3" />
            </span>
          );
        })}
      </div>
    </CommandItem>
  );
}

function ProviderResultRow({
  result,
  onSelect,
}: {
  result: SearchProviderResult;
  onSelect: (route: string) => void;
}) {
  const def = SEARCH_PROVIDER_UI[result.provider];
  const Icon = def.icon;
  const poster = toCachedImageSrc(result.poster, result.posterService, { width: 92 });
  // Same outstanding-request set the Discover cards read; fetched once per session.
  const me = useMe();
  const canRequest = !!me?.seerrConfigured && hasCapability(me, 'requests.create');
  const { isRequested } = useRequestedMedia(canRequest && !!result.tmdb);
  const badge = result.badge
    ?? (result.tmdb && isRequested(result.tmdb.mediaType, result.tmdb.id) ? 'Requested' : undefined);

  return (
    <CommandItem value={result.id} onSelect={() => onSelect(result.route)} className="gap-3">
      <div className="relative h-12 w-8 shrink-0 overflow-hidden rounded bg-muted">
        {poster && (
          <FadeInImage src={poster} alt="" fill sizes="32px" className="object-cover" unoptimized={isProtectedApiImageSrc(poster)} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{result.title}</div>
        {result.subtitle && (
          <div className="truncate text-xs text-muted-foreground">{result.subtitle}</div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {badge && (
          <span className="rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {badge}
          </span>
        )}
        <span
          title={def.label}
          className="flex items-center gap-1 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground"
        >
          <Icon className="size-3" />
        </span>
      </div>
    </CommandItem>
  );
}
