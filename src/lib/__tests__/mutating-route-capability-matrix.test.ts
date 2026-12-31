import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CAPABILITIES, type Capability } from '@/lib/capabilities';
import { SERVICE_ADD_CAPABILITY } from '@/lib/manual-downloads/request';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const AUTH_CALLS = new Set([
  'getCurrentSid',
  'requireAdmin',
  'requireAuth',
  'requireCapability',
  'requireSession',
  'requireUser',
  'requireUserCapability',
  'requireUserAnyCapability',
  'requireUserAllCapabilities',
]);

const POLICY_GROUPS: Record<string, readonly string[]> = {
  public: [
    'POST /api/auth/jellyfin',
    'POST /api/auth/login',
    // The signed MFA pending token from the first step is the credential; rate-limited like sign-in.
    'POST /api/auth/login/totp',
    // The sign-in proxy's shared secret header is the credential; off unless configured, rate-limited like sign-in.
    'POST /api/auth/trusted',
    // Only while no user exists and APP_PASSWORD is unset; same-origin JSON, rate-limited.
    'POST /api/setup/admin',
    // The single-use link token is the credential; rate-limited like sign-in.
    'POST /api/invite/state',
    'POST /api/invite/accept',
  ],
  'optional-session': [
    'POST /api/auth/logout',
  ],
  authenticated: [
    'POST /api/account/jellyfin/link',
    'DELETE /api/account/jellyfin/link',
    // Turning off one's own calendar link needs no capability.
    'DELETE /api/calendar/feed-token/[id]',
    'POST /api/logs/client',
    // Turning off one's own personal API token needs no capability.
    'DELETE /api/me/api-tokens/[id]',
    'DELETE /api/me',
    'POST /api/me/password',
    'DELETE /api/me/totp',
    'POST /api/me/totp/enable',
    'POST /api/me/totp/setup',
    'PATCH /api/me/settings',
    'POST /api/notifications/subscription/check',
    'POST /api/push/subscribe',
    'DELETE /api/push/subscribe',
    'POST /api/sessions/[id]/revoke',
    'PATCH /api/sessions/[id]',
    'POST /api/sessions/revoke-others',
    'POST /api/share',
    'POST /api/whats-new',
  ],
  admin: [
    // Back up now, and the backup schedule.
    'POST /api/admin/database-backup',
    'PUT /api/admin/database-backup',
    'POST /api/anilist/list-entry',
    'DELETE /api/anilist/list-entry',
    'POST /api/anime/automap/run',
    'POST /api/anime/automap/stop',
    // Hands one of Helprr's arr API keys to Prowlarr as a new app.
    'POST /api/prowlarr/applications/from-connection',
    // qBittorrent categories: each one's folder becomes a download root that add and move accept.
    'POST /api/qbittorrent/categories',
    'PATCH /api/qbittorrent/categories',
    'DELETE /api/qbittorrent/categories',
    // A peer ban is global and kept in qBittorrent's banned IP list.
    'POST /api/qbittorrent/[hash]/peers/ban',
    // Library cleanup: rules, preview, marking Leaving soon and Delete now.
    'PUT /api/cleanup/library/config',
    'POST /api/cleanup/library/preview',
    'POST /api/cleanup/library/leaving-soon',
    'POST /api/cleanup/library/delete/preview',
    'POST /api/cleanup/library/delete/run',
    'DELETE /api/settings/anime-mappings/[seriesId]',
    'DELETE /api/settings/anime-mappings',
    'PUT /api/settings/discover-layout',
    'POST /api/services/import',
    'POST /api/services/scan',
    'POST /api/setup-checklist',
    // RSS Sync and Refresh all on one Sonarr/Radarr instance: library-wide, so admins only.
    'POST /api/radarr/library-command',
    'POST /api/sonarr/library-command',
    // Run now for a scheduled task of one Sonarr/Radarr/Lidarr/Prowlarr instance, allow-listed by name.
    'POST /api/admin/arr-system/tasks',
    // Restart or shut down one Sonarr/Radarr/Lidarr/Prowlarr instance.
    'POST /api/admin/arr-system/power',
    // Its backups: the file, restore, restore from a file and delete, each with the admin's password.
    'POST /api/admin/arr-system/backups/[id]/download',
    'POST /api/admin/arr-system/backups/[id]/restore',
    'POST /api/admin/arr-system/backups/upload',
    'DELETE /api/admin/arr-system/backups/[id]',
    // qBittorrent's queueing and global seeding limits: server-wide, allow-listed keys only.
    'PATCH /api/qbittorrent/queue-seeding',
    'POST /api/sonarr/[id]/anime',
    'PATCH /api/sonarr/[id]/anime',
    'DELETE /api/sonarr/[id]/anime',
    'PUT /api/users/[id]/permissions',
    'PATCH /api/users/[id]',
    'DELETE /api/users/[id]',
    'POST /api/users',
    'POST /api/users/[id]/password-link',
    'DELETE /api/users/[id]/password-link',
    'DELETE /api/users/[id]/totp',
    // Turning off someone else's personal API token.
    'DELETE /api/users/[id]/api-tokens/[tokenId]',
  ],
  // One's own personal API tokens: their scopes are checked against the owner's capabilities too.
  'cap:api.tokens': ['POST /api/me/api-tokens'],
  'cap:activity.manage': [
    'POST /api/manual-downloads/[id]/cancel',
    'POST /api/manual-downloads/[id]/import',
    'POST /api/manual-downloads/[id]/rescan',
    'DELETE /api/manual-downloads/[id]',
    'DELETE /api/activity/blocklist',
    'POST /api/activity/manualimport',
    'POST /api/activity/manualimport/reprocess',
    'POST /api/activity/history/[id]/failed',
    'DELETE /api/activity/queue',
    'DELETE /api/activity/queue/[id]',
    'POST /api/activity/queue/[id]/grab',
    'POST /api/activity/queue/grab',
    'POST /api/lidarr/command',
    'POST /api/lidarr/release',
    'POST /api/radarr/command',
    'POST /api/radarr/release',
    'POST /api/sonarr/command',
    'POST /api/sonarr/release',
  ],
  'cap:calendar.view': [
    'POST /api/calendar/feed-token',
  ],
  'cap:cleanup.manage': [
    'PUT /api/cleanup/download/config',
    'POST /api/cleanup/download/preview',
    'POST /api/cleanup/download/run',
    'POST /api/cleanup/download/save-all',
    'PUT /api/cleanup/download/seeding-rules/[id]',
    'DELETE /api/cleanup/download/seeding-rules/[id]',
    'POST /api/cleanup/download/seeding-rules/reorder',
    'POST /api/cleanup/download/seeding-rules',
    'DELETE /api/cleanup/history',
    'PUT /api/cleanup/queue/config',
    'POST /api/cleanup/queue/preview',
    'POST /api/cleanup/queue/run',
    'POST /api/cleanup/queue/save-all',
    'PUT /api/cleanup/queue/slow-rules/[id]',
    'DELETE /api/cleanup/queue/slow-rules/[id]',
    'POST /api/cleanup/queue/slow-rules',
    'PUT /api/cleanup/queue/stall-rules/[id]',
    'DELETE /api/cleanup/queue/stall-rules/[id]',
    'POST /api/cleanup/queue/stall-rules',
  ],
  'cap:dashboard.customize': [
    'POST /api/dashboard-layouts/[id]/copy',
    'POST /api/dashboard-layouts/[id]/reset',
    'PUT /api/dashboard-layouts/[id]',
    'DELETE /api/dashboard-layouts/[id]',
    'PUT /api/dashboard-layouts/defaults',
    'POST /api/dashboard-layouts',
  ],
  'cap:jellyfin.control': [
    'DELETE /api/jellyfin/devices',
    'POST /api/jellyfin/system/control',
    'POST /api/jellyfin/tasks/[taskId]',
    'DELETE /api/jellyfin/tasks/[taskId]',
  ],
  'cap:jellyfin.watchedState': [
    'POST /api/jellyfin/catalog/favorite',
    'POST /api/jellyfin/watch-status',
  ],
  'cap:jellyfin.view': [
    'POST /api/jellyfin/stream/info',
    'POST /api/jellyfin/stream/orphans',
    'POST /api/jellyfin/stream/session',
    'POST /api/jellyfin/stream/stop-encodings',
  ],
  'cap:logs.manage': ['DELETE /api/logs/files'],
  'cap:movies.add': [
    'POST /api/radarr/collections',
    'POST /api/radarr',
  ],
  'cap:movies.delete': [
    'DELETE /api/radarr/[id]',
    'DELETE /api/radarr/editor',
    'DELETE /api/radarr/moviefile',
  ],
  'cap:movies.editTags': ['POST /api/radarr/tags'],
  'cap:movies.manageFiles': [
    'POST /api/radarr/manualimport/import',
    'POST /api/radarr/manualimport/scan',
    'PUT /api/radarr/moviefile',
  ],
  'cap:music.add': ['POST /api/lidarr'],
  'cap:music.delete': [
    'DELETE /api/lidarr/[id]',
    'DELETE /api/lidarr/album/[albumId]',
    'DELETE /api/lidarr/editor',
    'DELETE /api/lidarr/trackfile',
  ],
  'cap:music.editMonitoring': [
    'PUT /api/lidarr/album/[albumId]',
    'PUT /api/lidarr/album/monitor',
  ],
  'cap:music.editTags': ['POST /api/lidarr/tags'],
  'cap:notifications.view': [
    'PUT /api/notifications/[id]',
    'DELETE /api/notifications/[id]',
    'POST /api/notifications/read-all',
    'DELETE /api/notifications',
  ],
  'cap:prowlarr.manage': [
    'POST /api/prowlarr/command',
    'DELETE /api/prowlarr/indexers/[id]',
    'PUT /api/prowlarr/indexers/bulk',
    'PUT /api/prowlarr/applications/bulk',
    'POST /api/prowlarr/applications/[id]/sync',
    'DELETE /api/prowlarr/indexers/bulk',
    'POST /api/prowlarr/indexerproxies/[id]/test',
    'POST /api/prowlarr/indexerproxies/testall',
    'POST /api/prowlarr/search/grab',
    'POST /api/prowlarr/applications/[id]/test',
    'POST /api/prowlarr/applications/testall',
    'POST /api/prowlarr/indexers/[id]/test',
    'POST /api/prowlarr/indexers/testall',
  ],
  'cap:random.view': [
    'POST /api/tonight',
    'DELETE /api/tonight/[id]',
    'POST /api/tonight/[id]/join',
    'POST /api/tonight/[id]/vote',
  ],
  'cap:recommendations.view': [
    // Events, ratings, rebuild and restoring an excluded title are per-user
    // writes scoped to the caller (no ownership params to escalate), so the
    // read capability is the right gate.
    'DELETE /api/recommendations/excluded',
    'POST /api/recommendations/events',
    'PUT /api/recommendations/rating',
    'POST /api/recommendations/rebuild',
  ],
  'cap:requests.approve': [
    'POST /api/seerr/pending-requests/[id]/approve',
    'POST /api/seerr/requests/[id]/approve',
    'POST /api/seerr/requests/[id]/decline',
    'POST /api/seerr/requests/[id]/retry',
    'PUT /api/seerr/requests/[id]',
    'DELETE /api/seerr/requests/[id]',
  ],
  'cap:requests.create': ['POST /api/seerr/requests'],
  'cap:scheduledAlerts.edit': [
    'DELETE /api/scheduled-alerts/[id]/occurrences/[occurrenceId]',
    'PATCH /api/scheduled-alerts/[id]',
    'DELETE /api/scheduled-alerts/[id]',
    'POST /api/scheduled-alerts',
  ],
  'cap:scheduledAlerts.view': ['POST /api/scheduled-alerts/preview'],
  'cap:series.add': ['POST /api/sonarr'],
  'cap:series.delete': [
    'DELETE /api/sonarr/[id]',
    'DELETE /api/sonarr/editor',
    'DELETE /api/sonarr/episodefile',
  ],
  'cap:series.editMonitoring': ['PUT /api/sonarr/episode/monitor', 'POST /api/sonarr/seasonpass'],
  'cap:series.editTags': ['POST /api/sonarr/tags'],
  'cap:series.manageFiles': [
    'PUT /api/sonarr/episodefile',
    'POST /api/sonarr/manualimport/import',
    'POST /api/sonarr/manualimport/scan',
  ],
  'cap:settings.backup': [
    'POST /api/settings/export',
    'POST /api/settings/import',
    'POST /api/settings/import/follow-up',
  ],
  'cap:twitch.download': [
    'POST /api/twitch/jobs',
  ],
  'cap:youtube.view': [
    'POST /api/youtube/channels',
    'POST /api/youtube/channels/[id]/sync',
    'POST /api/youtube/feed/seen',
    'POST /api/youtube/playlists',
    'PATCH /api/youtube/playlist-subscriptions/[id]',
    'DELETE /api/youtube/playlist-subscriptions/[id]',
    'POST /api/youtube/videos/[id]/state',
    'POST /api/youtube/videos/state',
    'PATCH /api/youtube/subscriptions/[id]',
    'DELETE /api/youtube/subscriptions/[id]',
  ],
  'cap:youtube.download': [
    'POST /api/youtube/jobs',
    'POST /api/youtube/videos/[id]/formats',
  ],
  'cap:youtube.manage': [
    'PUT /api/youtube/cleanup',
    'PUT /api/youtube/cookies',
    'PUT /api/youtube/policies',
    'POST /api/youtube/policies/preview',
    'PUT /api/youtube/settings',
    'DELETE /api/youtube/cookies',
    'POST /api/youtube/files/delete',
    'DELETE /api/youtube/files/[id]',
    'PATCH /api/youtube/files/[id]',
    'DELETE /api/youtube/files/[id]/original',
    'POST /api/youtube/files/[id]/original/restore',
    'POST /api/youtube/files/[id]/reencode',
    'PATCH /api/youtube/jobs/[id]',
    'POST /api/youtube/worker/tools',
    'POST /api/youtube/library',
  ],
  'cap:twitch.manage': [
    'PATCH /api/twitch/jobs/[id]',
    'PUT /api/twitch/browser-token',
    'DELETE /api/twitch/browser-token',
    'POST /api/twitch/files/delete',
    'DELETE /api/twitch/files/[id]',
    'PATCH /api/twitch/files/[id]',
    'DELETE /api/twitch/files/[id]/original',
    'POST /api/twitch/files/[id]/original/restore',
    'POST /api/twitch/files/[id]/reencode',
    'POST /api/twitch/library',
    'POST /api/twitch/retention/run',
    'POST /api/twitch/worker/tools',
    'PUT /api/twitch/policies',
    'POST /api/twitch/policies/preview',
    'PUT /api/twitch/settings',
  ],
  'cap:twitch.view': [
    'POST /api/twitch/feed/seen',
    'DELETE /api/twitch/follows',
    'POST /api/twitch/follows/device',
    'POST /api/twitch/follows/poll',
    'POST /api/twitch/streamers',
    'PATCH /api/twitch/subscriptions/[id]',
    'DELETE /api/twitch/subscriptions/[id]',
    'POST /api/twitch/videos/[id]/state',
    'POST /api/twitch/videos/state',
  ],
  'cap:settings.instances': [
    'DELETE /api/services/[id]',
    'PATCH /api/services/[id]',
    'POST /api/services/anilist/authorize',
    'POST /api/services/anilist/disconnect',
    'POST /api/services/twitch',
    'DELETE /api/services/twitch',
    'POST /api/services/twitch/test',
    'POST /api/services/youtube',
    'DELETE /api/services/youtube',
    'POST /api/services/youtube/test',
    'PUT /api/services/external-url',
    'POST /api/services',
    'POST /api/services/test',
  ],
  'cap:settings.notifications': [
    // Own channels only (another user's id is not found, admins included).
    'POST /api/notifications/channels',
    'PATCH /api/notifications/channels/[id]',
    'DELETE /api/notifications/channels/[id]',
    'POST /api/notifications/channels/[id]/test',
    'POST /api/notifications/preferences',
    'DELETE /api/notifications/subscriptions',
    'POST /api/notifications/test',
  ],
  'cap:settings.storage': [
    'DELETE /api/settings/cache',
    'PUT /api/settings/disk-thresholds',
  ],
  'cap:torrents.add': ['POST /api/qbittorrent'],
  'cap:torrents.bandwidth': ['POST /api/qbittorrent/transfer/limits'],
  // With torrents.view: it names other torrents.
  'cap:torrents.delete': ['POST /api/qbittorrent/shared-files'],
  'cap:torrents.manage': [
    'POST /api/qbittorrent/[hash]/files/priority',
    'POST /api/qbittorrent/[hash]/files/rename',
    'POST /api/qbittorrent/[hash]/trackers',
    // Tags are labels only (no folder, unlike categories).
    'POST /api/qbittorrent/tags',
    'DELETE /api/qbittorrent/tags',
    'POST /api/qbittorrent/[hash]/peers',
  ],
  'cap:watchlist.edit': [
    'DELETE /api/watchlist/[id]',
    'PATCH /api/watchlist/[id]',
    'PATCH /api/watchlist/bulk',
    'DELETE /api/watchlist/bulk',
    'POST /api/watchlist',
    'DELETE /api/watchlist',
    'PATCH /api/watchlist/tags/[id]',
    'DELETE /api/watchlist/tags/[id]',
  ],
};

interface SpecialPolicy {
  readonly kind: 'dynamic-capability' | 'field-capability' | 'owned-or-capability' | 'service-capabilities' | 'item-capability' | 'any-capability';
  readonly marker: string;
  readonly capabilities: readonly Capability[];
}

const SPECIAL_POLICIES: Record<string, SpecialPolicy> = {
  'POST /api/twitch/jobs/[id]/retry': {
    kind: 'owned-or-capability',
    marker: 'job.requestedByUserId === auth.user.id',
    capabilities: ['twitch.download', 'twitch.manage'],
  },
  'POST /api/twitch/jobs/[id]/cancel': {
    kind: 'owned-or-capability',
    marker: 'job.requestedByUserId === auth.user.id',
    capabilities: ['twitch.download', 'twitch.manage'],
  },
  'POST /api/youtube/jobs/[id]/retry': {
    kind: 'owned-or-capability',
    marker: 'job.requestedByUserId === auth.user.id',
    capabilities: ['youtube.download', 'youtube.manage'],
  },
  'POST /api/youtube/jobs/[id]/cancel': {
    kind: 'owned-or-capability',
    marker: 'job.requestedByUserId === auth.user.id',
    capabilities: ['youtube.download', 'youtube.manage'],
  },
  'POST /api/qbittorrent/[hash]': {
    kind: 'dynamic-capability',
    marker: 'actionCapability',
    capabilities: ['torrents.delete', 'torrents.bandwidth', 'torrents.manage'],
  },
  // Admins write every field; a member only the Logging or Storage page's own.
  'PUT /api/settings': {
    kind: 'field-capability',
    marker: 'appSettingsWriteAllowed',
    capabilities: ['settings.logging', 'settings.storage'],
  },
  // The Torrents page's speed limits, or Settings → Downloads, the schedule's own page.
  'PUT /api/qbittorrent/bandwidth-schedule': {
    kind: 'any-capability',
    marker: 'requireUserAnyCapability',
    capabilities: ['torrents.bandwidth', 'settings.downloads'],
  },
  'PUT /api/sonarr/editor': {
    kind: 'field-capability',
    marker: 'guardBulkEdit',
    capabilities: ['series.editMonitoring', 'series.editTags', 'series.changePath'],
  },
  'PUT /api/radarr/editor': {
    kind: 'field-capability',
    marker: 'guardBulkEdit',
    capabilities: ['movies.editMonitoring', 'movies.editTags', 'movies.changePath'],
  },
  'PUT /api/lidarr/editor': {
    kind: 'field-capability',
    marker: 'guardBulkEdit',
    capabilities: ['music.editMonitoring', 'music.editTags', 'music.changePath'],
  },
  'PUT /api/sonarr/[id]': {
    kind: 'field-capability',
    marker: 'guardResolvedLibraryEdit',
    capabilities: ['series.editTags', 'series.changePath', 'series.editMonitoring'],
  },
  // Monitoring, tags and the root folder each need their movie-edit capability; the
  // other options are admin-only.
  'PUT /api/radarr/collections': {
    kind: 'field-capability',
    marker: 'COLLECTION_FIELD_CAPABILITY',
    capabilities: ['movies.editMonitoring', 'movies.editTags', 'movies.changePath'],
  },
  'PUT /api/radarr/[id]': {
    kind: 'field-capability',
    marker: 'guardResolvedLibraryEdit',
    capabilities: ['movies.editTags', 'movies.changePath', 'movies.editMonitoring'],
  },
  'PUT /api/lidarr/[id]': {
    kind: 'field-capability',
    marker: 'guardResolvedLibraryEdit',
    capabilities: ['music.editTags', 'music.changePath', 'music.editMonitoring'],
  },
  'DELETE /api/seerr/pending-requests/[id]': {
    kind: 'owned-or-capability',
    marker: 'isOwner',
    capabilities: ['requests.approve'],
  },
  // Every listed capability, plus the chosen service's add and view capabilities.
  'POST /api/manual-downloads/preflight': {
    kind: 'service-capabilities',
    marker: 'maySendManualDownload',
    capabilities: ['torrents.add', 'activity.manage'],
  },
  'POST /api/manual-downloads': {
    kind: 'service-capabilities',
    marker: 'maySendManualDownload',
    capabilities: ['torrents.add', 'activity.manage'],
  },
  // The fallback also sets file priorities and starts the torrent.
  'POST /api/manual-downloads/fallback/check': {
    kind: 'service-capabilities',
    marker: 'maySendManualDownload',
    capabilities: ['torrents.add', 'torrents.manage', 'activity.manage'],
  },
  'POST /api/manual-downloads/fallback': {
    kind: 'service-capabilities',
    marker: 'maySendManualDownload',
    capabilities: ['torrents.add', 'torrents.manage', 'activity.manage'],
  },
  // Keep needs view access to the stored title's library type.
  'POST /api/leaving-soon/[id]/keep': {
    kind: 'item-capability',
    marker: 'KEEP_VIEW_CAPABILITY',
    capabilities: ['movies.view', 'series.view'],
  },
};

interface CallEvidence {
  readonly name: string;
  readonly stringArguments: readonly string[];
}

interface HandlerEvidence {
  readonly calls: readonly CallEvidence[];
  readonly fileText: string;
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

function discoverMutatingHandlers(): Map<string, HandlerEvidence> {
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

    const add = (method: string, node: ts.Node | undefined) => {
      if (!node) throw new Error(`Could not resolve ${method} ${route}`);
      const key = `${method} ${route}`;
      if (handlers.has(key)) throw new Error(`Duplicate mutating handler: ${key}`);
      handlers.set(key, {
        calls: collectCalls(node),
        fileText,
        handlerText: node.getText(source),
      });
    };

    for (const statement of source.statements) {
      if (
        ts.isFunctionDeclaration(statement)
        && statement.name
        && MUTATING_METHODS.has(statement.name.text)
        && hasExportModifier(statement)
      ) {
        add(statement.name.text, statement);
      }
      if (ts.isVariableStatement(statement) && hasExportModifier(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && MUTATING_METHODS.has(declaration.name.text)) {
            add(declaration.name.text, resolveWrappedHandler(declaration.initializer, functions));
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
  for (const route of Object.keys(SPECIAL_POLICIES)) {
    if (assignments.has(route)) throw new Error(`Duplicate policy assignment: ${route}`);
    assignments.set(route, SPECIAL_POLICIES[route].kind);
  }
  return assignments;
}

function hasCall(evidence: HandlerEvidence, name: string, stringArgument?: string): boolean {
  return evidence.calls.some((call) =>
    call.name === name && (stringArgument === undefined || call.stringArguments.includes(stringArgument))
  );
}

function hasCapabilityGuard(evidence: HandlerEvidence, capability: string): boolean {
  return hasCall(evidence, 'requireCapability', capability)
    || hasCall(evidence, 'requireUserCapability', capability)
    || hasCall(evidence, 'requireUserAllCapabilities', capability)
    || evidence.handlerText.includes(`can(auth.user, '${capability}')`);
}

describe('mutating API route capability matrix', () => {
  const handlers = discoverMutatingHandlers();
  const assignments = policyAssignments();

  it('explicitly assigns every mutating handler exactly once', () => {
    expect(handlers.size).toBe(303);
    expect([...assignments.keys()].sort()).toEqual([...handlers.keys()].sort());
  });

  it('uses valid capabilities and enforces each direct capability assignment', () => {
    const known = new Set<string>(CAPABILITIES);
    for (const [policy, routes] of Object.entries(POLICY_GROUPS)) {
      if (!policy.startsWith('cap:')) continue;
      const capability = policy.slice(4);
      expect(known.has(capability), `Unknown matrix capability: ${capability}`).toBe(true);
      for (const route of routes) {
        const evidence = handlers.get(route)!;
        expect(
          hasCapabilityGuard(evidence, capability),
          `${route} must require ${capability}`,
        ).toBe(true);
      }
    }
  });

  it('keeps public, session-owned, authenticated, and admin exceptions explicit', () => {
    for (const route of POLICY_GROUPS.public) {
      expect(handlers.get(route)!.calls, `${route} unexpectedly gained an inline auth policy`).toEqual([]);
    }

    const logout = handlers.get('POST /api/auth/logout')!;
    expect(hasCall(logout, 'getCurrentSid')).toBe(true);
    expect(logout.handlerText).toContain('revokeSession');

    for (const route of POLICY_GROUPS.authenticated) {
      const calls = handlers.get(route)!.calls.map((call) => call.name);
      expect(
        calls.some((call) => ['requireAuth', 'requireSession', 'requireUser'].includes(call)),
        `${route} must authenticate the actor`,
      ).toBe(true);
    }

    for (const route of POLICY_GROUPS.admin) {
      expect(hasCall(handlers.get(route)!, 'requireAdmin'), `${route} must require an admin`).toBe(true);
    }
  });

  it('makes the rename commands also need the title\'s file capability', () => {
    // Organize and per-file rename move files on disk: activity.manage alone is not enough.
    for (const [route, capability] of [
      ['POST /api/sonarr/command', 'series.manageFiles'],
      ['POST /api/radarr/command', 'movies.manageFiles'],
      ['POST /api/lidarr/command', 'music.manageFiles'],
    ] as const) {
      expect(hasCapabilityGuard(handlers.get(route)!, capability), `${route} must require ${capability} to rename`).toBe(true);
    }
  });

  it("makes the command and release routes also need the library's view", () => {
    // Searches, grabs and commands act on a library's titles: activity.manage alone is not enough.
    for (const [route, view] of [
      ['POST /api/sonarr/command', 'series.view'], ['POST /api/sonarr/release', 'series.view'],
      ['POST /api/radarr/command', 'movies.view'], ['POST /api/radarr/release', 'movies.view'],
      ['POST /api/lidarr/command', 'music.view'], ['POST /api/lidarr/release', 'music.view'],
    ] as const) {
      const evidence = handlers.get(route)!;
      expect(hasCall(evidence, 'requireUserAllCapabilities', 'activity.manage'), route).toBe(true);
      expect(hasCall(evidence, 'requireUserAllCapabilities', view), `${route} must require ${view}`).toBe(true);
    }
  });

  it('makes a manual download of a Prowlarr search result also need prowlarr.manage', () => {
    for (const route of ['POST /api/manual-downloads/preflight', 'POST /api/manual-downloads']) {
      expect(handlers.get(route)!.handlerText, route).toContain("if (prowlarr && !can(auth.user, 'prowlarr.manage'))");
    }
  });

  it('locks dynamic, field-level, and ownership-aware policies to their fail-closed guards', () => {
    const known = new Set<string>(CAPABILITIES);
    for (const [route, policy] of Object.entries(SPECIAL_POLICIES)) {
      const evidence = handlers.get(route)!;
      expect(evidence.fileText).toContain(policy.marker);
      for (const capability of policy.capabilities) {
        expect(known.has(capability)).toBe(true);
        expect(evidence.fileText, `${route} must map ${capability}`).toContain(`'${capability}'`);
      }

      if (policy.kind === 'dynamic-capability') {
        expect(hasCall(evidence, 'requireUserCapability')).toBe(true);
        expect(evidence.fileText).toContain('return null; // unknown/unmapped action');
      } else if (policy.kind === 'field-capability') {
        expect(
          hasCall(evidence, 'requireAuth')
            || hasCall(evidence, 'requireUser')
            || hasCall(evidence, 'requireCapability')
            || hasCall(evidence, 'requireUserCapability'),
          `${route} must authenticate before applying its field guard`,
        ).toBe(true);
      } else if (policy.kind === 'service-capabilities') {
        for (const capability of policy.capabilities) {
          expect(hasCall(evidence, 'requireUserAllCapabilities', capability), `${route} must require ${capability}`).toBe(true);
        }
        expect(evidence.handlerText).toContain('!maySendManualDownload(auth.user, ');
        expect(SERVICE_ADD_CAPABILITY).toEqual({ RADARR: 'movies.add', SONARR: 'series.add' });
      } else if (policy.kind === 'any-capability') {
        for (const capability of policy.capabilities) {
          expect(hasCall(evidence, 'requireUserAnyCapability', capability), `${route} must accept ${capability}`).toBe(true);
        }
      } else if (policy.kind === 'item-capability') {
        expect(hasCall(evidence, 'requireUser')).toBe(true);
        expect(evidence.handlerText).toContain(`can(auth.user, viewCap)`);
      } else {
        expect(hasCall(evidence, 'requireUser')).toBe(true);
        expect(evidence.fileText).toContain(`can(auth.user, '${policy.capabilities.at(-1)}')`);
      }
    }
  });
});
