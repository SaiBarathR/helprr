import { prisma } from '@/lib/db';
import { can } from '@/lib/permissions';

/** Who gets an alert that asks for a change in a platform's settings: only those who can open them. */
export async function platformManagerIds(cap: 'twitch.manage' | 'youtube.manage'): Promise<string[]> {
  const users = await prisma.user.findMany({
    where: { status: 'active' },
    select: { id: true, role: true, template: true, permissions: true },
  });
  return users.filter((user) => can(user, cap)).map((user) => user.id);
}
