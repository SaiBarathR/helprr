'use client';

import * as React from 'react';
import { AMBER_RING, FONT_MONO, HPR, mix } from './bento-primitives';

export interface BentoCellProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'style'> {
  /** Effective column span on the current grid. */
  colSpan: number;
  rowSpan?: number;
  /** Inner padding override. Defaults to 8 (or 11 when narrow=true or mobile=true). */
  pad?: number;
  /** Tint hue (mixed with surface). */
  hue?: string | null;
  /** Raised surface (slightly lighter background). */
  raised?: boolean;
  /** Edit mode — show amber outline + edit chrome. */
  edit?: boolean;
  /** This cell is the dragging widget. */
  dragging?: boolean;
  /** Origin cell ghost (invisible card, dashed outline). */
  ghost?: boolean;
  /** Mobile rendering — simpler size pill, smaller paddings. */
  mobile?: boolean;
  /** Narrow half-row cell — shrinks padding. */
  narrow?: boolean;
  /** Element style overrides (e.g. inline gridColumn span). */
  style?: React.CSSProperties;
  /** Render the edit chrome (drag handle, remove, size pill, resize handle). */
  chrome?: React.ReactNode;
  children?: React.ReactNode;
}

export const BentoCell = React.forwardRef<HTMLDivElement, BentoCellProps>(function BentoCell({
  colSpan,
  rowSpan = 1,
  pad,
  hue = null,
  raised = false,
  edit = false,
  dragging = false,
  ghost = false,
  mobile = false,
  narrow = false,
  style,
  chrome,
  children,
  ...rootProps
}, ref) {
  const effectivePad = pad ?? (narrow || mobile ? 11 : 8);
  const cardBg = raised
    ? HPR.surfaceHi
    : hue
      ? `linear-gradient(135deg, ${hue}, ${HPR.surface} 65%)`
      : HPR.surface;
  return (
    <div
      {...rootProps}
      ref={ref}
      style={{
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        position: 'relative',
        transition: 'transform 0.3s cubic-bezier(0.2,0.7,0.3,1), opacity 0.22s ease',
        transform: dragging ? 'scale(1.025) rotate(-1.2deg)' : 'none',
        opacity: ghost ? 0.001 : 1,
        ...style,
      }}
    >
      {ghost ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            border: `1.5px dashed ${AMBER_RING}`,
            borderRadius: 10,
            background: 'transparent',
          }}
        >
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: HPR.amber,
              fontFamily: FONT_MONO,
              fontSize: 10,
              letterSpacing: '0.12em',
            }}
          >
            ORIGIN · {colSpan}×{rowSpan}
          </div>
        </div>
      ) : (
        <div
          // Liquid Glass hook: html[data-glass] [data-bento-cell] in globals.css
          // overrides this inline background with the translucent glass fill.
          // @container/cell lets widgets restructure via container-query variants
          // (e.g. @max-[219px]/cell:hidden) based on their own cell width.
          data-bento-cell=""
          className="@container/cell"
          style={{
            position: 'relative',
            background: cardBg,
            border: `1px solid ${edit ? AMBER_RING : HPR.hairline}`,
            borderRadius: 10,
            padding: effectivePad,
            height: '100%',
            // Footprint comes from S/M/L/XL, not from data. Without this the cell
            // would auto-size to (often empty) content and visibly collapse during
            // drags or while polling is paused in edit mode.
            minHeight: `${rowSpan >= 2 ? 170 : 82}px`,
            minWidth: 0,
            overflow: 'hidden',
            boxShadow: dragging
              ? `0 32px 64px ${mix(HPR.ink, 70)}, 0 0 0 1.5px ${HPR.amber}, 0 0 60px ${mix(HPR.amber, 25)}`
              : raised
                ? `0 8px 22px ${mix(HPR.ink, 25)}`
                : 'none',
            transition: 'box-shadow 0.2s, transform 0.25s',
          }}
        >
          {children}
        </div>
      )}
      {/* Outside the card, which clips its overflow, so the remove button can
          sit on the card's corner instead of over the start of its label. */}
      {!ghost && edit && !dragging && chrome}
    </div>
  );
});

BentoCell.displayName = 'BentoCell';

// ─── Edit chrome (drag handle bar + remove button) ──
// Both desktop and mobile grids use react-grid-layout, which listens for
// pointer events on the `.bento-drag-handle` element and provides a SE corner
// resize handle. Touch sizes are sized for fingers on mobile but stay
// unobtrusive on desktop.
/** The remove button's geometry, in px from the card's top-left corner (see BentoEditChrome). */
export const REMOVE_BUTTON = { offset: 11, size: 22, hitArea: 44 } as const;
// The tap area starts at the card's corner (the button's centre) and grows into the card.
const REMOVE_BUTTON_CLASS = "after:absolute after:top-[11px] after:left-[11px] after:size-11 after:content-['']";

export interface BentoEditChromeProps {
  /** The widget's name, so each remove button says which one it takes away. */
  name: string;
  onRemove?: () => void;
}

export function BentoEditChrome({ name, onRemove }: BentoEditChromeProps) {
  return (
    <>
      {/* drag handle */}
      <button
        type="button"
        aria-label={`Drag ${name}`}
        className="bento-drag-handle"
        style={{
          position: 'absolute',
          top: 6,
          left: '50%',
          transform: 'translateX(-50%)',
          width: 40,
          height: 6,
          borderRadius: 3,
          background: AMBER_RING,
          border: 'none',
          padding: 0,
          cursor: 'grab',
          // Above the remove button's tap area, which reaches under it in a narrow cell.
          zIndex: 4,
          touchAction: 'none',
        }}
      />
      {/* remove: centred on the card's top-left corner, as on a phone's home
          screen, clear of the label the cell's padding starts at. Its 44px tap
          area grows only into its own card (REMOVE_BUTTON): centred, it reached
          past the 8px grid gap over the resize grip of the tile up and to the
          left. Outside the card only the round button itself takes taps. */}
      <button
        type="button"
        aria-label={`Remove ${name}`}
        className={REMOVE_BUTTON_CLASS}
        onClick={(e) => {
          e.stopPropagation();
          onRemove?.();
        }}
        style={{
          position: 'absolute',
          top: -REMOVE_BUTTON.offset,
          left: -REMOVE_BUTTON.offset,
          width: REMOVE_BUTTON.size,
          height: REMOVE_BUTTON.size,
          borderRadius: '50%',
          background: HPR.rose,
          color: 'var(--hpr-fg)',
          border: 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 16,
          lineHeight: 1,
          fontWeight: 600,
          cursor: 'pointer',
          zIndex: 3,
          padding: 0,
        }}
      >
        −
      </button>
    </>
  );
}
