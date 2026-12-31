import { mkdir, readlink, rm, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { dir } = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR || '/tmp'}/helprr-tools-test-${process.pid}`;
  process.env.TWITCH_TOOLS_DIR = dir;
  return { dir };
});
vi.mock('./process', () => ({ run: vi.fn(async () => '9.9') }));

import { ensureTools, KNOWN_GOOD, updateTools, type ToolName } from './tools';

const BINARY = 'a yt-dlp binary';
const ASSETS = ['yt-dlp_linux', 'yt-dlp_linux_aarch64'];
const TOOLS: ToolName[] = ['ytdlp', 'ytdlpYoutube'];

/** GitHub, with every version released and `latest` the newest. */
function github(latest: string) {
  const sums = ASSETS.map((name) => `${createHash('sha256').update(BINARY).digest('hex')}  ${name}`).join('\n');
  return vi.fn(async (url: string) => {
    if (url.endsWith('/SHA2-256SUMS')) return new Response(sums);
    if (url.startsWith('https://files.test/')) return new Response(BINARY);
    const tag = url.endsWith('/latest') ? latest : url.split('/').at(-1);
    return Response.json({ tag_name: tag, assets: [...ASSETS, 'SHA2-256SUMS'].map((name) => ({ name, browser_download_url: `https://files.test/${name}` })) });
  });
}

async function activate(tool: ToolName, version: string) {
  await mkdir(path.join(dir, tool, version), { recursive: true });
  await rm(path.join(dir, tool, 'active'), { force: true });
  await symlink(version, path.join(dir, tool, 'active'));
}
const active = (tool: ToolName) => readlink(path.join(dir, tool, 'active'));

describe('the version a worker start leaves active', () => {
  beforeEach(async () => {
    await rm(dir, { recursive: true, force: true });
    vi.stubGlobal('fetch', github('2099.01.02'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  it.each(TOOLS)('installs the known good %s on a first start', async (tool) => {
    await ensureTools({}, [tool]);
    expect(await active(tool)).toBe(KNOWN_GOOD[tool]);
  });

  it.each(TOOLS)('keeps a newer %s that an update installed', async (tool) => {
    await ensureTools({}, [tool]);
    expect(await updateTools({}, [tool])).toBe(true);
    await ensureTools({}, [tool]);
    expect(await active(tool)).toBe('2099.01.02');
  });

  it.each(TOOLS)('moves an older %s forward to the known good one, and says so', async (tool) => {
    await activate(tool, '2025.01.01');
    expect(await ensureTools({}, [tool])).toBe(true);
    expect(await active(tool)).toBe(KNOWN_GOOD[tool]);
  });

  it.each([
    ['a nightly of the same day', '2099.01.02.123456', true],
    ['a month with more digits', '2099.10.01', true],
    ['a nightly of the known good day', `${KNOWN_GOOD.ytdlp}.123456`, true],
    ['a year with fewer digits', '999.12.31', false],
    ['a name that is not a version', 'nightly', false],
  ])('judges %s', async (_label, version, kept) => {
    await activate('ytdlp', version);
    await ensureTools({}, ['ytdlp']);
    expect(await active('ytdlp')).toBe(kept ? version : KNOWN_GOOD.ytdlp);
  });

  it('lets a pin win over a newer version', async () => {
    await activate('ytdlp', '2099.01.02');
    await ensureTools({ ytdlp: '2025.01.01' }, ['ytdlp']);
    expect(await active('ytdlp')).toBe('2025.01.01');
  });

  it('without its pin, moves an older version forward and keeps a newer one', async () => {
    await ensureTools({ ytdlp: '2025.01.01' }, ['ytdlp']);
    await ensureTools({}, ['ytdlp']);
    expect(await active('ytdlp')).toBe(KNOWN_GOOD.ytdlp);
    await ensureTools({ ytdlp: '2099.01.02' }, ['ytdlp']);
    await ensureTools({}, ['ytdlp']);
    expect(await active('ytdlp')).toBe('2099.01.02');
  });

  it('leaves the active version alone, and asks GitHub for nothing, when it is kept', async () => {
    // Not as text, where 1.56.10 sorts before 1.56.5.
    await activate('td', '1.56.10');
    expect(await ensureTools({}, ['td'])).toBe(false);
    expect(await active('td')).toBe('1.56.10');
    expect(fetch).not.toHaveBeenCalled();
  });
});
