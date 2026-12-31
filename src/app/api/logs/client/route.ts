import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { getOrCreateAppSettings } from '@/lib/app-settings';
import { writeLog, type LogLevel } from '@/lib/logger';
import { withApiLogging } from '@/lib/api-logger';
import { boundedBodyErrorResponse, readBoundedJson } from '@/lib/server/bounded-body';
import { takeUserQuota, type UserQuota } from '@/lib/user-quota';

// The app uploads with keepalive, which browsers cap at 64 KB a request.
const MAX_BODY_BYTES = 128 * 1024;
// Log files are deleted by age only, so what one user can upload is capped:
// about a megabyte every ten minutes, some 1,500 ordinary console lines. (Each
// call also writes its own short request line, as every API route does.)
const LOG_BYTES_QUOTA: UserQuota = { name: 'logs:client', max: 1024 * 1024, windowMs: 10 * 60 * 1000 };
// What the logger adds to each line (times, zone, level, source).
const LINE_OVERHEAD_BYTES = 250;

interface ClientLogPayload {
  level?: string;
  message?: string;
  metadata?: unknown;
  source?: string;
}

function normalizeLevel(level: unknown): LogLevel {
  return level === 'debug' || level === 'info' || level === 'warn' || level === 'error' ? level : 'info';
}

async function postHandler(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const settings = await getOrCreateAppSettings();
  if (!settings.logClientConsoleEnabled) {
    return NextResponse.json({ accepted: 0 });
  }

  let body: { logs?: ClientLogPayload[] } | null;
  try {
    body = await readBoundedJson(request, MAX_BODY_BYTES);
  } catch (error) {
    const refused = boundedBodyErrorResponse(error);
    if (refused) return refused;
    throw error;
  }
  const logs = Array.isArray(body?.logs) ? body.logs.slice(0, 100) : [];
  const bytes = Buffer.byteLength(JSON.stringify(logs)) + logs.length * LINE_OVERHEAD_BYTES;
  if (!(await takeUserQuota(LOG_BYTES_QUOTA, auth.user.id, bytes))) {
    return NextResponse.json({ error: 'Too many client logs. Try again later.' }, { status: 429 });
  }
  for (const item of logs) {
    writeLog(
      normalizeLevel(item.level),
      typeof item.message === 'string' ? item.message : 'Client log',
      item.metadata,
      {
        source: item.source === 'service-worker' ? 'service-worker' : 'client',
        scope: 'browser',
      }
    );
  }

  return NextResponse.json({ accepted: logs.length });
}

// A refused upload must not reach the log through "log failed request bodies".
export const POST = withApiLogging(postHandler, 'api/logs/client', { logBodies: false });
