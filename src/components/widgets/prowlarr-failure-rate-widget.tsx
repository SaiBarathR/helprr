'use client';

import type { WidgetProps } from '@/lib/widgets/types';
import { failedQueryCount, queryCount } from '@/lib/prowlarr-stats';
import { ProwlarrChartWidgetShell } from './prowlarr-stats-shared';

export function ProwlarrFailureRateWidget({ refreshInterval, editMode = false, narrow = false }: WidgetProps) {
  return (
    <ProwlarrChartWidgetShell
      widgetId="prowlarr-failure-rate"
      title="Failure Rate"
      selectData={(stats) =>
        stats.indexers
          .filter((i) => failedQueryCount(i) > 0)
          .map((i) => {
            const total = Math.max(queryCount(i), 1);
            const failed = failedQueryCount(i);
            return {
              name: i.indexerName,
              // Two decimals so a rare failure (1 in 5,000) doesn't read as 0%.
              'Failure %': parseFloat(((failed / total) * 100).toFixed(2)),
            };
          })
          .sort((a, b) => b['Failure %'] - a['Failure %'])
      }
      bars={[{ dataKey: 'Failure %', color: 'var(--hpr-rose)' }]}
      xTickFormatter={(v) => `${v}%`}
      emptyMessage="No failures in this period."
      refreshInterval={refreshInterval}
      editMode={editMode}
      narrow={narrow}
    />
  );
}
