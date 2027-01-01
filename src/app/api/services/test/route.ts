import { isDeepStrictEqual } from 'node:util';
import { NextRequest, NextResponse } from 'next/server';
import { SonarrClient } from '@/lib/sonarr-client';
import { RadarrClient } from '@/lib/radarr-client';
import { LidarrClient } from '@/lib/lidarr-client';
import { QBittorrentClient, QBittorrentLoginError } from '@/lib/qbittorrent-client';
import { ProwlarrClient } from '@/lib/prowlarr-client';
import { JellyfinClient } from '@/lib/jellyfin-client';
import { TmdbClient } from '@/lib/tmdb-client';
import { SeerrClient } from '@/lib/seerr-client';
import { requireUserCapability } from '@/lib/auth';
import {
  customHeadersEnabled,
  isNonEmptyString,
  isServiceType,
  parseCustomHeaders,
  REENTER_SECRET_MESSAGE,
  resolveApiKeyForService,
  resolveCustomHeadersForService,
} from '@/lib/service-connection-secrets';
import type { ServiceType } from '@prisma/client';
import { withApiLogging } from '@/lib/api-logger';
import { isRefusedRedirect, REDIRECT_REFUSED_MESSAGE } from '@/lib/redirect-guard';
import { expectArrVersion, expectServiceVersion, NotServiceApiError, OtherArrAppError } from '@/lib/service-response';
import { findServiceByType } from '@/lib/settings/service-config';
import { connectionFailure, currentHintContext } from '@/lib/connection-hints';
import type { TroubleshootingSection } from '@/lib/docs-links';
import { isKeyRefusal, rememberKeyAnswer, type AskedConnection } from '@/lib/key-answers';
import { normalizeServiceUrl, withDefaultScheme } from '@/lib/service-url';
import { prisma } from '@/lib/db';
import { arrInstanceBackoff } from '@/lib/polling-cycle';

/** What to say when an address answers, but with a web page instead of the API. */
function notServiceApiMessage(type: ServiceType | null): string {
  if (type === 'TMDB') {
    return 'This address answered, but not like the TMDB API. Use https://api.themoviedb.org/3.';
  }
  const label = (type && findServiceByType(type)?.label) || 'the service';
  return `This address answered, but not like ${label}'s API. Remove anything after the port, `
    + `such as /settings/general, unless ${label} runs under a base path.`;
}

/**
 * A passing test of a saved Sonarr/Radarr/Lidarr connection, exactly as stored,
 * ends the polling skip it may be under after repeated failures. Best effort:
 * it never changes the test's result.
 */
async function endPollingSkip(
  type: ServiceType,
  instanceId: string | undefined,
  url: string,
  apiKey: string,
  headers: Record<string, string> | undefined,
) {
  if (!instanceId) return;
  try {
    const stored = await prisma.serviceConnection.findFirst({
      where: { id: instanceId, type },
      select: { url: true, apiKey: true, customHeaders: true },
    });
    const sameHeaders = !headers || isDeepStrictEqual(headers, parseCustomHeaders(stored?.customHeaders));
    if (stored && stored.apiKey === apiKey && sameHeaders && normalizeServiceUrl(stored.url) === normalizeServiceUrl(url)) {
      arrInstanceBackoff.clear(instanceId);
    }
  } catch (error) {
    console.error('Could not end the polling skip after a passing test:', (error as Error)?.message);
  }
}

/**
 * Handle POST requests to check connectivity and retrieve version information from supported services.
 *
 * Expects the request body to be JSON with fields: `type` (one of `"SONARR"|"RADARR"|"QBITTORRENT"|"PROWLARR"|"JELLYFIN"|"TMDB"`),
 * `url` (service base URL), `apiKey`, and optional `username` (used for qBittorrent).
 *
 * @param request - Incoming NextRequest whose JSON body contains the service check parameters
 * @returns An object with `success` boolean and, on success, `version` (string); on failure, `error` (string)
 */
async function postHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('settings.instances');
  if (!auth.ok) return auth.response;

  let attemptedType: ServiceType | null = null;
  let attemptedUrl = '';
  let asked: AskedConnection | null = null;

  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch (error) {
      if (error instanceof SyntaxError) {
        return NextResponse.json(
          { success: false, error: 'Invalid JSON' },
          { status: 400 }
        );
      }
      throw error;
    }

    if (!rawBody || typeof rawBody !== 'object') {
      return NextResponse.json(
        { success: false, error: 'Invalid request body' },
        { status: 400 }
      );
    }
    const body = rawBody as Record<string, unknown>;
    const typeValue = body.type;
    const urlValue = body.url;
    const apiKeyValue = body.apiKey;
    const usernameValue = body.username;

    if (!isNonEmptyString(typeValue) || !isNonEmptyString(urlValue) || !isNonEmptyString(apiKeyValue)) {
      return NextResponse.json(
        { success: false, error: 'type, url, and apiKey are required' },
        { status: 400 }
      );
    }

    if (!isServiceType(typeValue)) {
      return NextResponse.json(
        { success: false, error: 'Invalid service type' },
        { status: 400 }
      );
    }

    const type: ServiceType = typeValue;
    attemptedType = type;
    const url = withDefaultScheme(urlValue);
    attemptedUrl = url;
    const apiKey = apiKeyValue.trim();
    const username = typeof usernameValue === 'string'
      ? (usernameValue.trim() || undefined)
      : undefined;

    // Unmask against the instance being tested — the default instance's key
    // must not substitute for a sibling's (multi-instance Sonarr/Radarr/Lidarr).
    const instanceId = isNonEmptyString(body.instanceId) ? body.instanceId.trim() : undefined;
    const resolvedApiKey = await resolveApiKeyForService(type, apiKey, url, instanceId);
    // Test with the same headers a live request would carry, so a proxied
    // instance is validated as it actually runs.
    const customHeaders = customHeadersEnabled()
      ? await resolveCustomHeadersForService(type, parseCustomHeaders(body.customHeaders), url, instanceId)
      : undefined;
    // A mask stands for a stored secret, and this request would send it to a
    // URL other than the one it was stored for.
    if (resolvedApiKey === null || customHeaders === null) {
      return NextResponse.json({ success: false, error: REENTER_SECRET_MESSAGE }, { status: 400 });
    }
    const cleanUrl = url.replace(/\/+$/, '');

    asked = { type, url, apiKey: resolvedApiKey, username, headers: customHeaders };

    switch (type) {
      case 'SONARR': {
        const client = new SonarrClient(cleanUrl, resolvedApiKey, customHeaders);
        const status = await client.getSystemStatus();
        const version = expectArrVersion('Sonarr', status);
        await endPollingSkip(type, instanceId, url, resolvedApiKey, customHeaders);
        rememberKeyAnswer(asked, 'accepted');
        return NextResponse.json({
          success: true,
          version,
        });
      }

      case 'RADARR': {
        const client = new RadarrClient(cleanUrl, resolvedApiKey, customHeaders);
        const status = await client.getSystemStatus();
        const version = expectArrVersion('Radarr', status);
        await endPollingSkip(type, instanceId, url, resolvedApiKey, customHeaders);
        rememberKeyAnswer(asked, 'accepted');
        return NextResponse.json({
          success: true,
          version,
        });
      }

      case 'LIDARR': {
        const client = new LidarrClient(cleanUrl, resolvedApiKey, customHeaders);
        const status = await client.getSystemStatus();
        const version = expectArrVersion('Lidarr', status);
        await endPollingSkip(type, instanceId, url, resolvedApiKey, customHeaders);
        rememberKeyAnswer(asked, 'accepted');
        return NextResponse.json({
          success: true,
          version,
        });
      }

      case 'QBITTORRENT': {
        const client = new QBittorrentClient(cleanUrl, resolvedApiKey, username || 'admin', customHeaders);
        const version = expectServiceVersion(await client.getVersion());
        rememberKeyAnswer(asked, 'accepted');
        return NextResponse.json({
          success: true,
          version,
        });
      }

      case 'PROWLARR': {
        const client = new ProwlarrClient(cleanUrl, resolvedApiKey, customHeaders);
        const status = await client.getSystemStatus();
        rememberKeyAnswer(asked, 'accepted');
        return NextResponse.json({
          success: true,
          version: expectArrVersion('Prowlarr', status),
        });
      }

      case 'JELLYFIN': {
        const client = new JellyfinClient(cleanUrl, resolvedApiKey, '', customHeaders);
        const [sysInfo, user, hasAdminAccess] = await Promise.all([
          client.getSystemInfo(),
          client.resolveCurrentUser(resolvedApiKey),
          client.hasAdminAccess(),
        ]);
        const version = expectServiceVersion(sysInfo?.Version);

        if (!user || typeof user.Id !== 'string') {
          return NextResponse.json(
            {
              success: false,
              error: 'Unable to resolve Jellyfin user for this API key.',
            },
            { status: 400 }
          );
        }

        if (!hasAdminAccess) {
          return NextResponse.json(
            { success: false, error: 'Admin Jellyfin API key required' },
            { status: 403 }
          );
        }

        let users: Array<{ id: string; name: string }> = [];
        try {
          const jellyfinUsers = await client.getUsers();
          users = jellyfinUsers
            .filter((u) => !u.Policy?.IsHidden && !u.Policy?.IsDisabled)
            .map((u) => ({ id: u.Id, name: u.Name }))
            .sort((a, b) => a.name.localeCompare(b.name));
        } catch (error) {
          const status = (error as { response?: { status?: number } })?.response?.status;
          if (status !== 400 && status !== 401 && status !== 403 && status !== 404) {
            throw error;
          }
        }
        if (users.length === 0) {
          users = [{ id: user.Id, name: user.Name }];
        }

        rememberKeyAnswer(asked, 'accepted');
        return NextResponse.json({
          success: true,
          version,
          serverName: sysInfo.ServerName,
          userId: user.Id,
          users,
        });
      }

      case 'TMDB': {
        const client = new TmdbClient(cleanUrl, resolvedApiKey);
        await client.testAddress();
        rememberKeyAnswer(asked, 'accepted');
        return NextResponse.json({
          success: true,
          version: 'API reachable',
        });
      }

      case 'SEERR': {
        const client = new SeerrClient(cleanUrl, resolvedApiKey, customHeaders);
        const [me, status] = await Promise.all([client.verify(), client.getStatus()]);
        rememberKeyAnswer(asked, 'accepted');
        return NextResponse.json({
          success: true,
          version: expectServiceVersion(status?.version),
          userId: me.id,
          username: me.displayName ?? me.username ?? me.email ?? null,
        });
      }

      default:
        return NextResponse.json(
          { success: false, error: 'Invalid service type' },
          { status: 400 }
        );
    }
  } catch (error) {
    const message = (error as { message?: string })?.message;
    const code = (error as { code?: string | number })?.code;
    const responseStatus = (error as { response?: { status?: number } })?.response?.status;
    console.error('Service connection test failed:', {
      type: attemptedType,
      message,
      code,
      responseStatus,
    });

    if (asked && isKeyRefusal(attemptedType, error)) rememberKeyAnswer(asked, 'refused');

    // A failed probe answers 200 with { success: false }, as the form expects: Helprr
    // itself is fine, and a reverse proxy such as Cloudflare Tunnel swaps a 502 from
    // the app for its own "Bad gateway" page, which would hide the hint.
    // `help` names the guides section that explains the failure (src/lib/docs-links.ts).
    if (error instanceof NotServiceApiError) {
      return NextResponse.json({ success: false, error: notServiceApiMessage(attemptedType), help: 'it-answered-but-not-as-that-app' satisfies TroubleshootingSection });
    }

    if (error instanceof OtherArrAppError) {
      const label = (attemptedType && findServiceByType(attemptedType)?.label) || 'the service';
      return NextResponse.json({
        success: false,
        error: `This is ${error.appName}, not ${label}. Use ${label}'s own address and API key.`,
        help: 'it-answered-but-not-as-that-app' satisfies TroubleshootingSection,
      });
    }

    // qBittorrent answers a wrong Web UI password with "Fails." or a 401, and a Host header
    // whose port is not its own (a remapped Docker port) with a 401 too.
    if (attemptedType === 'QBITTORRENT' && error instanceof QBittorrentLoginError) {
      return NextResponse.json(
        { success: false, error: 'qBittorrent refused the sign-in. Check the username and password, and that the port in the address is the Web UI port set in qBittorrent.', help: 'the-key-was-refused' satisfies TroubleshootingSection },
        { status: 400 },
      );
    }
    // A 403 is not a wrong password: qBittorrent blocks an address for a while after
    // several wrong ones, and a proxy in front of it can refuse Helprr too.
    if (attemptedType === 'QBITTORRENT' && responseStatus === 403) {
      return NextResponse.json(
        {
          success: false,
          error: 'qBittorrent, or a proxy in front of it, refused Helprr. After several wrong passwords qBittorrent blocks the address for a while: wait, then test again.',
          help: 'qbittorrent-blocks-helprr' satisfies TroubleshootingSection,
        },
        { status: 400 },
      );
    }

    const hint = async () => connectionFailure(error, attemptedUrl, await currentHintContext(attemptedUrl));

    if (typeof responseStatus === 'number' && responseStatus >= 400 && responseStatus < 500) {
      const rejectedKey = isKeyRefusal(attemptedType, error);
      const found = rejectedKey ? null : await hint();
      const message = !rejectedKey
        ? found?.message ?? 'Connection test failed'
        : attemptedType === 'JELLYFIN'
          ? 'Invalid Jellyfin API key or Jellyfin rejected token auth'
          : 'The service rejected the API key';
      const help: TroubleshootingSection | undefined = rejectedKey ? 'the-key-was-refused' : found?.section;
      // Not passed on as 401: from this app's own API that means the session
      // has ended, and the client signs the user out on it. The service turning
      // down a mistyped key is not that.
      return NextResponse.json(
        { success: false, error: message, ...(help && { help }) },
        { status: rejectedKey ? 400 : responseStatus }
      );
    }

    if (isRefusedRedirect(error)) {
      return NextResponse.json({ success: false, error: REDIRECT_REFUSED_MESSAGE, help: 'the-address-redirects' satisfies TroubleshootingSection });
    }
    const found = await hint();
    return NextResponse.json({ success: false, error: found?.message ?? 'Connection test failed', ...(found && { help: found.section }) });
  }
}

export const POST = withApiLogging(postHandler, 'api/services/test', { logBodies: false });
