'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { Loader2, Search, X } from 'lucide-react';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { useSearchHistory } from '@/lib/hooks/use-search-history';
import { useSearchHistoryListbox } from '@/lib/hooks/use-search-history-listbox';
import { SearchHistoryDropdown } from './search-history-dropdown';

interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** A shorter placeholder below sm (640px), where the field shares a narrow row. */
  compactPlaceholder?: string;
  /** When set, recent searches are remembered and shown under the bar on focus. */
  historyKey?: string;
  /** Debounce before `onChange` fires. Lower it for instant in-memory filtering. */
  debounceMs?: number;
}

export function SearchBar({ value, onChange, placeholder = 'Search…', compactPlaceholder, historyKey, debounceMs = 700 }: SearchBarProps) {
  const narrow = useIsMobile(639);
  const [internal, setInternal] = useState(value);
  const [open, setOpen] = useState(false);
  const [debouncing, setDebouncing] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { recent, add, remove } = useSearchHistory(historyKey ?? '');

  // Read when a report is due rather than depended on, so the effect below
  // runs for the box's own text only. Run on every parent render, it reported
  // the text the box had mounted with over a value that arrived afterwards:
  // a search restored after a reload was replaced by the empty box.
  const parent = useEffectEvent(() => ({ value, onChange }));

  useEffect(() => {
    // The parent already has this text; there is nothing to tell it.
    if (internal === parent().value) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- settle the debounce spinner when the parent already has the current draft
      setDebouncing(false);
      return;
    }
    if (internal === '') {
      setDebouncing(false);
      parent().onChange('');
      return;
    }

    setDebouncing(true);
    const timer = setTimeout(() => {
      setDebouncing(false);
      parent().onChange(internal);
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [internal, debounceMs]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync the editable search draft when the parent restores or replaces its value
    setInternal(value);
  }, [value]);

  const commit = () => {
    if (historyKey && internal.trim()) add(internal.trim());
  };

  const query = internal.trim().toLowerCase();
  const items = query
    ? recent.filter((h) => h.toLowerCase().includes(query) && h.toLowerCase() !== query)
    : recent;

  const select = (term: string) => {
    setInternal(term);
    onChange(term);
    if (historyKey) add(term);
    setOpen(false);
  };

  const listbox = useSearchHistoryListbox({
    items,
    open: !!historyKey && open,
    onSelect: select,
    onClose: () => setOpen(false),
  });

  const showHistory = !!historyKey && open && items.length > 0;

  return (
    // A container, so a field squeezed under 7rem (a crowded phone row) drops
    // its placeholder to the magnifier rather than show a clipped word.
    <div className="relative @container" ref={wrapperRef}>
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
      <Input
        placeholder={narrow && compactPlaceholder ? compactPlaceholder : placeholder}
        // The name without the placeholder's trailing ellipsis, which screen readers read out.
        aria-label={placeholder.replace(/…$/, '')}
        value={internal}
        onChange={(e) => {
          setInternal(e.target.value);
          if (historyKey) setOpen(true);
        }}
        onFocus={() => historyKey && setOpen(true)}
        onBlur={() => {
          commit();
          setOpen(false);
        }}
        onKeyDown={(e) => {
          listbox.onInputKeyDown(e);
          if (e.defaultPrevented) return;
          if (e.key === 'Enter') {
            commit();
            setOpen(false);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        role={historyKey ? 'combobox' : undefined}
        aria-expanded={historyKey ? showHistory : undefined}
        aria-controls={showHistory ? listbox.listboxId : undefined}
        aria-autocomplete={historyKey ? 'list' : undefined}
        aria-activedescendant={listbox.activeDescendantId}
        // Room on the right only while the spinner or the clear button shows.
        className={cn('pl-9 @max-[7rem]:placeholder:text-transparent', internal || debouncing ? 'pr-9' : 'pr-3')}
      />
      {debouncing ? (
        <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
      ) : internal && (
        <button
          type="button"
          onClick={() => setInternal('')}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:text-foreground touch-target"
          aria-label="Clear search"
        >
          <X className="h-4 w-4" />
        </button>
      )}
      {historyKey && open && (
        <SearchHistoryDropdown
          anchorRef={wrapperRef}
          items={items}
          onSelect={select}
          onRemove={remove}
          highlightedIndex={listbox.highlightedIndex}
          listboxId={listbox.listboxId}
          getOptionId={listbox.getOptionId}
          onHighlightIndex={listbox.setHighlightedIndex}
        />
      )}
    </div>
  );
}
