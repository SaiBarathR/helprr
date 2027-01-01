import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  count: vi.fn(),
  users: vi.fn(),
  connections: vi.fn(),
  channels: vi.fn(),
  none: vi.fn(async () => []),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    user: { count: mocks.count, findMany: mocks.users },
    serviceConnection: { findMany: mocks.connections },
    notificationChannel: { findMany: mocks.channels },
    twitchUserLink: { findMany: mocks.none },
    archiveSettings: { findMany: mocks.none },
    youtubeSettings: { findMany: mocks.none },
  },
}));

import { checkGeneratedSecretsAtStartup, checkStoredSecretsAtStartup, secretsStatus } from '@/lib/generated-secrets';
import { encryptTwitchToken } from '@/lib/twitch/token-cipher';

const NOW = Date.UTC(2026, 10, 4, 12);
const createdAt = (msAgo: number) => String(Math.floor((NOW - msAgo) / 1000));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe('checkGeneratedSecretsAtStartup', () => {
  it('warns when users are older than a freshly generated secret (the volume was lost)', async () => {
    vi.stubEnv('HELPRR_JWT_SECRET_SOURCE', 'generated');
    vi.stubEnv('HELPRR_JWT_SECRET_CREATED_AT', createdAt(60_000));
    mocks.count.mockResolvedValue(3);
    await checkGeneratedSecretsAtStartup(NOW);
    expect(secretsStatus().lostSecret).toBe(true);
    expect(mocks.count).toHaveBeenCalledWith({ where: { createdAt: { lt: new Date(Number(createdAt(60_000)) * 1000) } } });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('restore the volume from a backup'));
  });

  it('stays quiet on a fresh install, whose users come after the secret', async () => {
    vi.stubEnv('HELPRR_JWT_SECRET_SOURCE', 'generated');
    vi.stubEnv('HELPRR_JWT_SECRET_CREATED_AT', createdAt(60_000));
    mocks.count.mockResolvedValue(0);
    await checkGeneratedSecretsAtStartup(NOW);
    expect(secretsStatus().lostSecret).toBe(false);
  });

  it('stops saying it two weeks after the secret was made', async () => {
    vi.stubEnv('HELPRR_JWT_SECRET_SOURCE', 'generated');
    vi.stubEnv('HELPRR_JWT_SECRET_CREATED_AT', createdAt(15 * 24 * 3600 * 1000));
    await checkGeneratedSecretsAtStartup(NOW);
    expect(mocks.count).not.toHaveBeenCalled();
    expect(secretsStatus().lostSecret).toBe(false);
  });

  it('has nothing to say for a secret from .env', async () => {
    vi.stubEnv('JWT_SECRET', 'x'.repeat(40));
    await checkGeneratedSecretsAtStartup(NOW);
    expect(mocks.count).not.toHaveBeenCalled();
  });
});

describe('checkStoredSecretsAtStartup', () => {
  const OLD_SECRET = 'old-secret-that-made-the-data-0123456789';
  const NEW_SECRET = 'new-secret-put-in-the-env-file-0123456789';
  const madeWith = (secret: string, value: string) => {
    vi.stubEnv('JWT_SECRET', secret);
    return encryptTwitchToken(value);
  };
  /** A start with this secret in .env. */
  const start = async (secret: string) => {
    vi.stubEnv('JWT_SECRET', secret);
    vi.stubEnv('HELPRR_JWT_SECRET_SOURCE', '');
    await checkGeneratedSecretsAtStartup(NOW);
    await checkStoredSecretsAtStartup();
    return secretsStatus().lostSecret;
  };

  beforeEach(() => {
    mocks.users.mockResolvedValue([]);
    mocks.connections.mockResolvedValue([]);
    mocks.channels.mockResolvedValue([]);
  });

  it('warns when .env has another secret, and stops once the old one is back', async () => {
    const stored = madeWith(OLD_SECRET, 'the-stored-token');
    mocks.users.mockResolvedValue([{ jellyfinToken: stored, totpSecret: null }]);
    mocks.channels.mockResolvedValue([{ secrets: madeWith(OLD_SECRET, '{}') }]);
    expect(await start(NEW_SECRET)).toBe(true);
    expect(console.warn).toHaveBeenCalledOnce();
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(logged).toContain('put the old JWT_SECRET back in .env');
    for (const secret of [OLD_SECRET, NEW_SECRET, 'the-stored-token', stored.slice(7, 27)]) expect(logged).not.toContain(secret);
    expect(await start(OLD_SECRET)).toBe(false);
  });

  it('takes one damaged value for what it is while another can be read', async () => {
    mocks.users.mockResolvedValue([{ jellyfinToken: 'enc:v1:damaged', totpSecret: madeWith(OLD_SECRET, 'totp') }]);
    expect(await start(OLD_SECRET)).toBe(false);
  });

  it('says nothing with no encrypted value, or only older plain ones', async () => {
    expect(await start(NEW_SECRET)).toBe(false);
    mocks.connections.mockResolvedValue([{ type: 'YOUTUBE', apiKey: 'plain-key', accessToken: null }]);
    expect(await start(NEW_SECRET)).toBe(false);
  });

  it('still warns after someone signed in with Jellyfin again under the new secret', async () => {
    mocks.users.mockResolvedValue([{ jellyfinToken: madeWith(NEW_SECRET, 'new-token'), totpSecret: madeWith(OLD_SECRET, 'totp') }]);
    mocks.channels.mockResolvedValue([{ secrets: madeWith(OLD_SECRET, '{}') }]);
    expect(await start(NEW_SECRET)).toBe(true);
  });

  it('does not take one failing value for a changed secret while Jellyfin tokens can be read', async () => {
    mocks.users.mockResolvedValue([{ jellyfinToken: madeWith(OLD_SECRET, 'token'), totpSecret: 'enc:v1:damaged' }]);
    expect(await start(OLD_SECRET)).toBe(false);
  });

  it('says nothing for an AniList token a settings import brought from another Helprr', async () => {
    mocks.connections.mockResolvedValue([{ type: 'ANILIST', apiKey: 'client-secret', accessToken: madeWith(OLD_SECRET, 'token') }]);
    expect(await start(NEW_SECRET)).toBe(false);
  });

  it("does not ask for Twitch's app token, which renews itself under the new secret", async () => {
    await start(NEW_SECRET);
    expect(mocks.connections).toHaveBeenCalledWith(expect.objectContaining({ where: { type: { in: ['YOUTUBE', 'ANILIST'] } } }));
  });

  it('does not warn when the database fails', async () => {
    mocks.users.mockRejectedValue(new Error('database away'));
    await expect(start(NEW_SECRET)).rejects.toThrow('database away');
    expect(secretsStatus().lostSecret).toBe(false);
  });
});

describe('secretsStatus', () => {
  it('names the source of each, never the value', () => {
    vi.stubEnv('JWT_SECRET', 'secret-value-that-must-not-appear');
    vi.stubEnv('HELPRR_JWT_SECRET_SOURCE', 'generated');
    vi.stubEnv('HELPRR_VAPID_SOURCE', '');
    vi.stubEnv('VAPID_PUBLIC_KEY', 'pub');
    vi.stubEnv('VAPID_PRIVATE_KEY', 'priv');
    const status = secretsStatus();
    expect(status).toMatchObject({ sessionSecret: 'generated', pushKeys: 'env' });
    expect(JSON.stringify(status)).not.toContain('secret-value');
  });

  it('says when push keys are missing', () => {
    vi.stubEnv('VAPID_PUBLIC_KEY', '');
    vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', '');
    vi.stubEnv('VAPID_PRIVATE_KEY', '');
    vi.stubEnv('HELPRR_VAPID_SOURCE', '');
    expect(secretsStatus().pushKeys).toBe('missing');
  });
});
