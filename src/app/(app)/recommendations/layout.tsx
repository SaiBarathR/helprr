import { assertPageAnyCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

// The page hosts For You and Random, each under its own capability.
export default async function RecommendationsGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageAnyCapability(['recommendations.view', 'random.view']);
  return <>{children}</>;
}
