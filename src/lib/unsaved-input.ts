// Whether leaving this page now would lose something the person entered.

/** Text worth keeping: not a search box, a list filter's combobox or a password. */
const KEPT_TYPES = /^(text|url|email|number|tel|date|time|datetime-local|file)$/;

const typedInto = new Set<HTMLInputElement | HTMLTextAreaElement>();
let dirtyPages = 0;
let tracking = false;

/** Remembers the text fields typed into, for the forms that keep no `dirty` of their own (most drawers). */
export function trackTypedInput(): void {
  if (tracking) return;
  tracking = true;
  document.addEventListener('input', ({ target }) => {
    const kept = target instanceof HTMLTextAreaElement
      || (target instanceof HTMLInputElement && KEPT_TYPES.test(target.type) && target.getAttribute('role') !== 'combobox');
    if (kept) typedInto.add(target);
  }, true);
}

/** For a page that knows it is dirty (useUnsavedChangesGuard). Returns the release. */
export function markPageDirty(): () => void {
  dirtyPages += 1;
  return () => {
    dirtyPages -= 1;
  };
}

/** True while a page is dirty, or a field someone typed into is still on screen with text in it. */
export function hasUnsavedInput(): boolean {
  for (const field of typedInto) if (!field.isConnected) typedInto.delete(field);
  return dirtyPages > 0 || [...typedInto].some((field) => field.value !== '');
}
