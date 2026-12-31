'use client';

import { useLayoutEffect, useRef } from 'react';

/**
 * A pick-one list whose rows are buttons with `role="radio"` and `aria-checked`.
 *
 * Keyboard as the ARIA radio group pattern has it: Tab enters the group once,
 * on the picked row (the first when none is), and the next Tab leaves it; the
 * arrow keys, Home and End move between rows and pick the one they land on,
 * taking the tab stop with them so Tab leaves from where focus is.
 *
 * `arrowsPick={false}` where picking does something at once (restarts a
 * stream): the keys then only move focus, and Space or Enter picks.
 */
export function RadioGroup({ label, arrowsPick = true, className, children }: {
  label: string;
  arrowsPick?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const radios = () => Array.from(groupRef.current?.querySelectorAll<HTMLElement>('[role="radio"]:not(:disabled)') ?? []);
  const setStop = (stop: HTMLElement | undefined) => {
    for (const row of radios()) row.tabIndex = row === stop ? 0 : -1;
  };
  const stopOnPicked = () => {
    const rows = radios();
    setStop(rows.find((row) => row.getAttribute('aria-checked') === 'true') ?? rows[0]);
  };
  // Every render, since a pick moves the tab stop; not while focus is in the
  // group, where the stop follows focus.
  useLayoutEffect(() => {
    if (!groupRef.current?.contains(document.activeElement)) stopOnPicked();
  });
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Alt+Left and Cmd+Left are the browser's Back.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const rows = radios();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const next = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? (at + 1) % rows.length
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? (at - 1 + rows.length) % rows.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? rows.length - 1
            : null;
    if (next === null) return;
    // Handled here, so the page's own arrow keys (the player's seek and volume) stay out of it.
    event.preventDefault();
    setStop(rows[next]);
    rows[next].focus();
    if (arrowsPick) rows[next].click();
  };
  // Focus that lands on a row any other way (a click) takes the stop too.
  const onFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).getAttribute('role') === 'radio') setStop(event.target as HTMLElement);
  };
  // Leaving the group puts the stop back on the picked row, for the next Tab in.
  const onBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    if (!groupRef.current?.contains(event.relatedTarget as Node | null)) stopOnPicked();
  };
  return <div ref={groupRef} role="radiogroup" aria-label={label} onKeyDown={onKeyDown} onFocus={onFocus} onBlur={onBlur} className={className}>{children}</div>;
}
