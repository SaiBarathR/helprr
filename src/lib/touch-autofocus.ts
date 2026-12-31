/**
 * For a dialog's onOpenAutoFocus: the focus goes to the dialog, not to its
 * first control. Left on the page behind it, Tab and a screen reader would go
 * on there.
 */
export function focusDialogItself(event: Event): void {
  event.preventDefault();
  (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
}

/**
 * For a dialog's onOpenAutoFocus: on a touch screen, focusing its first field
 * opens the keyboard over the dialog before anything was tapped (and a
 * selected value is one stray key from being replaced). A mouse or keyboard
 * keeps the usual focus.
 */
export function skipAutoFocusOnTouch(event: Event): void {
  if (window.matchMedia?.('(pointer: coarse)').matches) focusDialogItself(event);
}
