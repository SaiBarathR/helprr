import { Prisma } from '@prisma/client';

/** For `.catch`: null when the row an update is for was deleted after it was read. */
export function nullWhenGone(error: unknown): null {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return null;
  throw error;
}
