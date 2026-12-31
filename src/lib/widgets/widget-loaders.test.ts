import { describe, expect, it, vi } from 'vitest';
import { STATIC_WIDGET_LOADER_IDS, getWidgetComponent, hasWidgetCode, loadWidgetCode, preloadWidgetCode, resetWidgetComponent } from '@/components/widgets/widget-loaders';
import { ALL_WIDGET_DEFINITIONS } from './definitions';
import {
  DEFAULT_DESKTOP_LAYOUT,
  DEFAULT_MEMBER_DESKTOP_LAYOUT,
  DEFAULT_MEMBER_MOBILE_LAYOUT,
  DEFAULT_MOBILE_LAYOUT,
  buildDiscoverWidgetDefinitions,
  getWidgetDefinition,
} from './registry';

describe('widget loader registry', () => {
  it('has exactly one loader for every static metadata definition', () => {
    const metadataIds = ALL_WIDGET_DEFINITIONS.map(({ id }) => id).sort();
    const loaderIds = [...STATIC_WIDGET_LOADER_IDS].sort();

    expect(loaderIds).toEqual(metadataIds);
    expect(new Set(loaderIds).size).toBe(loaderIds.length);
    expect(ALL_WIDGET_DEFINITIONS.every((definition) => !('component' in definition))).toBe(true);
  });

  it('keeps every existing default layout renderable without migration', () => {
    const savedLayouts = [
      DEFAULT_DESKTOP_LAYOUT,
      DEFAULT_MOBILE_LAYOUT,
      DEFAULT_MEMBER_DESKTOP_LAYOUT,
      DEFAULT_MEMBER_MOBILE_LAYOUT,
    ];

    for (const layout of savedLayouts) {
      for (const instance of layout) {
        expect(getWidgetDefinition(instance.widgetId)).toBeDefined();
        expect(getWidgetComponent(instance.widgetId)).toBeDefined();
      }
    }
  });

  it('resolves configured discover sections without putting them in the static map', () => {
    const discoverLayout = {
      sections: [{
        id: 'custom-example',
        type: 'custom' as const,
        label: 'Custom Example',
        enabled: true,
        order: 0,
        mediaType: 'movie' as const,
        filters: { contentType: 'movie' as const, sortBy: 'popularity', sortOrder: 'desc' as const },
      }],
    };
    const [definition] = buildDiscoverWidgetDefinitions(discoverLayout);

    expect(definition?.id).toBe('discover-custom-example');
    expect(getWidgetComponent('discover-custom-example')).toBeDefined();
    expect(STATIC_WIDGET_LOADER_IDS).not.toContain('discover-custom-example');
  });
});

describe('preloadWidgetCode', () => {
  it('ignores an unknown widget and never throws', () => {
    expect(() => preloadWidgetCode('no-such-widget')).not.toThrow();
    expect(() => preloadWidgetCode('discover-')).not.toThrow();
    // Object's own names are not widgets.
    expect(() => preloadWidgetCode('constructor')).not.toThrow();
    expect(getWidgetComponent('constructor')).toBeUndefined();
    expect(getWidgetComponent('toString')).toBeUndefined();
  });

  it('gives the plain component once the code is here, and never swaps one already in use', async () => {
    expect(hasWidgetCode('settings-users')).toBe(false);
    await preloadWidgetCode('settings-users');
    expect(hasWidgetCode('settings-users')).toBe(true);
    const plain = getWidgetComponent('settings-users');
    expect(plain).toBeTypeOf('function');
    await preloadWidgetCode('settings-users');
    expect(getWidgetComponent('settings-users')).toBe(plain);

    const lazy = getWidgetComponent('settings-status');
    expect(lazy).toBeTypeOf('object');
    await preloadWidgetCode('settings-status');
    expect(getWidgetComponent('settings-status')).toBe(lazy);
  });

  it('keeps a failure only for a widget on screen, until Retry clears it', async () => {
    vi.doMock('@/components/widgets/watchlist-widget', () => { throw new Error('chunk failed'); });
    // Fetched ahead: the network may be back by the time the widget is shown.
    await preloadWidgetCode('watchlist');
    expect(hasWidgetCode('watchlist')).toBe(false);

    await loadWidgetCode('watchlist');
    expect(hasWidgetCode('watchlist')).toBe(true);
    resetWidgetComponent('watchlist');
    expect(hasWidgetCode('watchlist')).toBe(false);
    vi.doUnmock('@/components/widgets/watchlist-widget');
  });
});
