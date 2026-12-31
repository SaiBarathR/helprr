/**
 * Intentional, user-facing configuration guidance ("X is not configured.
 * Please add a connection in Settings."). upstreamErrorResponse passes these
 * messages through to the client verbatim, so only throw this for messages
 * that contain no upstream/internal detail. Lives in its own module so both
 * service clients and the API error helper can import it without cycles.
 */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

/** TMDB has no connection yet: its routes answer 409, which nothing retries, not a server error. */
export class TmdbNotConfiguredError extends ConfigurationError {
  constructor() {
    super('TMDB is not configured. Please add a TMDB connection in Settings.');
    this.name = 'TmdbNotConfiguredError';
  }
}

/** What a page says then. Only an admin can open the settings. */
export function tmdbMissingMessage(isAdmin: boolean): string {
  return isAdmin ? 'TMDB is not connected. Add it in Settings.' : 'TMDB is not connected. Ask an admin to add it.';
}
