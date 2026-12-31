import { NextResponse } from 'next/server';
import { withApiLogging } from '@/lib/api-logger';
import { firstAdminProblem, needsFirstAdmin } from '@/lib/first-admin';

// Public: says only whether the first admin still has to be created, and while
// nobody at all can sign in, what stopped APP_PASSWORD from making it.
async function getHandler(): Promise<NextResponse> {
  const problem = await firstAdminProblem();
  return NextResponse.json(
    { needsAdmin: await needsFirstAdmin(), ...(problem ? { problem } : {}) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export const GET = withApiLogging(getHandler, 'api/setup/state');
