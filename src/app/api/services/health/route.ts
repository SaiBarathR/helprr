import { NextResponse } from 'next/server';
import type { ServiceType } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { probeServiceHealth, SERVICE_LABELS } from '@/lib/service-health';
import { withApiLogging } from '@/lib/api-logger';
import { getCachedJson, setCachedJson } from '@/lib/cache/json-cache';
import { SERVICE_VIEW_CAPABILITY } from '@/lib/server/service-capabilities';

const HEALTH_CACHE_HEADERS = {
  'Cache-Control': 'private, max-age=60, stale-while-revalidate=120',
  // Partition the private cache by session cookie so a capability-gated response can't be
  // replayed from the browser cache to a different (or logged-out) user within the TTL.
  'Vary': 'Cookie',
} as const;

interface ServiceHealthStatus {
  instanceId: string;
  type: ServiceType;
  name: string;
  // The instance label (e.g. "HD", "4K") — distinguishes multiple instances of
  // the same service type. Equal to `name` for single-instance services.
  label: string;
  ok: boolean;
  error?: string;
}

async function getHandler() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    // Cache the FULL probe array (every service), then filter per user after the read so
    // the expensive probes are shared across users without leaking which services a member
    // isn't allowed to see.
    let statuses = await getCachedJson<ServiceHealthStatus[]>('health', '');
    if (!statuses) {
      const connections = await prisma.serviceConnection.findMany({ orderBy: { type: 'asc' } });
      statuses = await Promise.all(
        connections.map(async (connection): Promise<ServiceHealthStatus> => {
          const result = await probeServiceHealth(connection);
          return {
            instanceId: connection.id,
            type: connection.type,
            name: SERVICE_LABELS[connection.type] || connection.type,
            label: connection.label || SERVICE_LABELS[connection.type] || connection.type,
            ok: result.ok,
            ...(result.error ? { error: result.error } : {}),
          };
        })
      );
      await setCachedJson('health', '', statuses, 60);
    }

    // The probe's error names the service's address (connect ECONNREFUSED 10.0.0.5:8989),
    // which is only for those who manage the connections; others see that it is down.
    const seesErrors = can(auth.user, 'settings.instances');
    const visible = statuses
      .filter((status) => can(auth.user, SERVICE_VIEW_CAPABILITY[status.type]))
      .map((status) => (seesErrors ? status : { ...status, error: undefined }));
    return NextResponse.json(visible, { headers: HEALTH_CACHE_HEADERS });
  } catch {
    return NextResponse.json(
      { error: 'Failed to fetch service health' },
      { status: 500 }
    );
  }
}

export const GET = withApiLogging(getHandler, 'api/services/health');
