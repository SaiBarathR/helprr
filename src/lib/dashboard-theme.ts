/**
 * Dashboard "Bento" theme presets + live applier.
 *
 * Values mirror the design source at
 *   /tmp/design-fetch/helprrdashbaord/project/tweaks-panel.jsx
 * so the dashboard is reskinnable without leaking changes to the rest of the
 * app (which keeps the existing OKLch tokens in globals.css).
 */

import type * as React from 'react';
import { PAGE_SCRIPT_RECOVERY } from './chunk-load-recovery';
import { ROOT_MARKS_SCRIPT } from './root-marks';
import { blendOver, contrastRatio, darkenToContrast, generatePaletteFromBase, relativeLuminance, scaleColor, type PaletteTokens } from './color-utils';

export type DashboardAccent = string;
export type DashboardPalette = string;
export type DashboardGradient = 'glow' | 'frame' | 'none';
export type DashboardFont = 'system' | 'helvetica' | 'charter' | 'jetbrains';

export interface DashboardThemePrefs {
  accent: DashboardAccent;
  palette: DashboardPalette;
  gradient: DashboardGradient;
  font: DashboardFont;
  fg?: string;
  fgMute?: string;
  fgSubtle?: string;
}

export const DEFAULT_DASHBOARD_THEME: DashboardThemePrefs = {
  accent: 'amber',
  palette: 'warm',
  gradient: 'glow',
  font: 'system',
};

export const ACCENT_COLORS: Record<DashboardAccent, { color: string; label: string }> = {
  amber: { color: '#f5b948', label: 'Amber' },
  crimson: { color: '#e36a7a', label: 'Crimson' },
  cyan: { color: '#00a4dc', label: 'Cyan' },
  violet: { color: '#8a6bf7', label: 'Violet' },
  forest: { color: '#5ac893', label: 'Forest' },
};

export const PALETTES: Record<DashboardPalette, { label: string; tokens: PaletteTokens; swatch: [string, string, string] }> = {
  warm: {
    label: 'Warm Ink',
    swatch: ['#15110c', '#1c1813', '#f5b948'],
    tokens: {
      ink: '#100c08',
      inkSoft: '#15110c',
      surface: '#1c1813',
      surfaceHi: '#231e17',
      hairline: 'rgba(255,214,160,0.09)',
      hairline2: 'rgba(255,214,160,0.16)',
      fg: '#f4ead7',
      fgMute: '#b9a98c',
      fgSubtle: '#93846a',
    },
  },
  slate: {
    label: 'Cool Slate',
    swatch: ['#0e1218', '#161b22', '#7fb6ff'],
    tokens: {
      ink: '#0a0d12',
      inkSoft: '#0e1218',
      surface: '#161b22',
      surfaceHi: '#1c222b',
      hairline: 'rgba(180,210,255,0.08)',
      hairline2: 'rgba(180,210,255,0.15)',
      fg: '#e6edf3',
      fgMute: '#9aa7b6',
      fgSubtle: '#7e8a99',
    },
  },
  pure: {
    label: 'Pure Black',
    swatch: ['#000000', '#0a0a0a', '#ffffff'],
    tokens: {
      ink: '#000000',
      inkSoft: '#070707',
      surface: '#101010',
      surfaceHi: '#171717',
      hairline: 'rgba(255,255,255,0.07)',
      hairline2: 'rgba(255,255,255,0.13)',
      fg: '#f5f5f5',
      fgMute: '#a0a0a0',
      fgSubtle: '#808080',
    },
  },
  cream: {
    label: 'Cream',
    swatch: ['#f6f2ea', '#ece5d6', '#7a5b2a'],
    tokens: {
      ink: '#f6f2ea',
      inkSoft: '#ece5d6',
      surface: '#fdfaf3',
      surfaceHi: '#ffffff',
      hairline: 'rgba(60,40,15,0.10)',
      hairline2: 'rgba(60,40,15,0.20)',
      fg: '#2a2218',
      fgMute: '#6e604a',
      fgSubtle: '#73654f',
    },
  },
};

export const GRADIENTS: Record<DashboardGradient, { label: string; value: string }> = {
  glow: {
    label: 'Glow',
    value:
      'radial-gradient(ellipse 80% 50% at 50% -10%, color-mix(in oklab, var(--hpr-amber) 8%, transparent), transparent 60%)',
  },
  frame: {
    label: 'Frame',
    value:
      'linear-gradient(180deg, color-mix(in oklab, var(--hpr-amber) 8%, transparent), transparent 18%, transparent 82%, color-mix(in oklab, var(--hpr-amber) 4%, transparent))',
  },
  none: {
    label: 'None',
    value: 'none',
  },
};

export const FONTS: Record<
  DashboardFont,
  { label: string; sub: string; body: string; display: string; mono: string }
> = {
  system: {
    label: 'System',
    sub: '-apple-system',
    body:
      '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", "Segoe UI", system-ui, sans-serif',
    display:
      '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", "Segoe UI", system-ui, sans-serif',
    mono: '"SF Mono", ui-monospace, "JetBrains Mono", Menlo, monospace',
  },
  helvetica: {
    label: 'Helvetica',
    sub: 'Neue / Now',
    body: '"Helvetica Neue", Helvetica, Arial, sans-serif',
    display: '"Helvetica Neue", Helvetica, Arial, sans-serif',
    mono: 'ui-monospace, "SF Mono", Menlo, monospace',
  },
  charter: {
    label: 'Charter',
    sub: 'Serif accent',
    body:
      '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif',
    display: 'Charter, "Iowan Old Style", "Apple Garamond", Georgia, ui-serif, serif',
    mono: 'ui-monospace, "SF Mono", Menlo, monospace',
  },
  jetbrains: {
    label: 'Mono',
    sub: 'JetBrains',
    body: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace',
    display: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace',
    mono: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace',
  },
};

export type GlassMode = 'light' | 'dark' | 'system';
export type GlassScheme = 'light' | 'dark';

export const DEFAULT_GLASS_MODE: GlassMode = 'system';
export const DEFAULT_GLASS_INTENSITY = 60;
/** Liquid Glass (following the system light/dark scheme) is the app default
 *  for new users; existing users keep whatever theme they already had. */
export const DEFAULT_LIQUID_GLASS = true;

/**
 * Apple system palettes for Liquid Glass mode (iOS systemBackground /
 * label / separator conventions). The accent slot stays `--hpr-amber`
 * because --primary/--ring alias it in globals.css.
 *
 * Secondary (fgMute) and tertiary (fgSubtle) label alphas are raised above
 * Apple's 0.6 / 0.3 so both reach WCAG AA (4.5:1) as text on every glass
 * background, including small data labels; glass-contrast.test.ts checks it.
 */
export const GLASS_PALETTES: Record<GlassScheme, PaletteTokens> = {
  light: {
    ink: '#F2F2F7',
    inkSoft: '#F2F2F7',
    surface: '#FFFFFF',
    surfaceHi: '#E5E5EA',
    hairline: 'rgba(60,60,67,0.12)',
    hairline2: 'rgba(60,60,67,0.29)',
    fg: '#000000',
    fgMute: 'rgba(60,60,67,0.85)',
    fgSubtle: 'rgba(60,60,67,0.75)',
  },
  dark: {
    ink: '#000000',
    inkSoft: '#000000',
    surface: '#1C1C1E',
    surfaceHi: '#2C2C2E',
    hairline: 'rgba(84,84,88,0.35)',
    hairline2: 'rgba(84,84,88,0.60)',
    fg: '#FFFFFF',
    fgMute: 'rgba(235,235,245,0.60)',
    fgSubtle: 'rgba(235,235,245,0.55)',
  },
};

/** Light values are the iOS system colors darkened (same OKLCH hue) until they
 *  reach 4.5:1 as text on the light surfaces; Apple's own light tints are
 *  2-4:1 on #F2F2F7. Dark values are Apple's unchanged. */
export const GLASS_TINT: Record<GlassScheme, string> = {
  light: '#0261CD',
  dark: '#0A84FF',
};

/** iOS system colors for the chart/status vars that are otherwise static in
 *  globals.css; light ones darkened for text contrast like GLASS_TINT. */
const GLASS_CHART_COLORS: Record<GlassScheme, Record<string, string>> = {
  light: {
    '--hpr-green': '#02762B',
    '--hpr-rose': '#CD0207',
    '--hpr-blue': '#0261CD',
    '--hpr-purple': '#9637C3',
    '--hpr-purple-mark': '#9637C3',
    '--hpr-violet': '#5856D6',
    '--hpr-cyan': '#016D96',
    '--hpr-pink': '#CC013B',
  },
  dark: {
    '--hpr-green': '#30D158',
    '--hpr-rose': '#FF453A',
    '--hpr-blue': '#0A84FF',
    '--hpr-purple': '#BF5AF2',
    '--hpr-purple-mark': '#BF5AF2',
    '--hpr-violet': '#5E5CE6',
    '--hpr-cyan': '#64D2FF',
    '--hpr-pink': '#FF375F',
  },
};

const HEX6 = /^#[0-9a-f]{6}$/i;

/** The fixed category colours (media types, chart series, badges), as the
 *  globals.css :root sets them. A light custom palette darkens them below. */
export const CATEGORY_COLORS: Record<string, string> = {
  '--hpr-green': '#5ac893',
  '--hpr-rose': '#e36a7a',
  '--hpr-blue': '#82a8d3',
  '--hpr-purple': '#bb90ce',
  '--hpr-violet': '#877bc8',
  '--hpr-cyan': '#00a4dc',
  '--hpr-pink': '#d97da1',
};

/** The strongest wash of a category colour under text in that colour (`bg-[var(--hpr-cyan)]/20`). */
export const CATEGORY_TINT = 0.2;

/** Page background color per scheme, for the <meta name="theme-color"> tag. */
export function glassThemeColor(scheme: GlassScheme): string {
  return scheme === 'dark' ? '#000000' : '#F2F2F7';
}

/**
 * Scheme implied by a page background color. Drives html[data-scheme], the
 * hook behind the Tailwind `light:` variant (globals.css) so over-image
 * scrims/heros can adapt to light themes. Non-hex/unknown values fall back to
 * dark — the safe default, since every built-in palette except cream is dark.
 */
export function schemeFromBackground(color: string): GlassScheme {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return 'dark';
  const x = parseInt(m[1], 16);
  const luma = 0.2126 * ((x >> 16) & 255) + 0.7152 * ((x >> 8) & 255) + 0.0722 * (x & 255);
  return luma > 140 ? 'light' : 'dark';
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Glass material vars from intensity 0-100. Anchored on Apple's UIBlurEffect
 * regular material (~blur 30px + saturate 180%): 0 = clearest, 100 = fully
 * frosted. Values stay in vars so CSS fallbacks
 * (prefers-reduced-transparency / no backdrop-filter support) can ignore them.
 *
 * Chrome bars (--hpr-glass-bg) and sheets/overlays (--hpr-glass-bg-strong)
 * carry text over whatever scrolls behind them. At the default intensity the
 * bars are 0.88 opaque, so content still shows through (the owner's call) while
 * the grey labels keep AA even over a black or white poster; sheets stay near
 * opaque. Below the default the user has asked for a clearer material.
 */
function glassMaterialVars(scheme: GlassScheme, intensity: number): Record<string, string> {
  const t = Math.min(100, Math.max(0, intensity)) / 100;
  const light = scheme === 'light';
  const bgBase = light ? '242,242,247' : '28,28,30';
  const fillBase = light ? '255,255,255' : '28,28,30';

  return {
    '--hpr-glass-blur': `${Math.round(36 * t)}px`,
    '--hpr-glass-saturate': String(round3(1 + 0.8 * t)),
    // The floating phone tab bar and its round Search: page text passes right
    // under labels there, so they frost harder at the same opacity.
    '--hpr-glass-blur-tab': `${Math.round(72 * t)}px`,
    '--hpr-glass-saturate-tab': String(round3(1 + 1.3 * t)),
    '--hpr-glass-bg': `rgba(${bgBase},${round3(Math.min(0.97, 0.55 + 0.55 * t))})`,
    '--hpr-glass-bg-strong': `rgba(${bgBase},${round3(Math.min(0.97, 0.7 + 0.5 * t))})`,
    '--hpr-glass-fill': `rgba(${fillBase},${round3(0.45 + 0.5 * t)})`,
    '--hpr-glass-border': light
      ? `rgba(60,60,67,${round3(0.1 + 0.12 * t)})`
      : `rgba(255,255,255,${round3(0.06 + 0.1 * t)})`,
    '--hpr-glass-highlight': light
      ? `rgba(255,255,255,${round3(0.45 + 0.3 * t)})`
      : `rgba(255,255,255,${round3(0.04 + 0.08 * t)})`,
    '--hpr-glass-wallpaper': light
      ? 'radial-gradient(ellipse 90% 60% at 50% -10%, rgba(0,122,255,0.07), transparent 60%)'
      : 'radial-gradient(ellipse 90% 60% at 50% -10%, rgba(10,132,255,0.10), transparent 60%)',
  };
}

/**
 * Flat --hpr-* var map for Liquid Glass mode. Ignores all custom theme prefs
 * (accent/palette/gradient/text/font) by design — Apple system palette, blue
 * tint, system font stack, no page gradient.
 */
export function buildGlassThemeStyle(scheme: GlassScheme, intensity: number): Record<string, string> {
  const palette = GLASS_PALETTES[scheme];
  const font = FONTS.system;

  return {
    '--hpr-ink': palette.ink,
    '--hpr-inkSoft': palette.inkSoft,
    '--hpr-surface': palette.surface,
    '--hpr-surfaceHi': palette.surfaceHi,
    '--hpr-hairline': palette.hairline,
    '--hpr-hairline2': palette.hairline2,
    '--hpr-fg': palette.fg,
    '--hpr-fgMute': palette.fgMute,
    '--hpr-fgSubtle': palette.fgSubtle,
    '--hpr-amber': GLASS_TINT[scheme],
    '--hpr-font-body': font.body,
    '--hpr-font-display': font.display,
    '--hpr-font-mono': font.mono,
    '--hpr-bg-grad': 'none',
    ...GLASS_CHART_COLORS[scheme],
    ...glassMaterialVars(scheme, intensity),
  };
}

/**
 * Every var either builder can emit. ThemeApplier sweeps keys absent from the
 * active style so toggling glass off restores the globals.css defaults
 * (chart colors) and drops the glass material vars without a reload.
 */
export const THEME_VAR_KEYS: readonly string[] = Array.from(
  new Set([
    ...Object.keys(buildDashboardThemeStyle(DEFAULT_DASHBOARD_THEME)),
    ...Object.keys(buildGlassThemeStyle('dark', DEFAULT_GLASS_INTENSITY)),
  ]),
);

/** How dark a category colour may go (its channels scaled to 30%): darker,
 *  the seven turn near-black and can no longer be told apart. */
const CATEGORY_FLOOR = 0.3;

/**
 * A category colour darkened for a light page: 4.5:1 also on its own wash,
 * else 4.5:1 on the surfaces, else 3:1, within CATEGORY_FLOOR; on a page too
 * dim for any of them (a dim custom palette), the floor itself.
 */
function darkenCategoryColor(color: string, surfaces: string[]): string {
  const floor = scaleColor(color, CATEGORY_FLOOR);
  for (const [min, tint] of [[4.5, CATEGORY_TINT], [4.5, 0], [3, 0]]) {
    const darker = darkenToContrast(color, surfaces, min, tint);
    if (relativeLuminance(darker) >= relativeLuminance(floor)) return darker;
  }
  return floor;
}

/**
 * The purple of a chart line beside the blue and pink ones (Library growth's
 * Series). The three share a lightness, and purple and pink blur together
 * (Cream, darkened for text: CIEDE2000 9.9; the dark palettes: 14.2), so the
 * line steps a lightness away from both while reading 3:1 on every surface:
 * - a light page: darkened only to 3:1, lighter than the text purple (Cream
 *   #9976a9, 21 or more from both);
 * - a dark page: dimmed to 70% (#836590, 20.5 from pink) where that still
 *   reads 3:1, else half white (#ddc8e7, 20.6), whiter where a lighter page
 *   needs it for 3:1.
 */
function purpleMark(textPurple: string, surfaces: string[], light: boolean): string {
  const purple = CATEGORY_COLORS['--hpr-purple'];
  if (light) {
    const mark = darkenToContrast(purple, surfaces, 3);
    return relativeLuminance(mark) > relativeLuminance(textPurple) ? mark : textPurple;
  }
  const reads = (color: string) => surfaces.every((s) => !HEX6.test(s) || contrastRatio(color, s) >= 3);
  const dimmed = scaleColor(purple, 0.7);
  if (reads(dimmed)) return dimmed;
  for (let share = 0.5; share > 0; share -= 0.01) {
    const lighter = blendOver('#ffffff', purple, share);
    if (reads(lighter)) return lighter;
  }
  return '#ffffff';
}

/** Resolve theme prefs into concrete token values (palette + per-tone overrides). */
function resolveThemeTokens(prefs: DashboardThemePrefs) {
  const chosenAccent = prefs.accent in ACCENT_COLORS
    ? ACCENT_COLORS[prefs.accent].color
    : prefs.accent;
  const isCyan = chosenAccent.toLowerCase() === ACCENT_COLORS.cyan.color;

  const basePalette = prefs.palette in PALETTES
    ? PALETTES[prefs.palette].tokens
    : generatePaletteFromBase(prefs.palette, chosenAccent);

  const palette: PaletteTokens = {
    ...basePalette,
    fg: prefs.fg ?? basePalette.fg,
    fgMute: prefs.fgMute ?? basePalette.fgMute,
    fgSubtle: prefs.fgSubtle ?? basePalette.fgSubtle,
  };

  const font = prefs.font in FONTS ? FONTS[prefs.font] : FONTS.system;
  const gradient = prefs.gradient in GRADIENTS ? GRADIENTS[prefs.gradient].value : GRADIENTS.none.value;

  // The accents are made for dark pages: on a light palette (a light page, as
  // data-scheme and the category colours decide it) they are too light (Cream:
  // Amber 1.4:1, Forest 1.7:1, Cyan 2.3:1), so there they are darkened like
  // the category colours (darkenAccent). The dark surfaces such a palette still
  // has (the player, scrims over artwork: .hpr-on-dark) take the accent as
  // picked, accentOnDark.
  const light = schemeFromBackground(palette.inkSoft) === 'light';
  const accent = light
    ? darkenAccent(chosenAccent, [palette.ink, palette.inkSoft, palette.surface, palette.surfaceHi], palette.fg)
    : chosenAccent;

  return { accent, accentOnDark: chosenAccent, isCyan, palette, font, gradient };
}

/** How close the accent may come to the body text: nearer than this it reads
 *  as text, and the accents (all darkened on a grey page) as one near-black. */
const ACCENT_FLOOR = 1.5;

/**
 * The accent darkened (same hue) for a light page: text in it reads 4.5:1 on
 * the page, sidebar and cards, also on the 20% wash of itself under active
 * filter chips; that takes the active tab icon past 3:1 and a primary button's
 * label (the page colour on the accent) to 4.5:1. A dim page can't give that
 * without the accent nearing the body text, so as with the category colours it
 * steps down to 4.5:1 without the wash, then 3:1, and stops ACCENT_FLOOR from
 * the text colour rather than turning black.
 */
function darkenAccent(color: string, surfaces: string[], fg: string): string {
  if (!HEX6.test(color)) return color;
  let floor = color;
  if (HEX6.test(fg)) {
    for (let scale = 1; scale > 0; scale -= 0.01) {
      const candidate = scaleColor(color, scale);
      if (contrastRatio(candidate, fg) < ACCENT_FLOOR) break;
      floor = candidate;
    }
  } else {
    floor = scaleColor(color, CATEGORY_FLOOR);
  }
  for (const [min, tint] of [[4.5, CATEGORY_TINT], [4.5, 0], [3, 0]]) {
    const darker = darkenToContrast(color, surfaces, min, tint);
    if (relativeLuminance(darker) >= relativeLuminance(floor)) return darker;
  }
  return floor;
}

/** Build a React style object containing every --hpr-* variable. */
export function buildDashboardThemeStyle(prefs: DashboardThemePrefs): React.CSSProperties {
  const { accent, accentOnDark, isCyan, palette, font, gradient } = resolveThemeTokens(prefs);
  // On a light palette the category colours are darkened (same hue) like the
  // accent, so text in them reaches 4.5:1 on the page, sidebar and cards,
  // also on a badge's 20% wash of its own colour (the strongest the app puts
  // under same-colour text), and icons and chart marks pass 3:1. A dark palette
  // keeps the globals.css values (ThemeApplier sweeps these vars); so do the
  // dark surfaces a light palette still has (globals.css, .hpr-on-dark). Light
  // here is the page alone, as data-scheme decides it, so that reset always
  // applies with it; a mid-tone page with dark text keeps the values.
  const surfaces = [palette.ink, palette.inkSoft, palette.surface, palette.surfaceHi];
  const light = schemeFromBackground(palette.inkSoft) === 'light';
  const darkened: Record<string, string> = light
    ? Object.fromEntries(Object.entries(CATEGORY_COLORS).map(([key, color]) => [key, darkenCategoryColor(color, surfaces)]))
    : {};
  const categoryColors = {
    ...darkened,
    '--hpr-purple-mark': purpleMark(darkened['--hpr-purple'] ?? CATEGORY_COLORS['--hpr-purple'], surfaces, light),
  };
  // The active tab's label (phone tabs, More, sidebar): with the cyan accent
  // only the icon takes it and the label keeps the text colour, as under
  // Liquid Glass. Every other accent tints the label. A var, so the pre-paint
  // replay has it too.
  const tabLabel = isCyan ? palette.fg : accent;

  return {
    ['--hpr-ink' as string]: palette.ink,
    ['--hpr-inkSoft' as string]: palette.inkSoft,
    ['--hpr-surface' as string]: palette.surface,
    ['--hpr-surfaceHi' as string]: palette.surfaceHi,
    ['--hpr-hairline' as string]: palette.hairline,
    ['--hpr-hairline2' as string]: palette.hairline2,
    ['--hpr-fg' as string]: palette.fg,
    ['--hpr-fgMute' as string]: palette.fgMute,
    ['--hpr-fgSubtle' as string]: palette.fgSubtle,
    ['--hpr-amber' as string]: accent,
    // The accent as picked, for the dark surfaces (globals.css, .hpr-on-dark).
    ['--hpr-accent-on-dark' as string]: accentOnDark,
    ['--hpr-tab-label' as string]: tabLabel,
    ['--hpr-font-body' as string]: font.body,
    ['--hpr-font-display' as string]: font.display,
    ['--hpr-font-mono' as string]: font.mono,
    ['--hpr-bg-grad' as string]: gradient,
    ...categoryColors,
  } as React.CSSProperties;
}

/**
 * No-flash theme bootstrap.
 *
 * The theme lives in localStorage (zustand/persist), which the server can't
 * read — so SSR + first paint would otherwise use the globals.css defaults and
 * snap to the user's theme only once the store rehydrates. To avoid that,
 * ThemeApplier persists the *already-resolved* flat `--hpr-*` map under
 * THEME_VARS_STORAGE_KEY, and THEME_BOOTSTRAP_SCRIPT (a blocking inline script
 * in the root layout) replays it onto <html> before React hydrates. Persisting
 * the resolved values keeps a single source of truth (buildDashboardThemeStyle)
 * — the script needs no palette math and can't drift from the React path.
 */
export const THEME_VARS_STORAGE_KEY = 'helprr-theme-vars';

/** zustand/persist storage key for UI prefs (store.ts uses this constant).
 *  The boot script checks it to tell a brand-new user (no prefs at all —
 *  gets the Liquid Glass default) apart from an existing user whose resolved
 *  theme-vars cache is merely missing (keep the CSS defaults; ThemeApplier
 *  restores their custom theme after hydration). */
export const UI_PREFS_STORAGE_KEY = 'helprr-ui-prefs';

/**
 * Persisted payload shapes. Glass off: the legacy flat var map. Glass on: a
 * dual-map payload (resolved vars for BOTH schemes) discriminated by the
 * reserved `__glass` key, so the bootstrap script can follow `system` mode via
 * matchMedia at boot with no palette math and no flash.
 */
export type PersistedThemeVars =
  | Record<string, string>
  | {
      __glass: { scheme: GlassMode; tcLight: string; tcDark: string };
      __light: Record<string, string>;
      __dark: Record<string, string>;
    };

/**
 * Self-contained vanilla-JS string for a blocking <script> in the document head/
 * top-of-body. Replays ONLY the persisted `--hpr-*` theme vars onto <html>
 * pre-paint; does nothing (defaults stand) when no vars are stored yet, the
 * stored value isn't an object, or parsing fails. The `--hpr-` filter keeps a
 * corrupted/legacy localStorage payload from setting unrelated style properties
 * on the document root.
 *
 * v2: when the payload carries `__glass`, resolve the scheme (matchMedia for
 * `system`), replay that scheme's var map, set data-glass/data-glass-scheme on
 * <html>, and sync the theme-color meta. Legacy flat payloads (and payloads
 * written by this script's v1) take the plain-replay path unchanged.
 *
 * v3: TRUE first visits (neither the theme-vars cache nor the persisted UI
 * prefs exist) boot straight into the app default — Liquid Glass following
 * the system scheme — via a payload embedded at build time, so new users
 * never see the pre-glass fallback paint. An existing user whose theme-vars
 * cache is missing (upgrade from a pre-cache version, partial storage loss)
 * still has UI prefs, so the script no-ops instead of forcing glass over
 * their saved custom theme; ThemeApplier repopulates the cache after
 * hydration.
 *
 * v5: also stamps data-scheme ('light' | 'dark') on <html> — glass mode from
 * the resolved scheme, custom themes from the persisted --hpr-inkSoft
 * luminance — so the `light:` Tailwind variant (and light-scheme CSS
 * overrides) apply from the first paint. Unparseable colors leave the
 * attribute unset, which the CSS treats as dark.
 *
 * v6: also replays the persisted watchSkin onto <html> as data-watch-skin.
 * The cinematic Watch skin is expressed as a CSS scope keyed on that
 * attribute, so without the replay every Watch navigation would paint the
 * classic skin and snap once the store rehydrates.
 *
 * v4: also replays the persisted navPosition onto <html> as
 * data-nav-position pre-paint. The bottom-nav geometry in globals.css keys
 * on that attribute, and AppShell only sets it in a useEffect — without the
 * replay, bottom-nav users get a first paint with top-nav sticky offsets
 * (toolbars 3rem too low) that jumps after hydration. Runs before the theme
 * early-returns, in its own try so a corrupt prefs payload can't skip the
 * theme replay. With no saved prefs it stamps 'bottom', the store default.
 *
 * v7: stamps data-ios-app on <html> in the Home Screen app on an iPhone,
 * iPod touch or iPad (iPadOS asks for desktop sites as a Mac with touch),
 * standalone as in keyboard-fit's inSafariTab. iOS blurs the top of a Home
 * Screen app's screen, so globals.css lowers the top nav there. It never
 * changes during a visit, so it is set once, before the theme's early returns
 * and before localStorage, which can throw.
 *
 * v8: also defines <root-mark> (root-marks.ts), which marks <html> with what is
 * on the page as the markup is parsed.
 */
const DEFAULT_BOOT_PAYLOAD = JSON.stringify({
  __glass: {
    scheme: DEFAULT_GLASS_MODE,
    tcLight: glassThemeColor('light'),
    tcDark: glassThemeColor('dark'),
  },
  __light: buildGlassThemeStyle('light', DEFAULT_GLASS_INTENSITY),
  __dark: buildGlassThemeStyle('dark', DEFAULT_GLASS_INTENSITY),
});

export const THEME_BOOTSTRAP_SCRIPT = `${PAGE_SCRIPT_RECOVERY}${ROOT_MARKS_SCRIPT}(function(){try{var e=document.documentElement;try{var u=navigator;if((/iP(hone|ad|od)/.test(u.userAgent)||(u.platform==='MacIntel'&&u.maxTouchPoints>1))&&(u.standalone===true||matchMedia('(display-mode: standalone)').matches))e.setAttribute('data-ios-app','');}catch(i){}var p=localStorage.getItem(${JSON.stringify(
  UI_PREFS_STORAGE_KEY,
)});try{var q=p?JSON.parse(p).state:null;if(!q||q.navPosition==='bottom')e.dataset.navPosition='bottom';if(q&&q.watchSkin==='cinematic')e.dataset.watchSkin='cinematic';}catch(n){}var r=localStorage.getItem(${JSON.stringify(
  THEME_VARS_STORAGE_KEY,
)});var v;if(r){v=JSON.parse(r);}else{if(p)return;v=${DEFAULT_BOOT_PAYLOAD};}if(!v||typeof v!=='object')return;var g=v.__glass,m=v;if(g&&typeof g==='object'){var s=g.scheme==='light'?'light':g.scheme==='dark'?'dark':(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');m=v[s==='dark'?'__dark':'__light'];if(!m||typeof m!=='object')return;e.setAttribute('data-glass','');e.setAttribute('data-glass-scheme',s);e.setAttribute('data-scheme',s);var t=document.querySelector('meta[name="theme-color"]');var c=s==='dark'?g.tcDark:g.tcLight;if(t&&typeof c==='string')t.setAttribute('content',c);}for(var k in m){if(k.indexOf('--hpr-')===0&&m[k]!=null)e.style.setProperty(k,String(m[k]));}if(!e.hasAttribute('data-scheme')){var b=m['--hpr-inkSoft'],M=typeof b==='string'?b.match(/^#([0-9a-f]{6})$/i):null;if(M){var x=parseInt(M[1],16);e.setAttribute('data-scheme',(0.2126*((x>>16)&255)+0.7152*((x>>8)&255)+0.0722*(x&255))>140?'light':'dark');}}}catch(e){}})();`;

/** Write a full set of --hpr-* variables onto `el`. */
export function applyDashboardTheme(el: HTMLElement | null, prefs: DashboardThemePrefs): void {
  if (!el) return;
  const { accent, palette, font, gradient } = resolveThemeTokens(prefs);

  el.style.setProperty('--hpr-ink', palette.ink);
  el.style.setProperty('--hpr-inkSoft', palette.inkSoft);
  el.style.setProperty('--hpr-surface', palette.surface);
  el.style.setProperty('--hpr-surfaceHi', palette.surfaceHi);
  el.style.setProperty('--hpr-hairline', palette.hairline);
  el.style.setProperty('--hpr-hairline2', palette.hairline2);
  el.style.setProperty('--hpr-fg', palette.fg);
  el.style.setProperty('--hpr-fgMute', palette.fgMute);
  el.style.setProperty('--hpr-fgSubtle', palette.fgSubtle);
  el.style.setProperty('--hpr-amber', accent);
  el.style.setProperty('--hpr-font-body', font.body);
  el.style.setProperty('--hpr-font-display', font.display);
  el.style.setProperty('--hpr-font-mono', font.mono);
  el.style.setProperty('--hpr-bg-grad', gradient);
}

/** Resolve just the foreground tokens (for showing palette defaults in pickers). */
export function resolveForegroundTones(prefs: DashboardThemePrefs): { fg: string; fgMute: string; fgSubtle: string } {
  const { palette } = resolveThemeTokens({ ...prefs, fg: undefined, fgMute: undefined, fgSubtle: undefined });
  return { fg: palette.fg, fgMute: palette.fgMute, fgSubtle: palette.fgSubtle };
}

/** Width (in columns) of each named size on the current grid. */
export function sizePresetToColSpan(
  preset: 'S' | 'M' | 'L' | 'XL',
  totalCols: number,
): number {
  if (totalCols === 2) {
    return preset === 'S' || preset === 'M' ? 1 : 2;
  }
  const map: Record<'S' | 'M' | 'L' | 'XL', number> = { S: 3, M: 4, L: 6, XL: 12 };
  return Math.min(map[preset], totalCols);
}

export const SIZE_PRESETS: Array<'S' | 'M' | 'L' | 'XL'> = ['S', 'M', 'L', 'XL'];
