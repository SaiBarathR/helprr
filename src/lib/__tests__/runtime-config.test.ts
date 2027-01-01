import { describe, expect, it, vi } from 'vitest';
import {
  StartupConfigurationError,
  getValidatedJwtSecret,
  invalidImageTuningVariables,
  isKnownPlaceholderSecret,
  validateRuntimeConfig,
} from '@/lib/runtime-config';
import { validateRuntimeConfigOrExit } from '@/lib/startup-config';

const VALID_ENV = {
  DATABASE_URL: 'postgresql://helprr:actual-db-secret@db.internal:5432/helprr',
  REDIS_URL: 'redis://redis.internal:6379',
  REDIS_PASSWORD: 'actual-redis-secret',
  JWT_SECRET: 'a-valid-session-secret-that-is-longer-than-32-characters',
  APP_PASSWORD: 'actual-bootstrap-password',
};

function configurationError(env: Record<string, string | undefined>): StartupConfigurationError {
  try {
    validateRuntimeConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(StartupConfigurationError);
    return error as StartupConfigurationError;
  }
  throw new Error('Expected startup configuration validation to fail');
}

describe('runtime startup configuration', () => {
  it('accepts valid required configuration with APP_PASSWORD omitted', () => {
    const env: Record<string, string | undefined> = { ...VALID_ENV };
    delete env.APP_PASSWORD;
    expect(() => validateRuntimeConfig(env)).not.toThrow();
  });

  it('warns and falls back for invalid image tuning without making boot fatal', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = {
      ...VALID_ENV,
      IMAGE_CACHE_MAX_ENTRIES: '-1',
      IMAGE_PROCESSING_QUEUE_WAIT_MS: 'secretly-invalid',
      IMAGE_FETCH_RATE_BURST: '600',
    };

    expect(invalidImageTuningVariables(env)).toEqual([
      'IMAGE_CACHE_MAX_ENTRIES',
      'IMAGE_PROCESSING_QUEUE_WAIT_MS',
    ]);
    expect(() => validateRuntimeConfig(env)).not.toThrow();
    expect(warning).toHaveBeenCalledTimes(2);
    expect(warning.mock.calls.flat().join(' ')).not.toContain('secretly-invalid');
    warning.mockRestore();
  });

  it('warns, without the value or its length, when the database or Redis password is short', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Built at run time so no credential-shaped URL appears in the source.
    const shortDbUrl = ['postgresql://helprr:short-db', 'db.internal:5432/helprr'].join('@');

    expect(() => validateRuntimeConfig({
      ...VALID_ENV,
      DATABASE_URL: shortDbUrl,
      REDIS_PASSWORD: 'short-redis',
    })).not.toThrow();

    const logged = warning.mock.calls.flat().join('\n');
    warning.mockRestore();
    expect(logged).toContain('DATABASE_URL has no password or one shorter than 16 characters');
    expect(logged).toContain('REDIS_PASSWORD is shorter than 16 characters');
    expect(logged).not.toContain('short-db');
    expect(logged).not.toContain('short-redis');
    expect(logged).not.toMatch(/\b(8|11)\b/);
  });

  it('warns about a database URL with no password', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    validateRuntimeConfig({ ...VALID_ENV, DATABASE_URL: 'postgresql://db.internal:5432/helprr' });
    expect(warning.mock.calls.flat().join('\n')).toContain('DATABASE_URL has no password');
    warning.mockRestore();
  });

  it('counts decoded characters, not encoded bytes or UTF-16 units', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Fifteen characters whose percent-encoded form is far longer than 16.
    const fifteen = 'pässwörd-fünfze';
    const dbUrl = [`postgresql://helprr:${encodeURIComponent(fifteen)}`, 'db.internal:5432/helprr'].join('@');
    // Eight emoji: 16 UTF-16 units but 8 characters.
    validateRuntimeConfig({ ...VALID_ENV, DATABASE_URL: dbUrl, REDIS_PASSWORD: '🔑'.repeat(8) });
    const logged = warning.mock.calls.flat().join('\n');
    warning.mockRestore();
    expect(logged).toContain('DATABASE_URL has no password or one shorter than 16 characters');
    expect(logged).toContain('REDIS_PASSWORD is shorter than 16 characters');
  });

  it('reports a short placeholder password once, as the startup error', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => validateRuntimeConfig({ ...VALID_ENV, REDIS_PASSWORD: 'changeme' })).toThrow(StartupConfigurationError);
    expect(warning).not.toHaveBeenCalled();
    warning.mockRestore();
  });

  it('stays quiet for 16-character or longer passwords, counted in characters', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Sixteen characters, more than sixteen UTF-8 bytes once percent-encoded.
    const sixteen = 'pässwörd-sixteen'.slice(0, 16);
    const dbUrl = [`postgresql://helprr:${encodeURIComponent(sixteen)}`, 'db.internal:5432/helprr'].join('@');
    validateRuntimeConfig({ ...VALID_ENV, DATABASE_URL: dbUrl, REDIS_PASSWORD: sixteen });
    expect(warning).not.toHaveBeenCalled();
    warning.mockRestore();
  });

  it('uses the documented fallback rather than a numeric prefix from invalid tuning', async () => {
    const previous = process.env.IMAGE_CACHE_MAX_ENTRIES;
    process.env.IMAGE_CACHE_MAX_ENTRIES = '123-invalid';
    vi.resetModules();
    try {
      const config = await import('@/lib/cache/config');
      expect(config.IMAGE_CACHE_MAX_ENTRIES).toBe(32_000);
    } finally {
      if (previous === undefined) delete process.env.IMAGE_CACHE_MAX_ENTRIES;
      else process.env.IMAGE_CACHE_MAX_ENTRIES = previous;
      vi.resetModules();
    }
  });

  it('reports every missing required runtime variable in one error', () => {
    const error = configurationError({});
    expect(error.issues.map((issue) => issue.variable)).toEqual([
      'DATABASE_URL',
      'REDIS_URL',
      'REDIS_PASSWORD',
      'JWT_SECRET',
    ]);
    expect(error.message).toContain('Invalid startup configuration:');
  });

  it('validates PostgreSQL and Redis URL schemes', () => {
    const error = configurationError({
      ...VALID_ENV,
      DATABASE_URL: 'mysql://helprr:private-db-value@db.internal/helprr',
      REDIS_URL: 'https://redis.internal:6379',
    });
    expect(error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ variable: 'DATABASE_URL' }),
        expect.objectContaining({ variable: 'REDIS_URL' }),
      ]),
    );
  });

  it.each([
    ['DATABASE_URL', { DATABASE_URL: 'postgresql://helprr:change-me-postgres@db.internal/helprr' }],
    ['REDIS_PASSWORD', { REDIS_PASSWORD: 'change-me-dev-redis' }],
    ['JWT_SECRET', { JWT_SECRET: 'change-me-to-a-32+-char-random-value' }],
    ['APP_PASSWORD', { APP_PASSWORD: 'change-me-dev-admin-password' }],
  ])('rejects the shipped %s placeholder', (variable, override) => {
    const error = configurationError({ ...VALID_ENV, ...override });
    expect(error.issues).toContainEqual(expect.objectContaining({ variable }));
  });

  it('says that an existing database needs its new password too', () => {
    const error = configurationError({ ...VALID_ENV, DATABASE_URL: 'postgresql://helprr:change-me-postgres@db.internal/helprr' });
    const message = error.issues.find((issue) => issue.variable === 'DATABASE_URL')?.message;
    expect(message).toContain('keeps its old password until you change it there too');
    expect(message).toContain('/troubleshooting/#helprr-restarts-again-and-again-after-an-update');
  });

  it.each([
    'password-add-here',
    'use-a-long-unique-password',
    'use-a-different-long-unique-password',
    'choose-the-first-admin-password',
    'paste-the-32-or-more-character-value-generated-above',
    'replace-me-with-a-secret',
  ])('recognizes the documented placeholder %s', (value) => {
    expect(isKnownPlaceholderSecret(value)).toBe(true);
  });

  it('requires APP_PASSWORD only while an explicit bootstrap-admin reset is requested', () => {
    const env: Record<string, string | undefined> = { ...VALID_ENV };
    delete env.APP_PASSWORD;
    const error = configurationError({
      ...env,
      HELPRR_ADMIN_PASSWORD_RESET: 'true',
    });
    expect(error.issues).toContainEqual({
      variable: 'APP_PASSWORD',
      message: 'is required while HELPRR_ADMIN_PASSWORD_RESET=true',
    });
  });

  it('requires a strong APP_PASSWORD for reset while tolerating an unused legacy value', () => {
    expect(() =>
      validateRuntimeConfig({ ...VALID_ENV, APP_PASSWORD: 'legacy-short' }),
    ).not.toThrow();

    const error = configurationError({
      ...VALID_ENV,
      APP_PASSWORD: 'short-reset',
      HELPRR_ADMIN_PASSWORD_RESET: 'true',
    });
    expect(error.issues).toContainEqual({
      variable: 'APP_PASSWORD',
      message: 'must be at least 15 characters',
    });
    expect(error.message).not.toContain('short-reset');
  });

  it('never includes supplied URLs, passwords, or secrets in validation errors', () => {
    const sensitiveValues = [
      'mysql://helprr:private-db-value@db.internal/helprr',
      'https://redis-user:private-redis-url-value@redis.internal',
      'change-me-private-redis-password',
      'short-private-jwt',
      'change-me-private-admin-password',
    ];
    const error = configurationError({
      DATABASE_URL: sensitiveValues[0],
      REDIS_URL: sensitiveValues[1],
      REDIS_PASSWORD: sensitiveValues[2],
      JWT_SECRET: sensitiveValues[3],
      APP_PASSWORD: sensitiveValues[4],
    });
    for (const value of sensitiveValues) expect(error.message).not.toContain(value);
    expect(error.message).toContain('Secret values are intentionally omitted.');
  });

  it('shares placeholder-safe JWT validation with auth and proxy callers', () => {
    expect(getValidatedJwtSecret(VALID_ENV.JWT_SECRET)).toBe(VALID_ENV.JWT_SECRET);
    expect(() => getValidatedJwtSecret('change-me-to-a-32+-char-random-value')).toThrow(
      StartupConfigurationError,
    );
    expect(() => getValidatedJwtSecret('too-short')).toThrow('must be at least 32 characters');
  });

  it('logs one redacted message and exits when startup configuration is invalid', () => {
    const sensitivePlaceholder = 'change-me-private-runtime-secret';
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit:${code}`);
    });

    expect(() =>
      validateRuntimeConfigOrExit({
        ...VALID_ENV,
        REDIS_PASSWORD: sensitivePlaceholder,
      }),
    ).toThrow('process.exit:1');
    expect(consoleError).toHaveBeenCalledOnce();
    expect(consoleError.mock.calls[0]?.[0]).toContain('REDIS_PASSWORD');
    expect(consoleError.mock.calls[0]?.[0]).not.toContain(sensitivePlaceholder);

    exit.mockRestore();
    consoleError.mockRestore();
  });
});
