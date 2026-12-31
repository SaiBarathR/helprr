'use client';

import { createElement, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useNearViewport } from '@/lib/hooks/use-near-viewport';
import { getWidgetDefinition } from '@/lib/widgets/registry';
import {
  describeRequiredWidgetServices,
  hasRequiredWidgetServices,
  widgetServiceSetupPath,
} from '@/lib/widgets/availability';
import Link from '@/components/ui/app-link';
import { useCan } from '@/components/permission-provider';
import { useConfiguredWidgetServices } from '@/lib/widgets/widget-availability-context';
import { WidgetVisibilityProvider } from '@/lib/widgets/widget-visibility-context';
import { useWidgetUnavailableReports, WidgetUnavailableProvider } from '@/lib/widgets/widget-unavailable-context';
import { getWidgetComponent, hasWidgetCode, loadWidgetCode, resetWidgetComponent } from './widget-loaders';
import { retryButtonClass, WidgetCover, WidgetWrapper, WidgetSkeleton } from './widget-wrapper';
import { useUIStore } from '@/lib/store';
import type { WidgetInstance, WidgetLayoutVariant, WidgetProps } from '@/lib/widgets/types';
import { HPR } from './bento-primitives';

interface WidgetRendererProps {
  instance: WidgetInstance;
  editMode?: boolean;
  narrow?: boolean;
  colSpan?: number;
  rowSpan?: number;
  layoutVariant?: WidgetLayoutVariant;
  mobileGrid?: boolean;
}

/**
 * Whether the widget's code has arrived, or failed to (rendering it then says why). Waiting here
 * and not in Suspense shows the widget, and starts its requests, as soon as the code is there:
 * React keeps a Suspense placeholder for 300 ms, which every opening of the app paid.
 */
function useWidgetCode(widgetId: string, wanted: boolean): boolean {
  const [settledId, setSettledId] = useState<string | null>(null);
  const ready = settledId === widgetId || hasWidgetCode(widgetId);
  useEffect(() => {
    if (!wanted || ready) return;
    let live = true;
    void loadWidgetCode(widgetId).then(() => { if (live) setSettledId(widgetId); });
    return () => { live = false; };
  }, [widgetId, wanted, ready]);
  return ready;
}

export function WidgetRenderer({
  instance,
  editMode = false,
  narrow,
  colSpan,
  rowSpan,
  layoutVariant,
  mobileGrid,
}: WidgetRendererProps) {
  const discoverLayout = useUIStore((s) => s.discoverLayout);
  const definition = getWidgetDefinition(instance.widgetId, discoverLayout);
  const configuredServices = useConfiguredWidgetServices();
  const canConnect = useCan('settings.instances');
  const { ref, isNearViewport, hasEnteredViewport } = useNearViewport<HTMLDivElement>();
  const servicesAvailable = !!definition && hasRequiredWidgetServices(definition, configuredServices);
  const wanted = servicesAvailable && (editMode || hasEnteredViewport);
  const shouldMount = useWidgetCode(instance.widgetId, wanted) && wanted;

  if (!definition) {
    return (
      <div
        ref={ref}
        style={{
          fontSize: 11,
          color: HPR.fgSubtle,
          padding: 12,
          height: '100%',
          minHeight: 0,
        }}
      >
        Unknown widget: {instance.widgetId}
      </div>
    );
  }

  const widgetActive = editMode || isNearViewport;
  const effectiveSecs = instance.refreshIntervalSecs ?? definition.defaultRefreshIntervalSecs;
  const widgetProps: WidgetProps = {
    refreshInterval: effectiveSecs * 1000,
    editMode,
    narrow,
    colSpan,
    rowSpan,
    layoutVariant,
    instanceId: instance.id,
    mobileGrid,
  };

  return (
    <div ref={ref} style={{ height: '100%', minHeight: 0 }}>
      {!servicesAvailable ? (
        <MissingServices
          services={describeRequiredWidgetServices(definition)}
          setupPath={canConnect && !editMode ? widgetServiceSetupPath(definition, configuredServices) : null}
          canConnect={canConnect}
        />
      ) : !shouldMount ? (
        <WidgetSkeleton rowSpan={rowSpan} />
      ) : (
        <WidgetVisibilityProvider active={widgetActive}>
          <UnavailableCover name={definition.name}>
          <WidgetWrapper
            widgetId={instance.id}
            name={definition.name}
            onRetry={() => resetWidgetComponent(instance.widgetId)}
          >
            {() => {
              const WidgetComponent = getWidgetComponent(instance.widgetId);
              if (!WidgetComponent) {
                return (
                  <div
                    style={{
                      fontSize: 11,
                      color: HPR.fgSubtle,
                      padding: 12,
                    }}
                  >
                    Widget unavailable: {instance.widgetId}
                  </div>
                );
              }
              return (
                <Suspense fallback={<WidgetSkeleton rowSpan={rowSpan} />}>
                  {createElement(WidgetComponent, widgetProps)}
                </Suspense>
              );
            }}
          </WidgetWrapper>
          </UnavailableCover>
        </WidgetVisibilityProvider>
      )}
    </div>
  );
}

/** An empty widget leads an admin to the connection it needs, and tells a member who can fix it. */
function MissingServices({ services, setupPath, canConnect }: {
  services: string;
  setupPath: string | null;
  canConnect: boolean;
}) {
  // Sized by the cell: a 1×1 phone cell is 46px wide at 320 and 64px at 390,
  // a 2×1 is 122px at 320, all 62px tall. Below 160px the padding and type
  // tighten; below 80px they tighten again (the cell keeps its own padding,
  // so under 60px the text uses all of it) and a member reads "Needs X" (the
  // full sentence stays for screen readers and in the title). A name longer
  // than the line ("qBittorrent" in 46px) hyphenates or breaks, never clips.
  const className = 'block h-full p-3 text-[11px] hyphens-auto break-words @max-[159px]/cell:p-2 @max-[159px]/cell:text-[10px] @max-[159px]/cell:leading-tight @max-[79px]/cell:p-0.5 @max-[59px]/cell:p-0';
  const style = { color: HPR.fgSubtle };
  if (!canConnect) {
    const full = `Ask your admin to connect ${services}`;
    return (
      <div className={className} style={style} title={full}>
        <span className="@max-[79px]/cell:sr-only">{full}</span>
        <span className="hidden @max-[79px]/cell:inline" aria-hidden="true">Needs {services}</span>
      </div>
    );
  }
  if (!setupPath) return <div className={className} style={style} title={`Connect ${services}`}>Connect {services}</div>;
  return (
    // It fills the widget, so it stands for the widget: long-press and right-click still open its menu.
    <Link href={setupPath} data-context-menu-row className={className} style={style} title={`Connect ${services}`}>
      Connect {services} <span aria-hidden="true">→</span>
    </Link>
  );
}

/**
 * Offline, or with Helprr unreachable, a widget with nothing it can truthfully
 * show (no saved copy, or one past its five minutes) says so instead of
 * drawing its zeros and empty states as if they were real. A load that failed
 * otherwise with nothing loaded yet says it couldn't load, with Retry (polling
 * tries again too). The widget stays
 * mounted underneath, hidden, so its polling carries on and it reappears the
 * moment a load succeeds; with a saved copy it shows as usual, beside the
 * shared saved-data notice.
 */
function UnavailableCover({ name, children }: { name: string; children: ReactNode }) {
  const { unavailable, retry, report } = useWidgetUnavailableReports();
  return (
    <WidgetUnavailableProvider report={report}>
      <div style={{ position: 'relative', height: '100%', minHeight: 0 }}>
        {/* visibility keeps the widget's size (it measures itself) and hides it from touch and screen readers. */}
        <div style={{ height: '100%', minHeight: 0, visibility: unavailable ? 'hidden' : undefined }}>
          {children}
        </div>
        {unavailable && (
          <WidgetCover name={name} reason={unavailable}>
            {unavailable === 'error' && (
              <button type="button" onClick={retry} className={`widget-cover-retry mt-1.5 shrink-0 ${retryButtonClass}`}>
                Retry
              </button>
            )}
          </WidgetCover>
        )}
      </div>
    </WidgetUnavailableProvider>
  );
}
