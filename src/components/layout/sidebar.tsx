'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from '@/components/ui/app-link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { PanelLeftClose, PanelLeft, Loader2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { useUIStore } from '@/lib/store';
import { getActiveNavHref, getEnabledNavItems, getSidebarLayout, navItemAllowed, type NavItemDef } from '@/lib/nav-config';
import { usePendingHref } from '@/components/layout/navigation-provider';
import { useMe, hasCapability } from '@/components/permission-provider';
import { useSearchPalette } from '@/components/search/search-store';
import { useBadgeCounts } from '@/components/layout/badge-provider';
import { NavBadge, navBadgeName } from '@/components/layout/nav-badge';

/**
 * Render the application's responsive, collapsible navigation sidebar.
 *
 * Reads collapse state and navigation configuration from the UI store to display
 * navigation links with icons, active-state highlighting, and a toggle control.
 *
 * @returns The sidebar React element containing navigation links, icons, a collapse/expand control, and tooltips for labels when collapsed.
 */
export function Sidebar() {
  const pathname = usePathname();
  const pendingHref = usePendingHref();
  const persistedCollapsed = useUIStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);

  // Tablet band (768–1023px): an expanded 224px sidebar squeezes the desktop
  // dashboard grid into unreadable columns, so default to collapsed there
  // without touching the persisted desktop preference. A manual toggle inside
  // the band wins for the rest of the visit; leaving the band resets it.
  const [inTabletBand, setInTabletBand] = useState(false);
  const [bandOverride, setBandOverride] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px) and (max-width: 1023px)');
    const apply = () => {
      setInTabletBand(mq.matches);
      if (!mq.matches) setBandOverride(null);
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  const sidebarCollapsed = inTabletBand ? (bandOverride ?? true) : persistedCollapsed;
  const handleToggle = () => {
    if (inTabletBand) setBandOverride(sidebarCollapsed ? false : true);
    else toggleSidebar();
  };
  const navOrder = useUIStore((s) => s.navOrder);
  const disabledNavItems = useUIStore((s) => s.disabledNavItems);
  const me = useMe();
  const counts = useBadgeCounts();
  const openSearch = useSearchPalette((s) => s.setOpen);

  const navItems = useMemo(
    () =>
      getEnabledNavItems(navOrder, disabledNavItems).filter(
        (item) => navItemAllowed(item, (cap) => hasCapability(me, cap), me)
      ),
    [navOrder, disabledNavItems, me]
  );

  const { sections, footer } = useMemo(() => getSidebarLayout(navItems), [navItems]);
  const activeHref = getActiveNavHref(navItems, pendingHref?.split('?')[0] || pathname);

  // The scrollbar is hidden, so fade the bottom edge while items sit below it.
  // The observer's first callback takes the initial measurement; re-run when
  // the item count changes, since that changes scrollHeight but not the nav box.
  const navRef = useRef<HTMLElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const update = () => setMoreBelow(nav.scrollHeight - nav.scrollTop - nav.clientHeight > 1);
    const observer = new ResizeObserver(update);
    observer.observe(nav);
    nav.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      nav.removeEventListener('scroll', update);
    };
  }, [navItems.length]);

  // On a short screen the page's own entry can start out of view.
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeHref, navItems.length, sidebarCollapsed]);

  const searchButton = (
    <button
      onClick={() => openSearch(true)}
      // Collapsed, the icon is all there is; the tooltip gives no name.
      aria-label={sidebarCollapsed ? 'Search' : undefined}
      className={cn(
        // 44px rows in a touch screen's icon rail, as for the links.
        'w-full relative flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground',
        sidebarCollapsed && 'justify-center px-2 pointer-coarse:min-h-11'
      )}
    >
      <Search className="h-4 w-4 shrink-0" />
      {!sidebarCollapsed && (
        <>
          <span>Search</span>
          <kbd className="ml-auto rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            ⌘K
          </kbd>
        </>
      )}
    </button>
  );

  const renderItem = ({ href, icon: Icon, label, badgeArea }: NavItemDef) => {
    const slice = badgeArea ? counts[badgeArea] : undefined;
    const isActive = href === activeHref;
    const isPending = pendingHref === href;
    const link = (
      <Link
        key={href}
        href={href}
        prefetch={null}
        aria-current={isActive ? 'page' : undefined}
        aria-label={navBadgeName(label, slice, badgeArea) ?? (sidebarCollapsed ? label : undefined)}
        className={cn(
          // Scrolled into view, it stays clear of the faded edge.
          'scroll-my-8',
          // 44px rows in a touch screen's icon rail; expanded (a landscape
          // tablet) the rows stay 36px, so the whole list fits on screen.
          'relative flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
          // In Liquid Glass (dark and light) only the icon takes the blue
          // tint and the label keeps the text colour, as on the phone tabs.
          // Other themes tint the label through --hpr-tab-label (the text
          // colour for the cyan accent).
          isActive
            ? 'bg-primary/10 text-[color:var(--hpr-tab-label,var(--primary))] [html[data-glass]_&]:text-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
          isPending && 'opacity-70',
          sidebarCollapsed && 'justify-center px-2 pointer-coarse:min-h-11'
        )}
      >
        {isPending ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Icon className={cn('nav-icon h-4 w-4 shrink-0', isActive && 'text-primary')} />}
        {!sidebarCollapsed && label}
        {!sidebarCollapsed && <NavBadge slice={slice} className="ml-auto" />}
        {/* Pinned to the icon's top-right corner, so it stays put however tall the row is. */}
        {sidebarCollapsed && <NavBadge slice={slice} dot className="absolute left-1/2 top-1/2 ml-2.5 -mt-3" />}
      </Link>
    );

    if (sidebarCollapsed) {
      return (
        <Tooltip key={href}>
          <TooltipTrigger asChild>{link}</TooltipTrigger>
          <TooltipContent side="right">{label}</TooltipContent>
        </Tooltip>
      );
    }

    return link;
  };

  return (
    <aside
      // Stable hook for the cinematic Watch skin, which hides the sidebar.
      data-app-sidebar
      // On a landscape iPhone the sidebar is the left edge, so it takes the left
      // safe area (the notch) as extra width, and keeps off the home indicator.
      className={cn(
        'hidden md:flex flex-col border-r border-border bg-card app-chrome-bar h-screen sticky top-0 transition-all duration-200 pl-[env(safe-area-inset-left,0px)] pb-[env(safe-area-inset-bottom,0px)]',
        sidebarCollapsed ? 'w-[calc(4rem+env(safe-area-inset-left,0px))]' : 'w-[calc(14rem+env(safe-area-inset-left,0px))]'
      )}
    >
      <nav
        ref={navRef}
        aria-label="Main"
        className={cn('flex-1 min-h-0 overflow-y-auto no-scrollbar pt-3 pb-2 space-y-1 px-2', moreBelow && 'scroll-fade-y')}
      >
        {sidebarCollapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>{searchButton}</TooltipTrigger>
            <TooltipContent side="right">Search (⌘K)</TooltipContent>
          </Tooltip>
        ) : (
          searchButton
        )}

        {/* The saved order, with a plain divider after the phone's four tabs. */}
        {sections.map((items, index) => (
          <div key={items[0].href} className="space-y-1">
            {index > 0 && <div aria-hidden className="mx-2 my-1 border-t border-border" />}
            {items.map(renderItem)}
          </div>
        ))}
      </nav>

      {/* Notifications and Settings stay in view however long the list gets. */}
      <div className="border-t border-border p-2 space-y-1">
        {footer.length > 0 && (
          <nav aria-label="Pinned" className="space-y-1">
            {footer.map(renderItem)}
          </nav>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={handleToggle}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : undefined}
          // 44px in a touch screen's icon rail, like the rows above it.
          className={cn('w-full', sidebarCollapsed ? 'justify-center pointer-coarse:h-11' : 'justify-start')}
        >
          {sidebarCollapsed ? <PanelLeft className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          {!sidebarCollapsed && <span className="ml-2">Collapse</span>}
        </Button>
      </div>
    </aside>
  );
}
