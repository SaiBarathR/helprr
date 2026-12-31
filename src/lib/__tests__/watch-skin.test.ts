import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { migrateUiPrefs, STORE_VERSION } from '@/lib/store';
import { UI_PREF_CATEGORY_FIELDS } from '@/lib/settings-export';
import { buildGlassThemeStyle, DEFAULT_GLASS_INTENSITY, THEME_BOOTSTRAP_SCRIPT } from '@/lib/dashboard-theme';

describe('watchSkin preference', () => {
  it('defaults existing users to the classic skin', () => {
    const migrated = migrateUiPrefs({ navPosition: 'bottom' }, 45);

    expect(migrated.watchSkin).toBe('classic');
    // Migrating the new field must not disturb anything already persisted.
    expect(migrated.navPosition).toBe('bottom');
  });

  it('leaves an already-chosen skin alone on later migrations', () => {
    const migrated = migrateUiPrefs({ watchSkin: 'cinematic' }, STORE_VERSION);

    expect(migrated.watchSkin).toBe('cinematic');
  });

  it('travels in exactly one settings-export category', () => {
    const categories = Object.entries(UI_PREF_CATEGORY_FIELDS)
      .filter(([, fields]) => fields.includes('watchSkin'))
      .map(([id]) => id);

    expect(categories).toEqual(['watch']);
  });

  it('is replayed onto <html> pre-paint so the skin survives first paint', () => {
    // The cinematic skin is a CSS scope keyed on this attribute. Without the
    // bootstrap replay every Watch navigation paints classic and snaps once
    // the store rehydrates.
    expect(THEME_BOOTSTRAP_SCRIPT).toContain('watchSkin');
    expect(THEME_BOOTSTRAP_SCRIPT).toContain('dataset.watchSkin');
  });

  it('brings the dark glass material over Liquid Glass light', () => {
    // The skin's text is white: on the light material the now-playing bar could not be read.
    const css = readFileSync('src/app/globals.css', 'utf8');
    const rules = [...css.matchAll(/^html\[data-glass\]\[data-scheme='light'\]\[data-watch-skin='cinematic'\]\[data-mark-watch\] \{([^}]*)\}/gm)];
    const written = rules.map((rule) => rule[1]).join('').toLowerCase().replace(/\s/g, '');
    const dark = buildGlassThemeStyle('dark', DEFAULT_GLASS_INTENSITY);
    for (const name of ['--hpr-glass-bg', '--hpr-glass-bg-strong', '--hpr-glass-fill', '--hpr-glass-border', '--hpr-glass-highlight', '--hpr-surface', '--hpr-surfaceHi']) {
      expect(written).toContain(`${name}:${dark[name]}!important;`.toLowerCase());
    }
  });
});
