'use client';

import { useCallback, useRef } from 'react';
import { isTextField, opensKeyboard } from '@/lib/keyboard-fit';

// Gives focus back when a sheet or dialog closes. Radix hands it to the
// dialog's own trigger, but most of ours are opened from code (a menu row, a
// long press, a sheet's action) and have none, so focus fell to the top of the
// page: a keyboard started over there and VoiceOver lost its place.
//
// What opened a dialog is not always the focused element: iOS doesn't focus a
// tapped button, and a menu's row is gone by the time the dialog closes. So the
// last few controls that were focused or pressed are kept, and the latest that
// is still on screen gets the focus.

const CONTROL = 'a[href],button,input,select,textarea,summary,[role="button"],[tabindex]';
// Enough to still hold where someone was after they tab through all of the
// now-playing bar's and mini player's buttons.
const KEPT = 16;

/** Latest first. */
let recent: HTMLElement[] = [];
let lastInput: 'key' | 'mouse' | 'touch' = 'key';
/** What had the focus when the window lost it. */
let heldWhileAway: Element | null = null;

function remember(event: Event) {
  const control = event.target instanceof Element ? event.target.closest<HTMLElement>(CONTROL) : null;
  if (control) recent = [control, ...recent.filter((element) => element !== control)].slice(0, KEPT);
}

if (typeof document !== 'undefined') {
  document.addEventListener('focusin', remember, true);
  // A text field matches :focus-visible after a tap or click too, so mark that
  // focus as the tabs do: `focus-key:` is then for the keyboard alone.
  document.addEventListener('focusin', ({ target }) => {
    // Back from another tab or app, the field only gets its own focus again.
    const returned = target === heldWhileAway;
    heldWhileAway = null;
    if (isTextField(target) && !returned) target.toggleAttribute('data-pointer-focus', lastInput !== 'key');
  }, true);
  window.addEventListener('blur', () => { heldWhileAway = document.activeElement; });
  document.addEventListener('click', remember, true);
  document.addEventListener('keydown', () => { lastInput = 'key'; }, true);
  // Android's TalkBack presses as a mouse without pressure; it needs focus back.
  document.addEventListener('pointerdown', (event) => {
    lastInput = event.pointerType === 'mouse' && event.pressure > 0 ? 'mouse' : 'touch';
  }, true);
}

/** Whether the last press was a finger's: focus set by a script then shows no ring and no tooltip. */
export const lastInputWasTouch = () => lastInput === 'touch';

function usable(element: HTMLElement): boolean {
  return element.isConnected
    && !element.matches(':disabled')
    // Focus selects a tab: one the page has since left would switch it back.
    && !element.matches('[role="tab"][aria-selected="false"]')
    && element.closest('[data-state="closed"]:is([role="dialog"],[role="alertdialog"],[role="menu"])') === null
    && (element.checkVisibility?.() ?? true)
    // Focus on a text field would bring the phone's keyboard up over the page.
    && !(lastInput === 'touch' && opensKeyboard(element));
}

// A script's focus after a key press shows its ring; after a touch it doesn't.
const quietly = (): FocusOptions & { focusVisible?: boolean } => ({ preventScroll: true, focusVisible: lastInput === 'key' });

/** Focuses the page's content. The tabindex lasts only until focus leaves (see SkipLink). */
export function focusMain(options?: FocusOptions) {
  const main = document.getElementById('main');
  if (!main) return;
  main.setAttribute('tabindex', '-1');
  main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true });
  main.focus(options);
}

/**
 * For a button whose press takes away the button itself and what it sits in
 * (Stop in the mini player): once that is gone, focus goes to the latest
 * control still on the page, else to the page's content.
 */
export function returnFocusFromRemoved() {
  // After a mouse nothing moves, as when a dialog closes.
  if (lastInput === 'mouse') return;
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    // Not a container that a script focused: the video player's stays on the page, unseen.
    const control = recent.find((element) => element.tabIndex >= 0 && usable(element));
    if (control) control.focus(quietly());
    else focusMain(quietly());
  });
}

/** For a dialog's content: `track` goes on its node, `onCloseAutoFocus` on Radix's content. */
export function useFocusReturn(onCloseAutoFocus?: (event: Event) => void) {
  const openedBy = useRef<{ node: HTMLElement; controls: HTMLElement[] } | null>(null);
  const track = useCallback((node: HTMLElement | null) => {
    // A ref callback can run again for the same node; what opened it stays.
    if (!node || openedBy.current?.node === node) return;
    openedBy.current = { node, controls: recent.filter((element) => !node.contains(element)) };
  }, []);
  const handBack = useCallback((event: Event) => {
    onCloseAutoFocus?.(event);
    // After a mouse, Radix's own rule: Chrome draws a focus ring on a script's focus.
    if (event.defaultPrevented || lastInput === 'mouse') return;
    event.preventDefault();
    // Focus already moved on, for one into a dialog opened as this one closed.
    if (document.activeElement && document.activeElement !== document.body) return;
    openedBy.current?.controls.find(usable)?.focus(quietly());
  }, [onCloseAutoFocus]);
  return { track, handBack };
}
