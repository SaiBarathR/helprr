'use client';

import { useMemo } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  TouchSensor,
  MouseSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, Home, Lock, RotateCcw } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { QuickContextMenu } from '@/components/ui/quick-context-menu';
import { useUIStore } from '@/lib/store';
import {
  type NavItemId,
  NAV_ITEM_MAP,
  navItemAllowed,
  reconcileNavOrder,
} from '@/lib/nav-config';
import { hasCapability, useMe } from '@/components/permission-provider';

/**
 * Renders a draggable navigation item row with icon, label, a control to mark the item as the default page, and either a pin indicator or an enable/disable switch for use in the navigation order settings.
 *
 * @param onToggle - Invoked to toggle the item's enabled/disabled state.
 * @param onSetDefault - Invoked to set this item as the default page.
 * @returns The JSX element for the sortable navigation item.
 */
function SortableNavItem({
  id,
  isDisabled,
  isPinned,
  isDefault,
  onToggle,
  onSetDefault,
  onMoveUp,
  onMoveDown,
  canMoveUp,
  canMoveDown,
}: {
  id: NavItemId;
  isDisabled: boolean;
  isPinned: boolean;
  isDefault: boolean;
  onToggle: () => void;
  onSetDefault: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const item = NAV_ITEM_MAP[id];
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const Icon = item.icon;

  return (
    <QuickContextMenu
      label={`${item.label} navigation actions`}
      actions={!isPinned ? [
        {
          id: 'default',
          label: 'Set as default page',
          icon: <Home />,
          disabled: isDisabled || isDefault,
          onSelect: onSetDefault,
        },
        {
          id: 'toggle',
          label: isDisabled ? 'Enable navigation item' : 'Disable navigation item',
          icon: isDisabled ? <Eye /> : <EyeOff />,
          onSelect: onToggle,
        },
        {
          id: 'move-up',
          label: 'Move up',
          icon: <ArrowUp />,
          disabled: !canMoveUp,
          onSelect: onMoveUp,
        },
        {
          id: 'move-down',
          label: 'Move down',
          icon: <ArrowDown />,
          disabled: !canMoveDown,
          onSelect: onMoveDown,
        },
      ] : []}
    >
      <div
        ref={setNodeRef}
        style={style}
        className={`flex items-center gap-3 px-3 py-2.5 min-h-[44px] border-b border-foreground/[0.06] last:border-b-0 ${
          isDragging ? 'z-50 bg-card shadow-lg rounded-lg opacity-90' : ''
        } ${isDisabled ? 'opacity-40' : ''}`}
      >
        <button
          className="relative touch-none p-1 -m-1 text-muted-foreground cursor-grab active:cursor-grabbing touch-target"
          aria-label={`Reorder ${item.label}`}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="text-sm font-medium flex-1">{item.label}</span>
        {!isDisabled && !isPinned && (
          <button
            onClick={onSetDefault}
            className="relative p-1 -m-0.5 rounded-md transition-colors touch-target"
            title={isDefault ? 'Default page' : 'Set as default page'}
            aria-label={isDefault ? `${item.label} is the default page` : `Set ${item.label} as default page`}
          >
            <Home
              className={`h-3.5 w-3.5 ${
                isDefault ? 'text-primary' : 'text-muted-foreground/30 hover:text-muted-foreground/60'
              }`}
              strokeWidth={isDefault ? 2.5 : 2}
            />
          </button>
        )}
        {isPinned ? (
          <Lock className="h-3.5 w-3.5 text-muted-foreground/50" />
        ) : (
          <Switch
            checked={!isDisabled}
            onCheckedChange={onToggle}
            aria-label={`Show ${item.label}`}
          />
        )}
      </div>
    </QuickContextMenu>
  );
}

/**
 * Renders a draggable, reorderable navigation settings UI for configuring nav items.
 *
 * Displays the reconciled navigation order as a sortable list where each item can be enabled/disabled, pinned, or marked as the default page. Drag-and-drop updates the persisted nav order; a dashed "More menu" divider is inserted after the fourth enabled item when applicable. Includes a "Reset to Default" control to restore the original configuration.
 *
 * @returns The React element for the navigation order settings panel.
 */
export function NavOrderSettings() {
  const navPosition = useUIStore((s) => s.navPosition);
  const setNavPosition = useUIStore((s) => s.setNavPosition);
  const navOrder = useUIStore((s) => s.navOrder);
  const disabledNavItems = useUIStore((s) => s.disabledNavItems);
  const defaultPage = useUIStore((s) => s.defaultPage);
  const setNavOrder = useUIStore((s) => s.setNavOrder);
  const toggleNavItem = useUIStore((s) => s.toggleNavItem);
  const setDefaultPage = useUIStore((s) => s.setDefaultPage);
  const resetNavConfig = useUIStore((s) => s.resetNavConfig);

  const me = useMe();
  const reconciledOrder = useMemo(() => reconcileNavOrder(navOrder), [navOrder]);
  // Only the sections this person can open; the others keep their place in the saved order.
  const visibleOrder = useMemo(
    () => reconciledOrder.filter((id) => navItemAllowed(NAV_ITEM_MAP[id], (cap) => hasCapability(me, cap), me)),
    [reconciledOrder, me],
  );
  const disabledSet = useMemo(() => new Set(disabledNavItems), [disabledNavItems]);

  // Compute where the divider goes: after the 4th enabled item
  const dividerAfterIndex = useMemo(() => {
    let enabledCount = 0;
    for (let i = 0; i < visibleOrder.length; i++) {
      if (!disabledSet.has(visibleOrder[i])) {
        enabledCount++;
        if (enabledCount === 4) return i;
      }
    }
    return -1; // fewer than 5 enabled items, no divider needed
  }, [visibleOrder, disabledSet]);

  const enabledCount = visibleOrder.filter((id) => !disabledSet.has(id)).length;

  const sensors = useSensors(
    useSensor(TouchSensor, {
      activationConstraint: { delay: 150, tolerance: 5 },
    }),
    useSensor(MouseSensor, {
      activationConstraint: { distance: 5 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    move(active.id as NavItemId, over.id as NavItemId);
  }

  function move(id: NavItemId, to: NavItemId | undefined) {
    const oldIndex = reconciledOrder.indexOf(id);
    const newIndex = to ? reconciledOrder.indexOf(to) : -1;
    if (oldIndex === -1 || newIndex === -1) return;

    setNavOrder(arrayMove(reconciledOrder, oldIndex, newIndex));
  }

  return (
    <div id="navigation" className="grouped-section mb-6 scroll-mt-[calc(var(--header-height,0px)+0.75rem)]">
      <div className="grouped-section-title">Navigation</div>
      <div className="grouped-section-content">
        <div className="grouped-row">
          <span className="text-sm">Position</span>
          <div className="flex items-center rounded-lg bg-muted/60 p-0.5">
            {(['top', 'bottom'] as const).map((pos) => (
              <button
                aria-pressed={navPosition === pos}
                key={pos}
                onClick={() => setNavPosition(pos)}
                className={`relative px-3 py-1 text-xs font-medium rounded-md transition-all capitalize touch-target-y ${
                  navPosition === pos
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground'
                }`}
              >
                {pos}
              </button>
            ))}
          </div>
        </div>
        <DndContext
          id="nav-order-settings-dnd"
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={visibleOrder}
            strategy={verticalListSortingStrategy}
          >
            {visibleOrder.map((id, index) => {
              const isPinned = !!NAV_ITEM_MAP[id]?.pinned;
              const isDisabled = disabledSet.has(id);
              const showDivider = dividerAfterIndex === index && enabledCount > 4;

              return (
                <div key={id}>
                  <SortableNavItem
                    id={id}
                    isDisabled={isDisabled}
                    isPinned={isPinned}
                    isDefault={defaultPage === id}
                    onToggle={() => toggleNavItem(id)}
                    onSetDefault={() => setDefaultPage(id)}
                    canMoveUp={index > 0}
                    canMoveDown={index < visibleOrder.length - 1}
                    onMoveUp={() => move(id, visibleOrder[index - 1])}
                    onMoveDown={() => move(id, visibleOrder[index + 1])}
                  />
                  {showDivider && (
                    <div className="flex items-center gap-2 px-3 py-1.5 bg-background/50">
                      <div className="flex-1 border-t border-dashed border-muted-foreground/20" />
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
                        More menu
                      </span>
                      <div className="flex-1 border-t border-dashed border-muted-foreground/20" />
                    </div>
                  )}
                </div>
              );
            })}
          </SortableContext>
        </DndContext>
      </div>
      <div className="mt-2 flex justify-end">
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-muted-foreground h-8"
          onClick={resetNavConfig}
        >
          <RotateCcw className="h-3 w-3 mr-1.5" />
          Reset to Default
        </Button>
      </div>
    </div>
  );
}
