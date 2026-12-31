/**
 * Marks on <html> for what is on the page (the Watch section, the now-playing
 * bar, a footer bar, ...), so globals.css can restyle the whole app around it.
 *
 * Not `html:has(...)`: a root rule with :has() made the browser restyle the
 * whole page whenever anything was added to it.
 *
 * `<root-mark name="watch" />` sets `data-mark-watch` on <html> for as long as
 * at least one such element is in the document. It is a custom element, not a
 * React effect, because the browser calls it at the moment it is inserted or
 * removed, whoever does that: the HTML parser (so the server's markup has its
 * marks before the first paint), React, or React dropping server markup it
 * never hydrated, which runs no effect.
 */
export type RootMarkName = 'watch' | 'player-bar' | 'footer-bar' | 'mini-player' | 'browse-notice' | 'action-bar';

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- how React's JSX types are extended
  namespace JSX {
    interface IntrinsicElements {
      'root-mark': { name: RootMarkName };
    }
  }
}

/** Written to run on its own: THEME_BOOTSTRAP_SCRIPT carries its source, so it may use nothing from this module. */
function defineRootMark() {
  if (customElements.get('root-mark')) return;
  const counts: Record<string, number> = {};
  const count = (mark: Element, change: 1 | -1) => {
    const attribute = `data-mark-${mark.getAttribute('name')}`;
    counts[attribute] = (counts[attribute] ?? 0) + change;
    document.documentElement.toggleAttribute(attribute, counts[attribute] > 0);
  };
  customElements.define('root-mark', class extends HTMLElement {
    connectedCallback() { count(this, 1); }
    disconnectedCallback() { count(this, -1); }
  });
}

/** In THEME_BOOTSTRAP_SCRIPT, so the element is there before any markup that uses it is parsed. */
export const ROOT_MARKS_SCRIPT = `(${defineRootMark})();`;

/**
 * For when React mounts the root layout afresh ("Try again" on the global error
 * page, a failed hydration or server render of the shell). It clears <html>'s
 * attributes after inserting its elements, and where the server sent no shell
 * the script never ran.
 */
export function restoreRootMarks(): void {
  defineRootMark();
  document.querySelectorAll('root-mark').forEach((mark) => {
    document.documentElement.setAttribute(`data-mark-${mark.getAttribute('name')}`, '');
  });
}
