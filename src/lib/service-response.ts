/**
 * Thrown when an address answers, but not with the service's API: a web page,
 * a login screen reached through a redirect, or anything else that is not the
 * JSON the API returns. Sonarr, for one, answers any unknown path such as
 * `/settings/general/api/v3/system/status` with its web page and HTTP 200.
 */
export class NotServiceApiError extends Error {
  constructor() {
    super('The address did not answer like the service API');
    this.name = 'NotServiceApiError';
  }
}

/** The version a real API reports: a short token, never a page or an object. */
export function expectServiceVersion(value: unknown): string {
  if (typeof value === 'string') {
    const version = value.trim();
    if (version && version.length <= 64 && !/[<>\s]/.test(version)) return version;
  }
  throw new NotServiceApiError();
}

/** Another of the *arr apps answered: Sonarr and Radarr share an API version, and so do Lidarr and Prowlarr. */
export class OtherArrAppError extends Error {
  constructor(readonly appName: string) {
    super(`The address answered as ${appName}`);
    this.name = 'OtherArrAppError';
  }
}

const ARR_APPS = ['Sonarr', 'Radarr', 'Lidarr', 'Prowlarr'] as const;

/**
 * The version of the *arr app that was asked for. Only the name of one of the
 * others is refused: a fork may report a name of its own.
 */
export function expectArrVersion(app: (typeof ARR_APPS)[number], status: { version?: unknown; appName?: unknown } | null | undefined): string {
  const version = expectServiceVersion(status?.version);
  const other = ARR_APPS.find((name) => name === status?.appName);
  if (other && other !== app) throw new OtherArrAppError(other);
  return version;
}
