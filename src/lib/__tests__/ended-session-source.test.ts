import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The browser goes to Login on a 401 that sessionEndedResponse made and on no
// other, from any fetch (watchForEndedSession). A new request needs nothing for
// that, but a new route could forget the mark, and a request that is not a fetch
// would go past it. Both are found here.

const ROOT = process.cwd();

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .map((name) => join(dir, name))
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$|__tests__/.test(path));
}

const code = (path: string) => readFileSync(join(ROOT, path), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');

/** Every 401 written by hand, which must not send a signed-in person to Login, and what it says instead. */
const OTHER_401S: Record<string, [count: number, meaning: string]> = {
  'src/proxy.ts': [2, 'an API token sent to another path, or a status API path without a token'],
  'src/lib/api-tokens.ts': [1, 'the API token itself is not good'],
  'src/app/api/auth/login/route.ts': [2, 'wrong name or password'],
  'src/app/api/auth/login/totp/route.ts': [2, 'wrong code, or the code step ran out'],
  'src/app/api/auth/jellyfin/route.ts': [1, 'wrong Jellyfin password at sign-in'],
  'src/app/api/auth/trusted/route.ts': [2, 'the request did not come through the sign-in proxy'],
  'src/app/api/account/jellyfin/link/route.ts': [1, 'wrong Jellyfin password while linking'],
};

describe('ended session', () => {
  const server = ['src/proxy.ts', ...sources('src/app/api'), ...sources('src/lib')];

  it('every other 401 is known', () => {
    const found: Record<string, number> = {};
    for (const path of server) {
      if (path === 'src/lib/server/session-ended-response.ts') continue;
      // Any 401 but one a status is compared with, or the browser's own error for one.
      const count = code(path).match(/(?<![=!]== |ApiError\(|→ |\(\?:)\b401\b/g)?.length ?? 0;
      if (count > 0) found[path] = count;
    }
    // A missing session: answer with sessionEndedResponse(). Anything else: use 403,
    // 409 or 502, or add the route above with what its 401 means.
    expect(found).toEqual(Object.fromEntries(Object.entries(OTHER_401S).map(([path, [count]]) => [path, count])));
  });

  it("no route passes an app's own 401 on", () => {
    const passedOn = server.filter((path) => path.startsWith('src/app/api/'))
      .filter((path) => /status: ([\w.?!]*\bresponse[?!]?\.status|upstream\.status|responseStatus)\b(?! === 401 \?)/.test(code(path)));
    // The player's proxy turns Jellyfin's 401 into its own answer before it passes a status on.
    expect(passedOn).toEqual(['src/app/api/jellyfin/media/[...path]/route.ts']);
  });

  it('no page asks the server by anything but fetch', () => {
    const others = [...sources('src/app/(app)'), ...sources('src/components'), ...sources('src/lib/hooks'), ...sources('src/hooks')]
      .filter((path) => /new XMLHttpRequest|new EventSource|\baxios[.(]|<a\b[^>]*href=\W{0,3}\/api\//.test(code(path)));
    expect(others).toEqual([]);
  });
});
