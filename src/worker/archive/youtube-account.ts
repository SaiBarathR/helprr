import type { PrismaClient } from '@prisma/client';
import { classifyJobError, type TwitchErrorClass } from '@/lib/archive/job-errors';
import { ProcessFailedError } from './process';

const ROTATED = /cookies are no longer valid/i;
const AGE_ERROR = /^ERROR: .*(?:confirm your age|age-restricted)/im;
const SIGN_IN_ERROR = /^ERROR: .*confirm your age/im;
const ERROR_LINES = /^ERROR: .*$/gm;
const CHALLENGE_FAILED = /(?:challenge|signature) solving failed/i;

const outputOf = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return { message, output: error instanceof ProcessFailedError ? error.output : message };
};

/**
 * From what yt-dlp called an error, because its passing remarks name the age limit and its own
 * options. A block or a rate limit counts from a remark too: the error after it can be vaguer.
 */
export function classifyYoutubeError(error: unknown): TwitchErrorClass {
  const { message, output } = outputOf(error);
  const errorClass = classifyJobError(output.match(ERROR_LINES)?.join('\n') ?? message, 'YOUTUBE');
  if (errorClass !== 'transient' && errorClass !== 'extractor') return errorClass;
  const remarked = classifyJobError(message, 'YOUTUBE');
  return remarked === 'blocked' || remarked === 'rateLimited' ? remarked : errorClass;
}

/**
 * Why a job that used the spare account failed. Only a request to sign in, or yt-dlp saying the
 * cookies stopped working, is about the account. The rest looks alike but is not:
 * - Without a solved challenge yt-dlp drops the formats YouTube did give, then prints whatever
 *   reason another player gave, often the age limit.
 * - "Sorry, this content is age-restricted" is what a signed-in account gets.
 */
export function readAccountFailure(error: unknown): { errorClass: TwitchErrorClass; toolsFailed: boolean } {
  const { output } = outputOf(error);
  if (ROTATED.test(output)) return { errorClass: 'cookiesExpired', toolsFailed: false };

  if (AGE_ERROR.test(output)) {
    const challengeFailed = CHALLENGE_FAILED.test(output);
    if (SIGN_IN_ERROR.test(output) && !challengeFailed) return { errorClass: 'cookiesExpired', toolsFailed: false };
    // Without a failed challenge it is this video alone, which must not pause every download.
    return { errorClass: 'extractor', toolsFailed: challengeFailed };
  }
  const errorClass = classifyYoutubeError(error);
  return { errorClass, toolsFailed: errorClass === 'extractor' };
}

/** An unclear result keeps the last clear one. A check time with no verdict means tried, not settled. */
export async function noteAccount(prisma: Pick<PrismaClient, 'youtubeSettings'>, result: 'works' | 'expired' | 'unclear'): Promise<void> {
  const cookiesCheckedAt = new Date();
  if (result === 'unclear') {
    await prisma.youtubeSettings.updateMany({ where: { cookies: { not: null }, cookiesValid: null }, data: { cookiesCheckedAt } });
  } else {
    await prisma.youtubeSettings.updateMany({ data: { cookiesValid: result === 'works', cookiesCheckedAt } });
  }
}
