'use client';

import { useEffect, type RefObject } from 'react';

/**
 * Closes a small popup on a press outside it and on Escape, and gives its
 * button the focus back: choosing a row removes the row that had it.
 * `ref` holds both, the button first.
 */
export function usePopupDismiss(ref: RefObject<HTMLElement | null>, open: boolean, onOpenChange: (open: boolean) => void) {
  useEffect(() => {
    const popup = ref.current;
    if (!open || !popup) return;
    const onMouseDown = (event: MouseEvent) => {
      if (!popup.contains(event.target as Node)) onOpenChange(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      if (document.activeElement === document.body) popup.querySelector('button')?.focus({ preventScroll: true });
    };
  }, [ref, open, onOpenChange]);
}
