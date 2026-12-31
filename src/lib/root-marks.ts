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

/** Defines the element. Part of THEME_BOOTSTRAP_SCRIPT, so it is there before any markup that uses it is parsed. */
export const ROOT_MARKS_SCRIPT = `(function(){if(customElements.get('root-mark'))return;var n={};function c(m,d){var k='data-mark-'+m.getAttribute('name');n[k]=(n[k]||0)+d;document.documentElement.toggleAttribute(k,n[k]>0);}customElements.define('root-mark',class extends HTMLElement{connectedCallback(){c(this,1);}disconnectedCallback(){c(this,-1);}});})();`;

/**
 * Puts the marks of the elements in the document back on <html>. React clears
 * <html>'s attributes when it mounts the root layout afresh ("Try again" on the
 * global error page, or a failed hydration of the shell), after inserting its
 * elements.
 */
export function restoreRootMarks(): void {
  document.querySelectorAll('root-mark').forEach((mark) => {
    document.documentElement.setAttribute(`data-mark-${mark.getAttribute('name')}`, '');
  });
}
