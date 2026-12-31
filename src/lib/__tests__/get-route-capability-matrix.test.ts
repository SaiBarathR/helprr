import { readFileSync, readdirSync } from 'fs';
import path from 'path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ANIME_DETAIL_PAGE_CAPABILITIES, CAPABILITIES, TMDB_TITLE_PAGE_CAPABILITIES } from '@/lib/capabilities';

const AUTH_CALLS = new Set([
  'getCurrentSession',
  'getCurrentUser',
  'getSession',
  'requireAdmin',
  'requireAuth',
  'requireCapability',
  'requireSession',
  'requireUser',
  'requireUserAllCapabilities',
  'requireUserAnyCapability',
  'requireUserCapability',
]);

const POLICY_GROUPS: Readonly<Record<string, readonly string[]>> = {
  admin: [
    // One Sonarr/Radarr/Lidarr/Prowlarr instance's version, tasks, a run's state, and its redacted log.
    'GET /api/admin/arr-system/status',
    'GET /api/admin/arr-system/tasks',
    'GET /api/admin/arr-system/tasks/[id]',
    'GET /api/admin/arr-system/logs',
    // Its backup list (id, name, type, size and time; no paths).
    'GET /api/admin/arr-system/backups',
    // qBittorrent's main log, redacted of IP addresses and credentials.
    'GET /api/qbittorrent/log',
    // A torrent's .torrent file: its announce URLs carry a private tracker's passkey.
    'GET /api/qbittorrent/[hash]/export',
    'GET /api/admin/database-backup',
    'GET /api/admin/polling-status',
    'GET /api/admin/support-bundle',
    'GET /api/admin/secrets',
    'GET /api/admin/update-check',
    'GET /api/anilist/library',
    'GET /api/anilist/list-entry',
    'GET /api/anilist/viewer',
    // The add form's guesses for one arr connection's addresses.
    'GET /api/prowlarr/applications/from-connection',
    'GET /api/anime/automap/status',
    'GET /api/cleanup/library/config',
    'GET /api/file-audit',
    'GET /api/security-audit',
    'GET /api/services/import',
    'GET /api/settings/anime-mappings',
    'GET /api/setup-checklist',
    'GET /api/users/[id]/permissions',
    'GET /api/users/[id]/api-tokens',
    'GET /api/users/[id]',
    'GET /api/users',
  ],
  authenticated: [
    'GET /api/instances',
    'GET /api/settings/discover-layout',
    'GET /api/settings',
    'GET /api/settings/watch-provider-regions',
  ],
  'authenticated/per-user': [
    'GET /api/account/jellyfin/link',
    'GET /api/badges',
    'GET /api/image',
    'GET /api/lidarr/rootfolders',
    'GET /api/me',
    'GET /api/me/api-tokens',
    'GET /api/me/export',
    'GET /api/me/settings',
    'GET /api/me/totp',
    'GET /api/push/public-key',
    'GET /api/radarr/rootfolders',
    'GET /api/search/providers/[provider]',
    'GET /api/search',
    'GET /api/seerr/service/[service]',
    'GET /api/services/stats',
    'GET /api/sessions',
    'GET /api/sonarr/rootfolders',
    'GET /api/storage/trend',
    'GET /api/whats-new',
  ],
  'cap:activity.manage': [
    'GET /api/activity/manualimport',
  ],
  'cap:activity.view': [
    'GET /api/activity/blocklist',
    'GET /api/activity/blocklist/title',
    'GET /api/activity/history',
    'GET /api/activity/queue',
    'GET /api/activity/recent',
    'GET /api/activity/wanted',
  ],
  'cap:anime.view': [
    'GET /api/anime/home',
    'GET /api/anime/schedule',
    'GET /api/anime',
  ],
  'cap:calendar.view': [
    'GET /api/calendar',
    'GET /api/calendar/feed-token',
  ],
  'cap:cleanup.view': [
    'GET /api/cleanup/download/config',
    'GET /api/cleanup/download/seeding-rules',
    'GET /api/cleanup/history',
    'GET /api/cleanup/queue/config',
    'GET /api/cleanup/queue/slow-rules',
    'GET /api/cleanup/queue/stall-rules',
    'GET /api/cleanup/scheduler-status',
    'GET /api/cleanup/scope-options',
    'GET /api/cleanup/stats',
    'GET /api/cleanup/strikes',
  ],
  'cap:discover.view': [
    'GET /api/discover/item',
    'GET /api/discover',
  ],
  'cap:insights.view': [
    'GET /api/insights/downloads',
    'GET /api/insights/jellyfin-libraries',
    'GET /api/insights/library',
    'GET /api/insights/media-analysis/files',
    'GET /api/insights/media-analysis',
    'GET /api/insights/pipeline',
    'GET /api/insights/storage',
    'GET /api/insights/torrents',
  ],
  'cap:jellyfin.control': [
    'GET /api/jellyfin/activity',
    'GET /api/jellyfin/devices',
    'GET /api/jellyfin/system',
    'GET /api/jellyfin/tasks',
  ],
  'cap:jellyfin.sessions': [
    'GET /api/jellyfin/sessions',
    'GET /api/jellyfin/users',
  ],
  'cap:jellyfin.stats': [
    'GET /api/jellyfin/playback/activity',
    'GET /api/jellyfin/playback/breakdown/[type]',
    'GET /api/jellyfin/playback/custom-history',
    'GET /api/jellyfin/playback/filters',
    'GET /api/jellyfin/playback/hourly',
    'GET /api/jellyfin/playback/movies',
    'GET /api/jellyfin/playback/tv-shows',
    'GET /api/jellyfin/playback/user-list',
    'GET /api/jellyfin/playback/users',
  ],
  'cap:jellyfin.view': [
    'GET /api/jellyfin/catalog/browse',
    'GET /api/jellyfin/catalog/filters',
    'GET /api/jellyfin/catalog/home',
    'GET /api/jellyfin/catalog/items',
    'GET /api/jellyfin/catalog/items/[itemId]',
    'GET /api/jellyfin/catalog/live',
    'GET /api/jellyfin/catalog/lyrics',
    'GET /api/jellyfin/catalog/next-up',
    'GET /api/jellyfin/catalog/search',
    'GET /api/jellyfin/catalog/views',
    'GET /api/jellyfin/counts',
    'GET /api/jellyfin/image',
    'GET /api/jellyfin/libraries',
    'GET /api/jellyfin/lookup',
    'GET /api/jellyfin/media/[...path]',
    'GET /api/jellyfin/playback/history',
    'GET /api/jellyfin/recently-added',
    'GET /api/jellyfin/resume',
    'GET /api/jellyfin/stream/bitrate-test',
    'GET /api/jellyfin/watch-status',
    'GET /api/jellyfin/watch-status/series',
  ],
  'cap:logs.view': [
    'GET /api/logs/download',
    'GET /api/logs/files',
    'GET /api/logs/search',
  ],
  'cap:movies.manageFiles': [
    'GET /api/radarr/config',
    'GET /api/radarr/manualimport/scan',
  ],
  'cap:movies.view': [
    'GET /api/radarr/credit',
    'GET /api/radarr/[id]',
    'GET /api/radarr/qualityprofiles/[id]',
    'GET /api/radarr/collections',
    'GET /api/radarr/history/movie',
    'GET /api/radarr/extrafile',
    'GET /api/radarr/moviefile',
    'GET /api/radarr',
  ],
  'cap:music.view': [
    'GET /api/lidarr/[id]/albums',
    'GET /api/lidarr/[id]',
    'GET /api/lidarr/qualityprofiles/[id]',
    'GET /api/lidarr/album/[albumId]',
    'GET /api/lidarr/album/[albumId]/tracks',
    'GET /api/lidarr/history/artist',
    'GET /api/lidarr',
    'GET /api/lidarr/trackfile',
    'GET /api/lidarr/wanted',
  ],
  'cap:notifications.view': [
    'GET /api/notifications/event-types',
    'GET /api/notifications',
  ],
  'cap:prowlarr.manage': [
    // Download client names for a grab; their fields stay on the server.
    'GET /api/prowlarr/downloadclients',
    // A command's status (Re-check health); only its id, name and status.
    'GET /api/prowlarr/command/[id]',
  ],
  'cap:prowlarr.view': [
    'GET /api/prowlarr/applications',
    'GET /api/prowlarr/appprofile',
    'GET /api/prowlarr/health',
    'GET /api/prowlarr/history',
    'GET /api/prowlarr/indexers',
    'GET /api/prowlarr/indexerproxies',
    'GET /api/prowlarr/stats',
    'GET /api/prowlarr/status',
    'GET /api/prowlarr/tags',
  ],
  'cap:random.view': [
    'GET /api/random-watch',
    'GET /api/tonight/[id]',
    'GET /api/tonight/members',
  ],
  'cap:recommendations.view': [
    'GET /api/recommendations/excluded',
    'GET /api/recommendations/feed',
    'GET /api/recommendations/for-you',
    'GET /api/recommendations',
    'GET /api/recommendations/rating',
    'GET /api/recommendations/trailer',
  ],
  'cap:requests.approve': [
    'GET /api/seerr/requests/count',
    'GET /api/seerr/users',
  ],
  'cap:requests.view': [
    'GET /api/seerr/pending-requests',
    'GET /api/seerr/requests/[id]',
    'GET /api/seerr/requests',
    'GET /api/seerr/tv/[tmdbId]',
    'GET /api/seerr/users/[id]/quota',
    'GET /api/seerr/users/[id]/requests',
  ],
  'cap:scheduledAlerts.view': [
    'GET /api/scheduled-alerts',
  ],
  'cap:series.manageFiles': [
    'GET /api/sonarr/config',
    'GET /api/sonarr/manualimport/scan',
  ],
  'cap:series.view': [
    'GET /api/sonarr/[id]/credits',
    'GET /api/library-gaps',
    'GET /api/sonarr/[id]/anime/candidates',
    'GET /api/sonarr/[id]/anime',
    'GET /api/sonarr/[id]',
    'GET /api/sonarr/qualityprofiles/[id]',
    'GET /api/sonarr/episodefile',
    'GET /api/sonarr/history/series',
    'GET /api/sonarr/cutoff-unmet',
    'GET /api/sonarr',
  ],
  'cap:settings.instances': [
    'GET /api/services/anilist/callback',
    'GET /api/services',
  ],
  'cap:settings.notifications': [
    // Own channels only; an admin also gets counts of everyone's.
    'GET /api/notifications/channels',
    'GET /api/notifications/preferences',
    'GET /api/notifications/subscriptions',
  ],
  'cap:settings.storage': [
    'GET /api/settings/cache',
    'GET /api/settings/disk-thresholds',
  ],
  'cap:torrents.add': [
    // The .torrent files this user shared into the app, for the Add page.
    'GET /api/share/torrents',
  ],
  'cap:torrents.view': [
    'GET /api/qbittorrent/[hash]/details',
    // The qBittorrents the Torrents pages switch between (id, name, default).
    'GET /api/qbittorrent/instances',
    'GET /api/qbittorrent/[hash]/files',
    'GET /api/qbittorrent/[hash]/peers',
    'GET /api/qbittorrent/categories',
    'GET /api/qbittorrent/options',
    'GET /api/qbittorrent/tags',
    'GET /api/qbittorrent',
    'GET /api/qbittorrent/summary',
    'GET /api/qbittorrent/transfer/stats',
    'GET /api/qbittorrent/transfer/limits',
    'GET /api/qbittorrent/queue-seeding',
    'GET /api/qbittorrent/transfer',
  ],
  'cap:watchlist.view': [
    'GET /api/watchlist',
    'GET /api/watchlist/match',
    'GET /api/watchlist/tags',
  ],
  'cap:youtube.view': [
    'GET /api/youtube/channels',
    'GET /api/youtube/channels/[id]',
    'GET /api/youtube/channels/[id]/videos',
    'GET /api/youtube/feed',
    'GET /api/youtube/feed/groups',
    'GET /api/youtube/files',
    'GET /api/youtube/files/groups',
    'GET /api/youtube/files/[id]',
    'GET /api/youtube/files/history',
    'GET /api/youtube/files/summary',
    'GET /api/youtube/jobs',
    'GET /api/youtube/jobs/[id]',
    'GET /api/youtube/worker',
    'GET /api/youtube/playlists',
    'GET /api/youtube/playlists/[id]',
    'GET /api/youtube/playlists/[id]/videos',
    'GET /api/youtube/videos/[id]',
    'GET /api/youtube/videos/state',
    'GET /api/youtube/videos/[id]/formats',
    'GET /api/youtube/search',
  ],
  'cap:dashboard.view': [
    'GET /api/dashboard-layouts/active',
  ],
  'cap:youtube.manage': [
    'GET /api/youtube/cleanup',
    'GET /api/youtube/cookies',
    'GET /api/youtube/policies',
    'GET /api/youtube/settings',
    'GET /api/youtube/library',
    'GET /api/youtube/setup',
  ],
  'cap:twitch.manage': [
    'GET /api/twitch/library',
    'GET /api/twitch/policies',
    'GET /api/twitch/retention/preview',
    'GET /api/twitch/settings',
  ],
  'cap:twitch.view': [
    'GET /api/twitch/feed',
    'GET /api/twitch/feed/groups',
    'GET /api/twitch/files',
    'GET /api/twitch/files/groups',
    'GET /api/twitch/files/[id]',
    'GET /api/twitch/files/history',
    'GET /api/twitch/files/summary',
    'GET /api/twitch/follows',
    'GET /api/twitch/jobs',
    'GET /api/twitch/jobs/[id]',
    'GET /api/twitch/worker',
    'GET /api/twitch/search',
    'GET /api/twitch/streamers',
    'GET /api/twitch/streamers/[id]',
    'GET /api/twitch/streamers/[id]/videos',
    'GET /api/twitch/videos/[id]',
    'GET /api/twitch/videos/state',
  ],
  'cap:series.add': [
    'GET /api/sonarr/lookup',
    'GET /api/sonarr/seerr-defaults',
  ],
  'cap:movies.add': [
    'GET /api/radarr/lookup',
    'GET /api/radarr/seerr-defaults',
  ],
  'cap:music.add': [
    'GET /api/lidarr/lookup',
  ],
  'any:dashboard.view|settings.dashboardRefresh': [
    'GET /api/dashboard-layouts',
  ],
  // The Leaving soon shelf, filtered to the library types the caller may view.
  'any:movies.view|series.view': [
    'GET /api/leaving-soon',
  ],
  'any:movies.view|movies.add': [
    'GET /api/radarr/qualityprofiles',
    'GET /api/radarr/tags',
  ],
  'any:music.view|music.add': [
    'GET /api/lidarr/tags',
    'GET /api/lidarr/metadataprofiles',
    'GET /api/lidarr/qualityprofiles',
  ],
  // Quality and language names: Manage files, and Manual grab in interactive search.
  'any:movies.manageFiles|activity.manage': [
    'GET /api/radarr/languages',
    'GET /api/radarr/qualitydefinitions',
  ],
  'any:series.manageFiles|activity.manage': [
    'GET /api/sonarr/languages',
    'GET /api/sonarr/qualitydefinitions',
  ],
  'any:series.view|series.manageFiles': [
    'GET /api/sonarr/[id]/episodes',
  ],
  'any:series.view|series.add': [
    'GET /api/sonarr/qualityprofiles',
    'GET /api/sonarr/tags',
  ],
  'any:anime.view|series.view|watchlist.view|recommendations.view': [
    'GET /api/anime/[id]',
    'GET /api/anime/character/[id]',
    'GET /api/anime/manga/[id]',
    'GET /api/anime/staff/[id]',
    'GET /api/anime/studio/[id]',
  ],
  'any:discover.view|movies.view|series.view|recommendations.view|watchlist.view': [
    'GET /api/discover/collection/[id]',
    'GET /api/discover/movie/[id]',
    'GET /api/discover/person',
    'GET /api/discover/tv/[id]',
    'GET /api/discover/tv/[id]/season/[seasonNumber]',
  ],
  'any:discover.view|settings.appearance': [
    'GET /api/discover/filters',
  ],
  // Settings → Downloads is the schedule's own page; the schedule names no torrent.
  'any:torrents.view|settings.downloads': [
    'GET /api/qbittorrent/bandwidth-schedule',
  ],
  // Manage includes search; grabbing stays under manage.
  'any:prowlarr.search|prowlarr.manage': [
    'GET /api/prowlarr/categories',
    'GET /api/prowlarr/search',
  ],
  'filtered-capability': [
    'GET /api/services/external-urls',
    'GET /api/services/health',
    'GET /api/services/widget-availability',
  ],
  public: [
    'GET /api/health',
    'GET /api/ready',
    // Says only whether the first admin still has to be created.
    'GET /api/setup/state',
    // Says only whether trusted-header sign-in is on.
    'GET /api/auth/trusted',
    // Sonarr/Radarr fetch it with no session; the single-use token is the credential.
    'GET /api/manual-downloads/torrent/[token]',
  ],
  // Calendar apps send no session: the per-user feed token is the credential,
  // and authorizeFeedToken re-checks the owner's status and calendar.view.
  'feed-token:calendar.view': [
    'GET /api/calendar/feed.ics',
  ],
  // The read-only status API: only a personal API token opens it (never a
  // session), and authorizeApiTokenRequest re-checks the token, its owner's
  // status and which of its scopes the owner still holds.
  'api-token': [
    'GET /api/v1/queue',
    'GET /api/v1/summary',
  ],
  // Releases, renames, commands and download clients act on a library's titles.
  'all:anime.view|series.view': [
    'GET /api/anime/[id]/sonarr',
  ],
  'all:activity.manage|movies.view': [
    'GET /api/radarr/command/[id]',
    'GET /api/radarr/downloadclient',
    'GET /api/radarr/release',
    'GET /api/radarr/rename',
  ],
  'all:activity.manage|series.view': [
    'GET /api/sonarr/command/[id]',
    'GET /api/sonarr/downloadclient',
    'GET /api/sonarr/release',
    'GET /api/sonarr/rename',
  ],
  'all:activity.manage|music.view': [
    'GET /api/lidarr/command/[id]',
    'GET /api/lidarr/downloadclient',
    'GET /api/lidarr/release',
    'GET /api/lidarr/rename',
  ],
  // Health names hosts and paths, and can name a title: gated like the health push.
  'all:notify.health|movies.view': [
    'GET /api/radarr/health',
  ],
  'all:notify.health|series.view': [
    'GET /api/sonarr/health',
  ],
  'all:notify.health|music.view': [
    'GET /api/lidarr/health',
  ],
  'all:torrents.view|activity.view': [
    'GET /api/manual-downloads',
    'GET /api/manual-downloads/[id]',
  ],
  // The folder picker asks for the grant of the field it fills: torrents.add,
  // torrents.manage, or an admin for a category (FOLDER_PURPOSES).
  'purpose-capability': [
    'GET /api/qbittorrent/folders',
  ],
};

interface CallEvidence {
  readonly name: string;
  readonly stringArguments: readonly string[];
}

interface HandlerEvidence {
  readonly calls: readonly CallEvidence[];
  readonly handlerText: string;
}

function hasExportModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node)
    && Boolean(ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword));
}

function findRouteFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return findRouteFiles(target);
    return entry.name === 'route.ts' ? [target] : [];
  });
}

function collectStringLiterals(node: ts.Node): string[] {
  const values: string[] = [];
  const visit = (child: ts.Node) => {
    if (ts.isStringLiteral(child)) values.push(child.text);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return values;
}

function collectCalls(node: ts.Node): CallEvidence[] {
  const calls: CallEvidence[] = [];
  const visit = (child: ts.Node) => {
    if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) && AUTH_CALLS.has(child.expression.text)) {
      calls.push({
        name: child.expression.text,
        stringArguments: child.arguments.flatMap(collectStringLiterals),
      });
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return calls;
}

function resolveWrappedHandler(
  initializer: ts.Expression | undefined,
  functions: Map<string, ts.FunctionDeclaration>,
): ts.Node | undefined {
  if (!initializer) return undefined;
  if (ts.isIdentifier(initializer)) return functions.get(initializer.text) ?? initializer;
  if (ts.isCallExpression(initializer)) {
    const handler = initializer.arguments.find(
      (argument): argument is ts.Identifier => ts.isIdentifier(argument) && functions.has(argument.text),
    );
    if (handler) return functions.get(handler.text);
  }
  return initializer;
}

function discoverGetHandlers(): Map<string, HandlerEvidence> {
  const apiRoot = path.join(process.cwd(), 'src/app/api');
  const handlers = new Map<string, HandlerEvidence>();

  for (const file of findRouteFiles(apiRoot).sort()) {
    const fileText = readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, fileText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const functions = new Map(
      source.statements
        .filter(ts.isFunctionDeclaration)
        .filter((statement): statement is ts.FunctionDeclaration & { name: ts.Identifier } => Boolean(statement.name))
        .map((statement) => [statement.name.text, statement]),
    );
    const route = `/api/${path.relative(apiRoot, path.dirname(file)).split(path.sep).join('/')}`
      .replace(/\/\.$/, '');

    const add = (node: ts.Node | undefined) => {
      if (!node) throw new Error(`Could not resolve GET ${route}`);
      const key = `GET ${route}`;
      if (handlers.has(key)) throw new Error(`Duplicate GET handler: ${key}`);
      handlers.set(key, {
        calls: collectCalls(node),
        handlerText: node.getText(source),
      });
    };

    for (const statement of source.statements) {
      if (
        ts.isFunctionDeclaration(statement)
        && statement.name?.text === 'GET'
        && hasExportModifier(statement)
      ) {
        add(statement);
      }
      if (ts.isVariableStatement(statement) && hasExportModifier(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === 'GET') {
            add(resolveWrappedHandler(declaration.initializer, functions));
          }
        }
      }
    }
  }

  return handlers;
}

function policyAssignments(): Map<string, string> {
  const assignments = new Map<string, string>();
  for (const [policy, routes] of Object.entries(POLICY_GROUPS)) {
    for (const route of routes) {
      if (assignments.has(route)) throw new Error(`Duplicate policy assignment: ${route}`);
      assignments.set(route, policy);
    }
  }
  return assignments;
}

function hasCall(evidence: HandlerEvidence, name: string, stringArgument?: string): boolean {
  return evidence.calls.some((call) =>
    call.name === name
    && (stringArgument === undefined || call.stringArguments.includes(stringArgument))
  );
}

describe('GET API route capability matrix', () => {
  const handlers = discoverGetHandlers();
  const assignments = policyAssignments();

  it('explicitly assigns every GET handler exactly once', () => {
    expect(handlers.size).toBe(318);
    expect([...assignments.keys()].sort()).toEqual([...handlers.keys()].sort());
  });

  it('uses valid capabilities and enforces every direct capability policy', () => {
    const known = new Set<string>(CAPABILITIES);
    for (const [policy, routes] of Object.entries(POLICY_GROUPS)) {
      if (!policy.startsWith('cap:')) continue;
      const capability = policy.slice(4);
      expect(known.has(capability), `Unknown GET matrix capability: ${capability}`).toBe(true);
      for (const route of routes) {
        const evidence = handlers.get(route)!;
        expect(
          hasCall(evidence, 'requireCapability', capability)
            || hasCall(evidence, 'requireUserCapability', capability),
          `${route} must require ${capability}`,
        ).toBe(true);
      }
    }
  });

  it('enforces every any-capability policy with the any-of helper', () => {
    const known = new Set<string>(CAPABILITIES);
    for (const [policy, routes] of Object.entries(POLICY_GROUPS)) {
      if (!policy.startsWith('any:')) continue;
      const capabilities = policy.slice(4).split('|');
      expect(capabilities.length, policy).toBeGreaterThan(1);
      for (const capability of capabilities) {
        expect(known.has(capability), `Unknown GET matrix capability: ${capability}`).toBe(true);
      }
      for (const route of routes) {
        const call = handlers.get(route)!.calls.find((c) => c.name === 'requireUserAnyCapability');
        expect(call, `${route} must use requireUserAnyCapability`).toBeDefined();
        expect([...call!.stringArguments].sort(), route).toEqual([...capabilities].sort());
      }
    }
  });

  it('enforces every all-capability policy with the all-of helper', () => {
    const known = new Set<string>(CAPABILITIES);
    for (const [policy, routes] of Object.entries(POLICY_GROUPS)) {
      if (!policy.startsWith('all:')) continue;
      const capabilities = policy.slice(4).split('|');
      for (const capability of capabilities) {
        expect(known.has(capability), `Unknown GET matrix capability: ${capability}`).toBe(true);
      }
      for (const route of routes) {
        const call = handlers.get(route)!.calls.find((c) => c.name === 'requireUserAllCapabilities');
        expect(call, `${route} must use requireUserAllCapabilities`).toBeDefined();
        expect([...call!.stringArguments].sort(), route).toEqual([...capabilities].sort());
      }
    }
  });

  it('keeps the title and anime detail page guards in step with their routes', () => {
    expect(POLICY_GROUPS[`any:${TMDB_TITLE_PAGE_CAPABILITIES.join('|')}`]).toContain('GET /api/discover/movie/[id]');
    expect(POLICY_GROUPS[`any:${ANIME_DETAIL_PAGE_CAPABILITIES.join('|')}`]).toContain('GET /api/anime/[id]');
  });

  it('enforces the declared admin, authenticated, per-user, and public policies', () => {
    for (const route of POLICY_GROUPS.admin) {
      expect(hasCall(handlers.get(route)!, 'requireAdmin'), route).toBe(true);
    }
    for (const route of POLICY_GROUPS.authenticated) {
      expect(hasCall(handlers.get(route)!, 'requireAuth'), route).toBe(true);
    }
    for (const route of POLICY_GROUPS['authenticated/per-user']) {
      const evidence = handlers.get(route)!;
      expect(
        hasCall(evidence, 'requireUser') || hasCall(evidence, 'requireSession'),
        route,
      ).toBe(true);
    }
    for (const route of POLICY_GROUPS.public) {
      expect(handlers.get(route)!.calls, `${route} must remain dependency-free/public`).toEqual([]);
    }
    for (const route of POLICY_GROUPS['feed-token:calendar.view']) {
      const evidence = handlers.get(route)!;
      expect(evidence.handlerText, route).toContain('authorizeFeedToken(');
      expect(evidence.handlerText, route).toContain('takeFeedRateLimit(');
    }
    for (const route of POLICY_GROUPS['api-token']) {
      const evidence = handlers.get(route)!;
      expect(evidence.calls, `${route} must not accept a session`).toEqual([]);
      expect(evidence.handlerText, route).toContain('authorizeApiTokenRequest(');
    }
  });

  it("gates the folder picker by the grant of the field it fills", () => {
    for (const route of POLICY_GROUPS['purpose-capability']) {
      const evidence = handlers.get(route)!;
      expect(evidence.handlerText, route).toContain('FOLDER_PURPOSES');
      expect(hasCall(evidence, 'requireAdmin'), route).toBe(true);
      expect(hasCall(evidence, 'requireUserCapability'), route).toBe(true);
    }
  });

  it('keeps filtered connection reads user-resolved and capability-filtered', () => {
    for (const route of POLICY_GROUPS['filtered-capability']) {
      const evidence = handlers.get(route)!;
      expect(hasCall(evidence, 'requireUser'), route).toBe(true);
      expect(
        evidence.handlerText.includes('SERVICE_VIEW_CAPABILITY')
          || evidence.handlerText.includes('filterVisibleServiceTypes'),
        route,
      ).toBe(true);
    }
  });
});
