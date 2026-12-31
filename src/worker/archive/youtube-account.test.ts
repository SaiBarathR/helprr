import { describe, expect, it, vi } from 'vitest';
import { run } from './process';
import { classifyYoutubeError, noteAccount, readAccountFailure } from './youtube-account';

// yt-dlp 2026.10.26's wording, from its source (extractor/youtube/_video.py, _base.py) and from
// the public issues named below. The video id is made up.
const ID = '[youtube] AAAAAAAAAAA:';
const HINT = 'Use --cookies-from-browser or --cookies for the authentication. See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp  for how to manually pass cookies. Also see  https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies  for tips on effectively exporting YouTube cookies';
const EJS = 'Some formats may be missing. Ensure you have a supported JavaScript runtime and challenge solver script distribution installed. Review any warnings presented before this message. For more details, refer to  https://github.com/yt-dlp/yt-dlp/wiki/EJS';
const N_FAILED = `WARNING: ${ID} n challenge solving failed: ${EJS}`;
const SIGNATURE_FAILED = `WARNING: ${ID} Signature solving failed: ${EJS}`;
const SIGNED_IN_NOTE = `${ID} This video is age-restricted and YouTube is requiring account age-verification; some formats may be missing`;
const ROTATED = 'WARNING: [youtube] The provided YouTube account cookies are no longer valid. They have likely been rotated in the browser as a security measure. For tips on how to effectively export YouTube cookies, refer to  https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies .';
const SIGN_IN = `ERROR: ${ID} Sign in to confirm your age. This video may be inappropriate for some users. ${HINT}`;
const REFUSED = `ERROR: ${ID} Sorry, this content is age-restricted`;
const NO_FORMAT = `ERROR: ${ID} Requested format is not available. Use --list-formats for a list of available formats`;
const NETWORK = `ERROR: ${ID} Unable to download API page: [Errno 104] Connection reset by peer (caused by TransportError('[Errno 104] Connection reset by peer'))`;
// 2026.12.12's wording of the same two.
const N_FAILED_NEW = N_FAILED.replace('Some formats', 'Some (or all) formats');
const SIGNED_IN_NOTE_NEW = `WARNING: ${SIGNED_IN_NOTE.replace('some formats', 'some (or all) formats')}`;
const PO_TOKEN = `WARNING: ${ID} web_creator client https formats require a GVS PO Token which was not provided. They will be skipped as they may yield HTTP Error 403. You can manually pass a GVS PO Token for this client with --extractor-args "youtube:po_token=web_creator.gvs+XXX". For more information, refer to  https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide`;
const FORBIDDEN = 'ERROR: unable to download video data: HTTP Error 403: Forbidden';

/** Through the worker's own runner, so its cutting and redacting count too. */
async function failWith(...lines: string[]): Promise<unknown> {
  const script = `console.error(${JSON.stringify(lines.join('\n'))}); process.exitCode = 1`;
  return run('node', ['-e', script]).then(() => { throw new Error('should have failed'); }, (error: unknown) => error);
}

describe('a YouTube failure while the spare account is in use', () => {
  it.each([
    ['a failed challenge that ends in an age refusal (yt-dlp #17751, #17619)', [SIGNED_IN_NOTE, N_FAILED, REFUSED], 'extractor', true],
    ['the same with YouTube’s second sentence (#18148)', [N_FAILED, `${REFUSED}. This video is age-restricted and only available on YouTube`], 'extractor', true],
    ['a failed challenge that ends in a sign-in request', [N_FAILED, SIGN_IN], 'extractor', true],
    ['a failed challenge pushed out of the short message', [N_FAILED, `WARNING: ${ID} ${'x'.repeat(900)}`, SIGN_IN], 'extractor', true],
    ['the same in 2026.12.12’s words', [SIGNED_IN_NOTE_NEW, N_FAILED_NEW, REFUSED], 'extractor', true],
    ['a network failure after 2026.12.12’s age warning', [SIGNED_IN_NOTE_NEW, NETWORK], 'transient', false],
    ['a failed signature', [SIGNATURE_FAILED, REFUSED], 'extractor', true],
    ['a failed challenge with no format left (#18125)', [SIGNED_IN_NOTE, N_FAILED, NO_FORMAT], 'extractor', true],
    // Signed in, and refused all the same. Three such videos must not pause every download.
    ['an age refusal that asks for no sign-in (#17726, #17603)', [SIGNED_IN_NOTE, REFUSED], 'extractor', false],
    ['a network failure', [NETWORK], 'transient', false],
    ['a network failure after yt-dlp mentioned the age limit', [SIGNED_IN_NOTE, NETWORK], 'transient', false],
    ['a refused media link after yt-dlp mentioned the age limit', [SIGNED_IN_NOTE, FORBIDDEN], 'transient', false],
    ['a refused media link after a warning that names --extractor-args (#17542)', [SIGNED_IN_NOTE, PO_TOKEN, FORBIDDEN], 'transient', false],
    ['a bot check', [`ERROR: ${ID} Sign in to confirm you’re not a bot. ${HINT}`], 'blocked', false],
  ])('does not blame the account for %s', async (_label, lines, errorClass, toolsFailed) => {
    expect(readAccountFailure(await failWith(...lines))).toEqual({ errorClass, toolsFailed });
  });

  it.each([
    ['YouTube asks to sign in (#17726)', [SIGN_IN]],
    ['yt-dlp says the cookies were rotated (#16710)', [ROTATED, SIGN_IN]],
    ['the cookies were rotated and the challenge failed too', [ROTATED, N_FAILED, NO_FORMAT]],
    ['the rotation warning is pushed out of the short message', [ROTATED, `WARNING: ${ID} ${'x'.repeat(900)}`, REFUSED]],
  ])('says the account needs signing in when %s', async (_label, lines) => {
    expect(readAccountFailure(await failWith(...lines))).toEqual({ errorClass: 'cookiesExpired', toolsFailed: false });
  });

  it('does not blame the account when Helprr stopped a slow read', () => {
    expect(readAccountFailure(new Error('Reading the video took over 5 minutes, so it was stopped')).errorClass).toBe('transient');
  });
});

describe('a YouTube failure without the account', () => {
  const classify = async (...lines: string[]) => classifyYoutubeError(await failWith(...lines));
  const ASKED = `WARNING: ${ID} One or more player clients are being asked to sign in; some (or all) formats may be missing without authentication. ${HINT}`;
  const AGE_REMARK = `WARNING: ${ID} This video is age-restricted; some (or all) formats may be missing without authentication. ${HINT}`;

  // yt-dlp 2026.12.12 prints these as warnings, and their links name "Extractors".
  it.each([[ASKED, FORBIDDEN], [ASKED, NETWORK], [AGE_REMARK, NETWORK]])('is not read from a passing remark', async (remark, error) => {
    expect(await classify(remark, error)).toBe('transient');
  });

  // yt-dlp prints one player's refusal as a warning, then ends with a vaguer error.
  it.each([
    [`WARNING: ${ID} Unable to download API page: HTTP Error 429: Too Many Requests`, 'ERROR: [youtube] AAAAAAAAAAA: Failed to extract any player response', 'rateLimited'],
    [`WARNING: ${ID} Unable to download API page: HTTP Error 429: Too Many Requests`, NO_FORMAT, 'rateLimited'],
    [`WARNING: ${ID} Sign in to confirm you’re not a bot.`, NO_FORMAT, 'blocked'],
  ])('still slows down when only a warning says so', async (warning, error, errorClass) => {
    expect(await classify(warning, error)).toBe(errorClass);
  });

  it('still says when the video needs the account', async () => {
    expect(await classify(AGE_REMARK, SIGN_IN)).toBe('ageRestricted');
  });

  it('reads the whole message of a failure that is not yt-dlp’s', () => {
    expect(classifyYoutubeError(new Error('validation failed: no video formats'))).toBe('validation');
  });
});

describe('what is stored about the spare account', () => {
  const store = () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    return { updateMany, prisma: { youtubeSettings: { updateMany } } as never };
  };

  it.each([['works', true], ['expired', false]] as const)('stores a clear answer: %s', async (result, cookiesValid) => {
    const { prisma, updateMany } = store();
    await noteAccount(prisma, result);
    expect(updateMany).toHaveBeenCalledWith({ data: { cookiesValid, cookiesCheckedAt: expect.any(Date) } });
  });

  it('never changes the verdict on an unclear answer, and marks only an untested account as tried', async () => {
    const { prisma, updateMany } = store();
    await noteAccount(prisma, 'unclear');
    expect(updateMany).toHaveBeenCalledWith({ where: { cookies: { not: null }, cookiesValid: null }, data: { cookiesCheckedAt: expect.any(Date) } });
  });
});
