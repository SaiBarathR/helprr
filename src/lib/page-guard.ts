import type { User } from '@prisma/client';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import type { Capability } from '@/lib/capabilities';
import { PAGE_PATH_HEADER } from '@/lib/session-policy';

/** To Login, and back to the page asked for after it. */
export async function redirectToSignIn(): Promise<never> {
  const path = (await headers()).get(PAGE_PATH_HEADER);
  redirect(path ? `/login?next=${encodeURIComponent(path)}` : '/login');
}

/**
 * A tap on a link does not run the app layout's own check again, so a session
 * that ended (signed out elsewhere, user disabled or deleted) is met here
 * first: to sign in, not "Page not found".
 */
async function pageUser(): Promise<User> {
  return (await getCurrentUser()) ?? await redirectToSignIn();
}

/**
 * Server-side page guard: render a 404 for users who lack `cap`. Used by thin
 * route `layout.tsx` files wrapping admin-only pages so a member who types the
 * URL directly gets notFound() instead of a broken page. The page's API routes
 * are the real boundary; this is the page-level half of defense-in-depth.
 */
export async function assertPageCapability(cap: Capability): Promise<void> {
  const user = await pageUser();
  if (!can(user, cap)) {
    notFound();
  }
}

/**
 * Like assertPageCapability, for pages members reach from sections under
 * different capabilities. Mirrors requireUserAnyCapability on the page's
 * data routes.
 */
export async function assertPageAnyCapability(caps: readonly [Capability, ...Capability[]]): Promise<void> {
  const user = await pageUser();
  if (!caps.some((cap) => can(user, cap))) {
    notFound();
  }
}

/**
 * Server-side page guard for admin-only pages with no dedicated capability
 * (e.g. the AniList library, which is tied to the single shared operator
 * account). Renders a 404 for non-admins.
 */
export async function assertPageAdmin(): Promise<void> {
  const user = await pageUser();
  if (user.role !== 'admin') {
    notFound();
  }
}
