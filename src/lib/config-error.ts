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

/** An instance id that is not (or no longer) connected here. Retrying cannot help: its routes answer 404. */
export class InstanceNotFoundError extends Error {
  constructor(type: string, instanceId: string) {
    super(`No ${type} instance found for id "${instanceId}".`);
    this.name = 'InstanceNotFoundError';
  }
}

/** What a page says when TMDB has no connection. Only an admin can open the settings. */
export function tmdbMissingMessage(isAdmin: boolean): string {
  return isAdmin ? 'TMDB is not connected. Add it in Settings.' : 'TMDB is not connected. Ask an admin to add it.';
}
