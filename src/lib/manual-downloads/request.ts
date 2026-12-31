import { maySeeArrService } from '@/lib/arr-visibility';
import type { Capability } from '@/lib/capabilities';
import { can, type PermissionUser } from '@/lib/permissions';
import { MAX_TORRENT_BYTES, parseMagnet, parseTorrentFile, ReleaseSourceError, type ReleaseSource } from './release-source';
import type { AddOptions, ManualDownloadService, PreflightInput } from './preflight';
import type { FallbackInput, FileDecision } from './fallback';

/**
 * Reading a manual-download request from the browser: multipart form data with
 * a `request` JSON field, and a `torrent` file field for a .torrent upload.
 * Everything is checked here; nothing from the browser is passed on unchecked.
 */

export class ManualDownloadRequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'ManualDownloadRequestError';
  }
}

/** The account may not make this request. */
export class ManualDownloadForbiddenError extends Error {
  constructor(message = 'Forbidden') {
    super(message);
    this.name = 'ManualDownloadForbiddenError';
  }
}

export interface ManualDownloadRequestOptions {
  /**
   * Checks what was asked before the release is read (a Prowlarr release is
   * fetched from Prowlarr); throws ManualDownloadForbiddenError to refuse.
   */
  authorize?: (request: { service: ManualDownloadService; monitorTarget: boolean; prowlarr: boolean }) => void;
  /** Reads a Prowlarr search result by its release token; without it (or `authorize`) one is refused. */
  prowlarrSource?: (token: string) => Promise<ReleaseSource>;
  /** The send needs its idempotency key; refused before a Prowlarr release is fetched. */
  requireClientRequestId?: boolean;
}

/** What each service's manual download needs on top of torrents.add and activity.manage. */
export const SERVICE_ADD_CAPABILITY: Record<ManualDownloadService, Capability> = {
  RADARR: 'movies.add',
  SONARR: 'series.add',
};

/** Whether the user may send a download to this service: a library they may see and add to. */
export function maySendManualDownload(user: PermissionUser, service: ManualDownloadService): boolean {
  return can(user, SERVICE_ADD_CAPABILITY[service]) && maySeeArrService(user, service);
}

/** Monitoring an existing title (and its episodes) so Arr accepts the release. */
export const SERVICE_MONITOR_CAPABILITY: Record<ManualDownloadService, Capability> = {
  RADARR: 'movies.editMonitoring',
  SONARR: 'series.editMonitoring',
};

const positiveInt = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

function readAdd(service: ManualDownloadService, value: unknown): AddOptions | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object') throw new ManualDownloadRequestError('Invalid add options.');
  const add = value as Record<string, unknown>;
  if (!positiveInt(add.qualityProfileId)) throw new ManualDownloadRequestError('Choose a quality profile.');
  if (typeof add.rootFolderPath !== 'string' || !add.rootFolderPath.trim()) throw new ManualDownloadRequestError('Choose a root folder.');
  const tags = add.tags ?? [];
  if (!Array.isArray(tags) || !tags.every(positiveInt)) throw new ManualDownloadRequestError('Invalid tags.');
  const options: AddOptions = { qualityProfileId: add.qualityProfileId, rootFolderPath: add.rootFolderPath, tags: tags as number[] };
  if (service === 'RADARR') {
    const availability = add.minimumAvailability ?? 'released';
    if (availability !== 'announced' && availability !== 'inCinemas' && availability !== 'released') throw new ManualDownloadRequestError('Invalid minimum availability.');
    options.minimumAvailability = availability;
  } else {
    const seriesType = add.seriesType ?? 'standard';
    if (seriesType !== 'standard' && seriesType !== 'daily' && seriesType !== 'anime') throw new ManualDownloadRequestError('Invalid series type.');
    options.seriesType = seriesType;
    options.seasonFolder = add.seasonFolder !== false;
  }
  return options;
}

export interface ManualDownloadRequest {
  input: PreflightInput;
  /** The submitting client's idempotency key (create only). */
  clientRequestId?: string;
}

export async function readManualDownloadRequest(form: FormData, options: ManualDownloadRequestOptions = {}): Promise<ManualDownloadRequest> {
  const raw = form.get('request');
  if (typeof raw !== 'string') throw new ManualDownloadRequestError('Missing request.');
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new ManualDownloadRequestError('Invalid request.');
  }
  const service = body.service;
  if (service !== 'RADARR' && service !== 'SONARR') throw new ManualDownloadRequestError('Choose Radarr or Sonarr.');
  if (typeof body.instanceId !== 'string' || !body.instanceId) throw new ManualDownloadRequestError('Choose an instance.');
  if (!positiveInt(body.externalId)) throw new ManualDownloadRequestError('Choose a title.');
  if (body.downloadClientId !== undefined && !positiveInt(body.downloadClientId)) throw new ManualDownloadRequestError('Invalid download client.');
  if (body.releaseTitle !== undefined && typeof body.releaseTitle !== 'string') throw new ManualDownloadRequestError('Invalid release name.');
  if (body.clientRequestId !== undefined && (typeof body.clientRequestId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(body.clientRequestId))) {
    throw new ManualDownloadRequestError('Invalid request id.');
  }
  // A Prowlarr search result: its token stands for the release, which only the server holds.
  const prowlarrRelease = body.prowlarrRelease;
  if (prowlarrRelease !== undefined && (typeof prowlarrRelease !== 'string' || !prowlarrRelease || prowlarrRelease.length > 64)) {
    throw new ManualDownloadRequestError('Invalid release.');
  }
  if (options.requireClientRequestId && body.clientRequestId === undefined) throw new ManualDownloadRequestError('Missing request id.');
  // Checked before the source is read too: a Prowlarr release is fetched from Prowlarr.
  const add = readAdd(service, body.add);
  options.authorize?.({ service, monitorTarget: body.monitorTarget === true, prowlarr: prowlarrRelease !== undefined });

  let source: ReleaseSource;
  try {
    const torrent = form.get('torrent');
    if (typeof prowlarrRelease === 'string') {
      // Only the token is read: a link or file sent beside it is ignored.
      if (!options.prowlarrSource || !options.authorize) throw new ManualDownloadRequestError('Invalid release.');
      source = await options.prowlarrSource(prowlarrRelease);
    } else if (torrent instanceof File) {
      if (torrent.size > MAX_TORRENT_BYTES) throw new ReleaseSourceError('That .torrent file is too large.');
      source = parseTorrentFile(Buffer.from(await torrent.arrayBuffer()));
    } else if (typeof body.magnetUrl === 'string') {
      source = parseMagnet(body.magnetUrl);
    } else {
      throw new ManualDownloadRequestError('Paste a magnet link or choose a .torrent file.');
    }
  } catch (error) {
    if (error instanceof ReleaseSourceError) throw new ManualDownloadRequestError(error.message);
    throw error;
  }

  return {
    input: {
      service,
      instanceId: body.instanceId,
      externalId: body.externalId as number,
      source,
      releaseTitle: typeof body.releaseTitle === 'string' ? body.releaseTitle : source.name,
      downloadClientId: body.downloadClientId as number | undefined,
      add,
      monitorTarget: body.monitorTarget === true,
    },
    clientRequestId: body.clientRequestId as string | undefined,
  };
}

export interface FallbackRequest {
  input: FallbackInput;
  clientRequestId?: string;
}

/** The advanced fallback: a JSON body naming a torrent already in qBittorrent and the files to download. */
export function readFallbackRequest(body: unknown): FallbackRequest {
  if (!body || typeof body !== 'object') throw new ManualDownloadRequestError('Invalid request.');
  const value = body as Record<string, unknown>;
  const service = value.service;
  if (service !== 'RADARR' && service !== 'SONARR') throw new ManualDownloadRequestError('Choose Radarr or Sonarr.');
  if (typeof value.instanceId !== 'string' || !value.instanceId) throw new ManualDownloadRequestError('Choose an instance.');
  if (!positiveInt(value.externalId)) throw new ManualDownloadRequestError('Choose a title.');
  if (typeof value.infoHash !== 'string' || !/^[0-9a-fA-F]{40}$/.test(value.infoHash)) throw new ManualDownloadRequestError('Invalid torrent.');
  const indexes = value.selectedFileIndexes;
  if (!Array.isArray(indexes) || indexes.length > 10_000 || !indexes.every((index) => Number.isSafeInteger(index) && index >= 0)) {
    throw new ManualDownloadRequestError('Invalid file choice.');
  }
  if (value.source !== undefined && value.source !== 'MAGNET' && value.source !== 'TORRENT_FILE') throw new ManualDownloadRequestError('Invalid source.');
  if (value.clientRequestId !== undefined && (typeof value.clientRequestId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(value.clientRequestId))) {
    throw new ManualDownloadRequestError('Invalid request id.');
  }
  return {
    input: {
      service,
      instanceId: value.instanceId,
      externalId: value.externalId,
      infoHash: value.infoHash.toUpperCase(),
      selectedFileIndexes: [...new Set(indexes as number[])],
      source: (value.source as 'MAGNET' | 'TORRENT_FILE' | undefined) ?? 'MAGNET',
      add: readAdd(service, value.add),
    },
    clientRequestId: value.clientRequestId as string | undefined,
  };
}

/** Per-file decisions for a fallback import. */
export function readFileDecisions(body: unknown): FileDecision[] {
  const files = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(files) || files.length === 0 || files.length > 10_000) throw new ManualDownloadRequestError('Invalid file decisions.');
  return files.map((entry) => {
    const file = entry as Record<string, unknown>;
    if (typeof file.fileId !== 'string' || !file.fileId) throw new ManualDownloadRequestError('Invalid file decisions.');
    if (file.decision !== 'IMPORT' && file.decision !== 'IGNORE') throw new ManualDownloadRequestError('Invalid file decisions.');
    const episodeIds = file.episodeIds ?? [];
    if (!Array.isArray(episodeIds) || episodeIds.length > 1_000 || !episodeIds.every(positiveInt)) throw new ManualDownloadRequestError('Invalid episodes.');
    return { fileId: file.fileId, decision: file.decision, episodeIds: episodeIds as number[] };
  });
}
