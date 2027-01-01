# Helprr Architecture

This document records Helprr's durable system structure and the non-obvious
invariants that implementation work must preserve. Repository-wide working rules
and exact commands live in `../AGENTS.md`; release operations live in
`maintainer-development-release-workflow.md`.

## System Overview

Helprr is a single Next.js application with an App Router UI, server-side API
routes, PostgreSQL persistence through Prisma, Redis-backed cache/runtime state,
background polling and cleanup workers, and a Serwist service worker. It is
mobile-first and primarily exercised as an iPhone PWA, while retaining a full
desktop dashboard and administration interface.

The `ServiceType` enum currently covers:

| Service | Primary Helprr use |
| --- | --- |
| Sonarr | TV library, activity, files, monitoring, and release actions |
| Radarr | Movie library, activity, files, monitoring, and release actions |
| Lidarr | Music library, albums/tracks, files, and monitoring |
| qBittorrent | Torrents, files, transfer controls, cleanup, and schedules |
| Prowlarr | Indexers, quick edit, search and grab, app sync, tests, history, and statistics |
| Jellyfin | Library/watch state, in-app playback (direct play, remux, HLS transcode, subtitles), sessions, devices, and control |
| TMDB | Movie/TV discovery, metadata, collections, people, and images |
| AniList | Anime/manga discovery, schedules, tracking, and mappings |
| Seerr | Request creation, approval, state, users, and quotas |

All integrations are optional. Sonarr, Radarr, Lidarr and qBittorrent are
multi-instance; the selected `instanceId` is part of the functional and
authorization context. Every other type has one connection: `POST /api/services`
without an `id` adds it, and answers 409 once it exists, so an edit names the
connection by `id` (a no-id POST used to replace it silently).

## Source Layout and Request Flow

- `src/app/(app)` is the authenticated application shell. It contains dashboard,
  movies, series, music, anime, discovery, requests, activity, torrents,
  calendar, watchlist, random watch, library gaps, Jellyfin, Prowlarr, insights,
  cleanup, logs, notifications, and settings surfaces.
- `src/app/api` contains application APIs and proxies to configured services.
- `src/components` contains reusable UI and feature-domain components.
- `src/lib` contains service clients and shared systems such as auth,
  permissions, polling, cleanup, search, scheduled alerts, cache, logging,
  readiness, support bundles, retention, and audit.

Browser code calls Helprr API routes rather than upstream services directly.
Routes resolve stored `ServiceConnection` records and construct clients through
the existing helpers. A mutating route must independently verify the actor,
capability or role, ownership where relevant, request shape, and selected
instance before invoking an upstream mutation.

A value that becomes part of an upstream path is matched against a strict
pattern in the route first. Jellyfin ids are strings rather than numbers, and the
URL parser resolves dot segments, so an id such as `../Items/<id>?` would turn a
call signed with the server's key into a call to another endpoint. As a second
line, `JellyfinClient` refuses to send any path carrying a dot segment, `?`, `#`,
`%`, a backslash, whitespace, or a control character, and the media proxy rejects
a path with `%` or a control character, which the parser would read as a
traversal after the allowlist check. The proxy does not decode a segment a second
time (Next has decoded it once), and it checks the path of the upstream URL it
built against the allowlist again before sending.

Jellyfin in-app playback follows the same boundary. The browser never talks to
Jellyfin with an API key. Catalog and `PlaybackInfo` go through authenticated
Helprr routes (`jellyfin.view`). Stream, subtitle, HLS, Live TV, and attached
subtitle-font bytes go through `/api/jellyfin/media/...` after an allowlisted path
check and a per-item access check on every item path; libass's fallback font is a
static asset under `/libass`. The proxy rewrites
HLS playlist entries on the Jellyfin origin onto Helprr URLs and strips token
query parameters (`ApiKey`, legacy `api_key`) from them; an entry on any other
origin is passed through unchanged. Next drops `Content-Length` from route
handlers' responses, and Safari's engine does not play a video file without it, so
the proxy sends the length in an internal header that `src/lib/response-length.ts`
turns back into `Content-Length`. Playback DeviceId is per-browser, with a
shared `helprr-pwa` fallback when browser storage is unavailable, so Helprr users
do not clobber one shared Jellyfin session. PGS
bitmaps are not advertised for client-side overlay so the server can burn them
in; ASS/SSA uses the same libass worker as jellyfin-web, falling back to a
server burn-in when that worker cannot render. libass sizes its canvas once, at
`loadedmetadata`, and Safari's native HLS reports no video dimensions until
`loadeddata`, so on iOS the canvas was never sized and every ASS track fell
back. The provider now waits for real dimensions (`whenVideoHasDimensions`),
asks libass to size itself again, and only then starts the check that decides
on the fallback. Verified on the iOS Simulator (iOS 27), not on a physical
iPhone.

Native text subtitles (WebVTT/SRT) are placed by writing `cue.line`, in one
place only — `applyCueLine` in the playback provider. It has two modes. With
the player chrome hidden it counts text rows up from the bottom of the video
box, which is what jellyfin-web does and what the Raise/Lower control in the
subtitle panel means. While the chrome is up it instead pins the cue box's
bottom edge to the top of the chrome, as a percentage of the video box with
`lineAlign: 'end'`. Rows and pixels only agree at one viewport size, so on a
phone the row placement drew the seek bar through the last line of a cue; a
percentage measured against the obstacle clears it at any viewport, for any
number of rendered rows including wrapped ones. The stage measures the
obstruction (it owns that DOM) and reports it through
`reportChromeObstruction`. Blink has no `VTTCue.lineAlign`, so a percentage line
there anchors the cue's top edge and draws it through the chrome. In Chrome the
cue instead sits on the bottom row and the browser's cue container is raised by
the obstruction: `applyCueLine` returns the distance, the provider sets
`data-cue-lift` and `--hpr-cue-lift` on the video element, and the rule that
reads them is in `globals.css`. A UA that has the attribute but ignores it falls
back to rows. Gecko has it but swaps `'end'` and `'center'` for a percentage
line, so in Firefox `cueBottomLineAlign` anchors with `'center'`, which Gecko
draws as a bottom anchor.
libass is not adjusted — it positions from the subtitle script inside the video
frame whether or not the chrome is up.

The authenticated shell keeps the Jellyfin watch and Seerr request providers
mounted so their React Query caches and optimistic updates survive navigation.
Their network queries run only while an eligible media consumer has registered
demand. The command-palette hotkey and mobile launcher remain in the shell, while
the dialog implementation loads on first open.

For multi-instance services, trace `instanceId` through all of these layers:

```text
page/query state -> dialog/helper -> Helprr API request -> route validation
-> ServiceConnection selection -> upstream client
```

Falling back silently to a default instance is unsafe when the caller selected a
different one.

Item ids are only unique within an instance. A movie, series, artist or album page
opened without `?instance=` gets the default's item; the answer names its instance and
`usePinInstance` puts it into the address, so what the page does next stays on it when
the default changes.

## Startup and Background Services

`src/instrumentation.ts` is the Node startup coordinator. Before background work
starts, `src/lib/startup-config.ts` validates the runtime environment. Permanent
configuration failures terminate startup with variable names and remediation,
without printing secret values.

After validation, startup initializes logging and shutdown handling, ensures the
bootstrap admin, loads settings, configures timezone/API logging, initializes
push, starts polling, seeds dashboard layouts, and starts the cleanup scheduler.
Transient database failures during background startup retry with capped backoff.

Name lookups (`dns.lookup`, which axios, fetch, Redis and web push all use) run on
at most half of Node's worker threads, and one that the name server never answers
holds its thread for 5 seconds or more. With the internet down, the outside names
filled them, and calls to the local apps waited behind them for up to 30 seconds and
failed. `src/lib/shared-lookups.ts`, set up first in `src/instrumentation.ts`, gives
requests that look up the same name at the same moment one lookup, and the app image
sets `UV_THREADPOOL_SIZE=32`, room for 16 different names at once. Neither is enough
alone. Answers are never kept, so an app's container with a new address is found at
once and the outbound address checks see every answer. The Twitch/YouTube worker
needs neither: it calls no local app, and its database client does not use Node's lookups.
Password hashing (`src/lib/password.ts`) stays at four runs at once, as with four threads:
each takes 16 MiB, and a sign-in attempt needs no account.

Image-cache startup is fail-soft and precedes background services. It probes a
randomized zero-secret file in the configured directory, creates the active
generation directory, and reconciles Redis metadata with immutable files. An
unwritable mount or unavailable Redis is reported as degraded diagnostics but
does not make liveness depend on optional cache storage; validated bounded
images continue through the no-store bypass path.

`src/lib/polling-service.ts` coordinates bounded, isolated poll sources for
Sonarr, Radarr, Lidarr, Prowlarr health, qBittorrent, Jellyfin, Seerr, and service reachability.
It also drives release and scheduled alerts, activity digests, disk snapshots,
retention, anime auto-mapping, cache warming, and qBittorrent bandwidth rules.
Before-air "Upcoming" pushes for films and albums count down to the release
day's local midnight in each recipient's time zone (their own, else the app's,
as for quiet hours). Recipients are the users delivery could reach
(`usersWhoCouldReceive`); those whose midnight is the same instant share one
send and one history row, and one instant is one broadcast. A send's row keeps
its recipients, so a zone change does not send it again; quiet hours hold the
push but the row still claims it, as for every event
(`src/lib/polling/upcoming.ts`). Episodes count down to their airing. The daily
"Upcoming" digest goes out on the first poll at or after its hour, once per app and
day: Redis keeps which apps it has had, and without Redis it keeps to its hour.
Service reachability (`src/lib/polling/service-reachability.ts`) keeps
`PollingState.lastReachable` as the state the alerts last reported: a failing
probe flips it to down, with a `serviceDown` alert, only after the service has
failed every probe for `AppSettings.serviceDownAlertDelaySecs` (default 120,
0 = the first failure). So `serviceRestored` follows only a sent `serviceDown`,
apart from a service that was already down when it was first seen. When the
run of failures began is kept in memory, so a restart starts the wait again.
Sonarr, Radarr and Prowlarr health (`src/lib/polling/health-transition.ts`)
keeps `PollingState.lastHealthHash`: a changed, non-empty list sends
`healthWarning`; an empty list after one with issues sends `healthRestored`
once it has stayed empty for two minutes (in memory, like the reachability
wait). Until then the stored hash keeps the list with issues, so a check that
clears and returns inside the wait sends nothing. Issues found at an instance's
first poll are recorded without a warning (`unwarned:` before the hash), so
their all-clear is silent too. The Sonarr, Radarr and Lidarr
pushes open that instance's health sheet on Settings → Service status
(`/settings/status?health=<service>&instance=<id>`), read through
`/api/{sonarr,radarr,lidarr}/health` (admins, or `notify.health` with that
library's view), rebuilt from source, type, message and an https help link.
Migration `20261124140000_health_restored_preferences` gave every device
preference and channel the choice it had for `healthWarning`, including a
`healthRestored` row still as `ensureNotificationPreferences` wrote it (on,
`createdAt` = `updatedAt`); a row its owner changed stays. A settings import
of an older file does the same as for `upgraded` below (marker
`healthRestoredEvent: true`; `LATER_EVENTS` in
`src/lib/settings-import/notifications.ts`). A Service status link whose
service doesn't match the instance's type opens that instance's own health,
or nothing.
For admins the same sheet (and a Prowlarr row's) adds the app's version,
scheduled tasks and recent warnings, through the admin-only
`/api/admin/arr-system/{status,tasks,tasks/[id],logs}?instanceId=` routes
(`src/lib/server/arr-system.ts`): the instance is looked up by id and its own
type picks the client. Run now sends only the task names in `RUNNABLE_TASKS`
(`src/lib/arr-system.ts`); update checks, recycle-bin and history clean-up,
import-list sync and Lidarr's folder rescan are left out. Log entries are
rebuilt from id, time, level, logger, message and exception, each redacted
(URLs to origins, credentials, magnets, the instance's key, bare 32-hex words)
and then cut short. The version check never installs anything, and no push
announces an app update.
The sheet's Tasks tab ends with Restart and Shut down
(`/api/admin/arr-system/power`, each after a confirmation), and its Backups tab
lists the app's backups (`/backups`, rebuilt from id, name, type, size and time;
never the app's path). Download, Restore and Delete (`/backups/[id]/download`,
`/backups/[id]/restore`, `DELETE /backups/[id]`) and Restore from a file
(`/backups/upload`) take the admin's password and, with two-step sign-in on, a
code (`confirmAdminStepUp`); restore and delete also take a typed word, checked
again by the route. The backup is looked up by id in a fresh list, and its file
path is rebuilt from the checked type and name. A download streams through
with `no-store` and no logged body (the zip holds the app's API key and every
password it keeps). An uploaded file is refused above
`BACKUP_UPLOAD_MAX_BYTES`: the request proxy keeps only 10 MiB of a body and
silently drops the rest, so the route also requires a `Content-Length` within
that. It must be a zip holding this app's own database (another app's backup
would swap in that app's `config.xml`), and goes to the app from memory. A
restore restarts the app, as the app's own page does. Each step is a
`SERVICE_UPDATED` security-audit row naming the step and the backup. A restore
or delete the app took but never answered (a timeout, a proxy cutting the
connection) may still have happened, so it is recorded as sent with no answer
and the admin is told so (504); one that never reached the app is not
recorded. Restart and shutdown take no password, so the power route accepts
JSON only (a cross-site form can't send it without a preflight).
One upstream failure must not cancel every other source. Sonarr, Radarr, and
Lidarr instances share two polling slots per cycle; an instance that fails twice
in a row is skipped (without taking a slot) for 30 seconds, doubling to 5
minutes from the start of the failing cycle, until it answers again or its
connection is edited. Cache warming skips that library meanwhile. Skips still
show as failures in the polling status, with the last error.

Cleanup scheduling lives separately in `src/lib/cleanup/scheduler.ts`. Timers and
polling singletons are stored safely across development hot reloads, and shutdown
waits up to 30 seconds for in-flight polling/cleanup work to drain before process
exit.

## Authentication and Authorization

Helprr uses a signed `helprr-session` JWT containing a database session id. The
JWT's user/role fields are hints only. Authoritative checks in `src/lib/auth.ts`
reload the database `Session` and related `User`; revoked sessions, expired
fixed-lifetime sessions, ownerless sessions, and pending/disabled users fail
closed. A session whose stored `lastSeenAt` is older than the 14-day idle
timeout (`src/lib/session-policy.ts`) is refused and revoked on that request.
`lastSeenAt` is written at most once every five minutes per session, so normal
requests do not each write to the database.

A 401 that means "no valid session" is made by `sessionEndedResponse()` only, which
marks it with the `x-helprr-session-ended` header. The signed-in shell wraps
`window.fetch` once (`watchForEndedSession`), so any request that gets a marked 401
opens Login with the current page as `next`; new code needs nothing for that. A 401
without the mark (a wrong password, an API token) and an outage (5xx, no answer) end
nothing. Overlay entries leave the browser's history first (`afterOverlayHistory`): a
dialog closing on the refused request steps back, which would stop the page load. Pages
opened with a dead session go through `redirectToSignIn`, which reads the path the proxy
puts on the request. While a page is dirty or a field someone typed into is still on screen, a
message with a Sign in button is shown instead. `ended-session-source.test.ts` lists
every other 401 with its meaning.

A sign-in proxy in front (Authelia, Cloudflare Access) answers a fetch with a redirect to
its own site once its session ends, which the browser reports as a network failure. So
when a request fails that way, `signInProxyAsks` (`src/lib/sign-in-proxy.ts`) asks
`/api/health` without following redirects; a redirect means the proxy wants a sign-in,
and the page is loaded again, past the service worker's saved pages, so the proxy can ask
for it. At most once a minute, so a proxy that keeps refusing cannot loop the page.

This database reload means role, status, and capability changes take effect on
the next request without waiting for the 30-day JWT to expire. The proxy in
`src/proxy.ts` (Next.js 16's renamed middleware, on the Node.js runtime)
provides the fast cookie boundary, login redirect, CSP, and security headers,
but route handlers still perform authoritative checks.

Permissions use code-defined admin/member templates plus per-user delta maps in
`User.permissions`. Admins allow all. Member defaults are explicit, and an
unknown or newly added capability is denied until intentionally granted.

A read that pages under different capabilities depend on is gated with
`requireUserAnyCapability` (for example quality profiles, read by the library
pages under `*.view` and the add pages under `*.add`), so gating it never breaks
a page a member can already open. `get-route-capability-matrix.test.ts` assigns
every GET route exactly one policy and fails when a route and its declared
policy drift apart.

List routes read `page`, `pageSize`, `skip`, `take` and `limit` through
`src/lib/pagination.ts` (`parsePageParams`, `parseSkipTake`, `parsePageNumber`
for AniList and TMDB page numbers, or `parseInt32` with a maximum), so a
hand-written query string cannot ask the database or a service for an unbounded
page or a deep offset. Invalid values fall back to the
route's default and out-of-range ones are clamped. `route-pagination-guard.test.ts`
fails when a route reads one of these parameters another way and is not listed
there with the reason it is bounded.

The same rule covers pages that several sections link to. Discover title,
person and collection pages, and their routes, accept any capability in
`TMDB_TITLE_PAGE_CAPABILITIES` (Discover, Movies, Series, Recommendations,
Watchlist); Anime detail pages accept `ANIME_DETAIL_PAGE_CAPABILITIES`. The
Discover and Anime home pages, the Anime schedule and explore pages, and their
list routes need `discover.view` / `anime.view` themselves. The global
search's TMDB scope also needs `discover.view`, except for a member who can
create requests (with Seerr connected) and open the title pages: TMDB search is
their only way to find a title to request. `canUseSearchProvider` holds that
rule for both the palette and the provider route.

Each app's titles are its library's, so they also need that library's view
(`series.view` for Sonarr, `movies.view` for Radarr, `music.view` for Lidarr)
wherever they surface outside /series, /movies and /music. `visibleArrSources`
in `src/lib/arr-visibility.ts` is the one rule: Activity's queue, Needs import,
history, wanted and blocklist (`activity.view`) and their badge, the dashboard's
Recently added, the Calendar and its feeds, the random pick, the owned titles in
Recommendations, past activity in global search and the manual downloads list leave out an app the user may not
see, without asking it; queue, history, blocklist, manual-download and
manual-import actions on its items are refused (`activitySourceForbidden`), and
its release, rename, command and download-client routes need the view beside
`activity.manage`. Sending a manual download needs the view as well as the add
capability (`maySendManualDownload`). The status API counts and lists downloads and releases only
of the apps the token's owner may see. An answer with an app left out is cached
under its own key (`hiddenArrKey`), since its totals differ from the full one.
A user's own reminders stay on their Calendar unless they read a hidden library.
The pages offer no source, type or instance filter for a hidden app
(`useVisibleArr`). Whether a title is already in the library stays visible in
Discover, Anime and requests; only the link to it goes.

Notifications follow the same rule for all three libraries. A push or channel
event whose metadata `source` is `sonarr`, `radarr` or `lidarr` (download
started, failed or imported, manual import required, upcoming, that app's
health) reaches only recipients who hold `series.view`, `movies.view` or
`music.view`, on top of the event's `notify.*` capability
(`sourceCapabilities` in `src/lib/notification-service.ts`). An event that
covers several apps lists them in `includesSources` and needs all of their
capabilities. The activity digest is one such: the full digest lists the
libraries its window has rows from, and active users who may not see all of
them get a digest built without the hidden ones instead, one per combination
(dedupe key such as `…-without-music` or `…-without-series-movies`, targeted at
those users). Admin-only events in the window work the same way: the full digest
is then marked `includesAdminEvents` and goes to admins only, and members get one
without them (`…-without-admin-events`). So do health alerts, for people without
`notify.health` (`includesHealth`, `…-without-health`). The full digest's row ends the window,
so it waits until the others are recorded, and an admin's notification list
(`historyScope`) shows only the full one. A scheduled alert on a Sonarr, Radarr or Lidarr title needs the
same capability when it is refreshed and when it is due: without it the
reminder is cancelled and the alert stays active. Later release reminders are
planned again once the owner has it back; a custom-date reminder is checked only
when due, so one cancelled then is not sent later. Previewing, creating and
editing such an alert answer with that library's titles and dates, so they are
refused (403) without it too, and an imported one gets no reminders
(`maySeeAlertLibrary` is the one rule for all of these). TMDB, TVDB
and AniList alerts need none: a TMDB or TVDB alert takes its dates from the
library copy only while its owner may see that library, and from TMDB otherwise,
without reading Radarr or Sonarr.

Stored service API keys and custom header values never leave the server; the
settings API returns a mask: `****`, with the first and last four characters
around it only for a secret of 24 characters or more. A mask sent back (also the
older one, which showed the ends of anything over 8) means "keep the stored value", and
is honoured only with the URL that value was stored for. Testing or saving a
connection under another URL needs the secret typed again, and a URL change drops
stored headers the request does not carry. Otherwise managing instances would be
enough to read a key by pointing its connection at another address.

The addresses Helprr reaches the services at are for those who manage the connections
(`settings.instances`). `GET /api/services/health` tells everyone else that a service is down, without the
probe's error, which names its host and port.

For the same reason the service clients do not follow a redirect to another
host. The HTTP library drops `Authorization` and `Cookie` when a redirect leaves
the host, but not `X-Api-Key`, custom headers, or the body of a 307 or 308,
which for a sign-in is the password. `refuseRedirectToAnotherHost`
(`src/lib/redirect-guard.ts`) is passed as `beforeRedirect` to every client that
carries a credential; the same host and port is still followed, including an
upgrade from http to https. A connection whose URL redirects elsewhere fails
until the URL is corrected.

Local passwords use scrypt. New and reset passwords require at least 15 Unicode
code points, while existing compatible hashes remain verifiable. A local login
that verifies a hash weaker than the current scrypt parameters stores a fresh
current-policy hash, replacing only the hash it verified, so a later cost
increase reaches every active account without a reset. A stronger stored hash
is kept. A user may have
no local hash when Jellyfin is the only login method. Signing in with Jellyfin
also connects that member's playback credential; see "Jellyfin Identity and
Playback Credentials" below.

`APP_PASSWORD` seeds the bootstrap admin only when a hash is needed; ordinary
login checks `User.passwordHash`. Without `APP_PASSWORD`, the first admin is
created in the browser at `/setup` (`src/lib/first-admin.ts`). That screen and its
routes (`GET /api/setup/state`, `POST /api/setup/admin`) are open only while the
`User` table is empty and `APP_PASSWORD` is unset (while no account has a way to sign in,
`GET` also gives the reason `APP_PASSWORD` was refused, for `/login`); the answer is latched per
process once a user exists, and no app path empties the table again. The claim
creates the row with the fixed `BOOTSTRAP_ADMIN_ID` in a transaction that re-checks
the table, so the primary key decides a race. It requires same-origin JSON: with
`APP_ORIGIN` set the `Origin` must equal it, otherwise `Origin` must match `Host` and
be a local address (IP, `localhost`, single-label, `.local`, `.lan`, `.home.arpa`,
`.internal`), which rules out DNS rebinding. The residual case is a single-label
name completed through a hostile network's wildcard search domain; `APP_ORIGIN`
closes it. It is rate-limited per IP when a trusted
proxy gives one, and to ten claims a minute per process. On boot the bootstrap
admin is renamed to `HELPRR_ADMIN_USERNAME` only when that variable is set, so a
name chosen at `/setup` survives a later `APP_PASSWORD` reset. An admin password change through Settings ->
Users updates the hash and revokes all active sessions for the target in one
transaction. A user's own change through Settings -> Account (`POST /api/me/password`)
checks the current password behind the same IP, per-username and global throttles as
sign-in (a wrong one counts as a failed sign-in and returns 403, since the client sends
every 401 to Login), then writes the hash and revokes every other session of that user in
one transaction; the current session stays valid without a new cookie. Accounts without
a local password (Jellyfin-only) get 409.

Settings -> Account also lets a user delete their own account (`DELETE /api/me`). The
user comes from the session only; an id in the body is ignored. A local account
re-enters its password behind the same throttles as a password change; a Jellyfin-only
account enters its Jellyfin password behind the same throttles, checked against Jellyfin
as the linked Jellyfin user (its name looked up by id; a sign-in that lands on another
Jellyfin user is refused, and an unreachable Jellyfin answers 502 and counts nothing).
In one transaction it takes the last-admin guard lock (for
an admin), locks the user row only if it is still the account just confirmed (same hash,
Jellyfin link, role and status, this session still live), then runs the same guarded delete and cascade
as Settings -> Users (`deleteUserUnlessLastAdmin` in `src/lib/user-deletion.ts`). Every
change that can remove an active admin (delete, demotion, disable) takes the same
transaction-scoped advisory lock before counting the admins left, so two of them cannot
both pass the guard. The self-delete writes `USER_DELETED` with the user as actor and
clears the cookie. `GET /api/me/export` is the matching "Download my data": the user's
own rows, by named columns, never a hash, token, push endpoint or key, session id or
another user's rows. It includes the recommendation ratings and "Not interested"
events (not impressions, clicks or plays), the stored taste profile, and the per-video
seen/hidden flags of YouTube and Twitch videos.

Invite and password-reset links (`src/lib/password-links.ts`, table `PasswordLink`,
one row per user) let a person set their own local password. An admin makes one in
Settings -> Users: creating a user with `invite: true` makes a `pending` user with no
password plus an invite in one transaction, and `POST /api/users/[id]/password-link`
makes an invite for a pending user or a reset for an active user with a local password
(409 for disabled and Jellyfin-only accounts). The token is 32 random bytes, returned
once in that response (never logged), and only its SHA-256 is stored; a new link
replaces the row, which ends the old one, and `DELETE` revokes it. A PATCH that sets a
password or changes status also ends it. A link is `/invite#<token>` on the configured
`APP_ORIGIN` (sent with the token as `origin`, or `linkOrigin` on user create), or on
the admin page's own address when `APP_ORIGIN` is unset; a set but invalid
`APP_ORIGIN` makes no link (500, and no invited user is created): the token is in
the fragment, which browsers never send to a server. The public `/invite` page (excluded
from the service worker's page cache, served with `Referrer-Policy: no-referrer`) reads
`location.hash` once, replaces the URL with `/invite` (one tick later, through the router's
`replaceState` hook) so the token leaves the address bar and the tab's Back history, and
posts the token in a JSON body to `POST /api/invite/state` and
`POST /api/invite/accept`; the proxy exposes exactly those three paths. Both routes are
JSON-only behind their own throttles (`src/lib/invite-rate-limit.ts`), apart from
sign-in's so junk links cannot lock anyone out of signing in: a 10/min per-IP bucket
(trusted proxy only) and a global backstop of 30 failures per 15 minutes, where malformed
bodies and unusable links both count. The per-IP bucket runs before the body is read, so
it limits junk bodies too. The trade-off, as for sign-in's global backstop: a caller who
keeps sending bad links can hold the invite page at 429, but never sign-in. Every unusable link gets one 404 answer (unknown,
malformed, expired, used, revoked and wrong-state alike) and an `INVITE_LINK_FAILED`
audit row with no token, coalesced per coarse IP and minute. A link works until `expiresAt` (7 days for an invite, 24 hours for a reset) and only
while the user is still `pending` (invite) or `active` (reset). Accepting runs one
transaction: a conditional user update on that status (password, `active`), a delete of the
link matching its id and hash (single use; a race loser rolls back), and a revoke of every
session of the user; then it signs the browser in. Making, replacing, revoking and using
links are security audit events. `HELPRR_ADMIN_PASSWORD_RESET=true` is a separate startup recovery
path for the bootstrap admin: in one transaction it sets the password from `APP_PASSWORD`,
deletes the admin's password link, calendar feed link and API tokens, turns off two-step sign-in (secret
and recovery codes, with an `MFA_DISABLED` audit row when it was on), and revokes every
session of the admin (and any
owner-less legacy session, which the startup attach would otherwise hand to the admin). It
does this on every start while the flag is set, so remove it after one boot.

Two-step sign-in (`src/lib/totp.ts`, `otpauth` for RFC 6238): optional per user, for
accounts with a local password. `User.totpSecret` is enc:v1 (the Jellyfin-token cipher, via
`twitch/token-cipher.ts`); it counts only once `totpEnabledAt` is set, so an unconfirmed
setup changes nothing. With it on, a right password (or Jellyfin sign-in) returns no
session but a 5-minute HS256 "MFA pending" JWT with its own audience and no `sid`, so
`decodeToken` never accepts it. It is bound to the user by an HMAC stamp of the password
hash, Jellyfin link and `totpEnabledAt`, so any of those changing ends it.
`POST /api/auth/login/totp` checks it, applies the sign-in throttles keyed on the account,
spends the token's `jti` in Redis (`SET NX`, fail closed), then verifies a code (±1 step)
and uses it up in the same conditional write (`totpLastUsedStep < step`) and makes the
session. The token is claimed before the code is used, so a claim Redis refuses never costs
a recovery code; a wrong code (or a failure while using it) deletes the claim again for the
next try. The first step no longer clears the username backoff or IP bucket
for these accounts, so a known password cannot reset them between code guesses, and every
wrong code counts (no repeat-guess dedupe). Before a code is checked, one Redis script
counts the attempt atomically: 10 authenticator codes per account per fixed hour (sign-in,
enable and disable share it; cleared when a code passes; recovery codes skip it, so someone
with only the password cannot lock the owner out of them) and 5 per pending token, and it
answers "expired" for a token already used, so a retry after a lost response burns no code.
A password-reset link for such an account sets the password and makes no session; a reset
link made after two-step sign-in was turned on (not an older one; an admin's own link for
their own account counts too, owner decision 2026-11-07) also turns it off in the same
transaction (`MFA_DISABLED`, `reset-link`, with the admin who made the link as the actor,
or none when that account is gone, and the owner as the target; the row's network and
user agent are those of whoever used the link). An admin can turn off another
user's two-step sign-in (`DELETE /api/users/[id]/totp`), which ends every session of that
user in the same transaction; that route refuses their own, which needs the password and a
code. A reset link an admin makes for their own account also removes it when used, so
while their two-step sign-in is on, `POST /api/users/[id]/password-link` for themselves
needs `currentPassword` and `code` (an authenticator or recovery code), checked by
`confirmPasswordAndSecondFactor` (`src/lib/server/confirm-password.ts`), the same check and
throttles as turning it off: the sign-in throttles, the hourly code cap, a wrong one counted
as a failed sign-in, a recovery code used up (`MFA_RECOVERY_CODE_USED`, `reset-link`).
Without both it is 403 (`needsSecondFactor`), so a stolen session alone cannot remove the
second factor. The self link is made holding the user row (`FOR UPDATE`) and re-reads
`totpEnabledAt` there, and turning two-step sign-in on (`/api/me/totp/enable`) deletes any
reset link the user made for themselves in its transaction (`RESET_LINK_REVOKED`, `totp`),
so a link racing the turn-on cannot outlive it; under the lock the link also needs the same
`totpEnabledAt` the password and code were checked against. Links for members need neither.
Giving admin needs a step-up (owner decision 2026-11-07, round 9): creating a user with role
`admin` (`POST /api/users`), making a user admin, or setting another admin's password or
Jellyfin link (`PATCH /api/users/[id]`), and a reset or invite link for another admin
(`POST /api/users/[id]/password-link`) need the acting admin's `currentPassword`, plus a
`code` (authenticator or recovery code) while the acting admin's two-step sign-in is on.
`confirmAdminStepUp` checks them with `confirmCurrentPassword` /
`confirmPasswordAndSecondFactor`: the same throttles, code cap, failed sign-in records and
`MFA_RECOVERY_CODE_USED` row (`create-admin`, `make-admin`, `admin-credentials`,
`admin-link`). Missing ones are 403 with `needsStepUp` and `needsCode`, so Settings -> Users
asks for them inline; an acting admin with no Helprr password (Jellyfin-only) is refused.
Members, demotions, other edits of an admin and your own account are unchanged. Making
someone admin ends their outstanding link (made without the step-up) in the same
transaction (`passwordLink` in `USER_UPDATED`). A role, password or Jellyfin change writes
only to the role it read (`where: { role }`, else 409), and a link for someone else is made
holding their row (`FOR UPDATE`) and refused (409) if they became admin meanwhile, so a
concurrent promotion or demotion cannot skip the check. Round 10 (owner decision
2026-11-07) adds, through the same helper (its `action` names the step in the message):
giving a member the Admin template (`PUT /api/users/[id]/permissions` with
`template: 'admin'`, or reaching every capability another way: re-applying it over
turned-off ones, a reset, or toggles; or `POST /api/users` with a member role and that
template; `admin-template`), turning an admin back on from disabled or pending
(`enable-admin`), turning off another
admin's two-step sign-in (`DELETE /api/users/[id]/totp`, body `currentPassword`/`code`;
`admin-two-step-off`; a member's is unchanged), a settings import with a `users` section
(`import-users`, any section present) or a Jellyfin entry that adds Jellyfin or gives it
another address or key (`import-jellyfin`), and adding Jellyfin or changing its address or
key in `POST /api/services` (`jellyfin-connection`), which is admin-only whatever
capabilities a member holds (a member may still re-save it unchanged). Deleting the
Jellyfin connection (`DELETE /api/services/[id]`) and setting or changing its external URL
(`POST /api/services`, `PUT /api/services/external-url`, which also clears it) are
admin-only too, with no step-up; a member's save carrying the stored external URL writes
nothing. Each write applies
only to the role (and template, or Jellyfin address and key) it read, else 409. Any status
change ends every session of the user in the same transaction (a disable, so turning the
account back on does not revive them; turning it on, for sessions left from an older
disable), counted in `USER_UPDATED`. A new Jellyfin address (or Jellyfin added) ends every
session of each Jellyfin-linked account except the acting admin's, and clears every
member's stored `User.jellyfinToken`, which was for the old server
(`revokeJellyfinLinkedSessions`, in the same transaction as the write, last in an import):
a session does not record whether it came from Jellyfin sign-in, and Jellyfin sign-in only
signs in linked accounts, so this is the precise set the session model supports. It is
audited as `SESSION_REVOKED` on the service, `count` sessions, `fields: ['url', 'accounts: N']`.
Turning it on can
also end the user's other sessions (`signOutOtherDevices`). Ten
80-bit recovery codes are stored as SHA-256 (`RecoveryCode`, deleted on use) and still work
after a `JWT_SECRET` change, when the secret no longer decrypts. Setup needs the current
password; turning it off needs the password and a code. Settings export never carries
either. Audit: `MFA_ENABLED`, `MFA_DISABLED`, `MFA_RECOVERY_CODE_USED`, and a wrong code as
`LOGIN_FAILED` with method `totp`.

Trusted-header sign-in (`src/lib/trusted-auth.ts`, `POST /api/auth/trusted`): off unless
`HELPRR_TRUSTED_AUTH_HEADER` and a valid `HELPRR_TRUSTED_AUTH_SECRET` (32+ printable
non-space ASCII, not a placeholder, not `JWT_SECRET`) are both set; a bad value turns it
off with a startup warning naming the variable, never stopping startup. Addresses are never
trusted (route handlers cannot see the connecting address, and `X-Forwarded-For` is the
visitor's): the proof is the shared secret in `HELPRR_TRUSTED_AUTH_SECRET_HEADER`
(default `X-Helprr-Proxy-Secret`), compared with `timingSafeEqual` on SHA-256 digests.
The login page asks `GET /api/auth/trusted` (`{ enabled, signedOut }`) and then POSTs once.
After a sign-out it does not: `POST /api/auth/logout` sets `helprr-signed-out` (HttpOnly, a
day, not a secret; `src/lib/signed-out-marker.ts`), so the page shows "Signed out" and waits
for a tap on Sign in, which POSTs once. The marker only stops the automatic attempt: the
POST never reads it, and every successful sign-in (password, code, Jellyfin, proxy, first
admin, invite or reset link) clears it. The POST
is same-origin JSON only (a JSON content type needs a CORS preflight Helprr never grants,
and a `Sec-Fetch-Site` other than `same-origin` is refused), behind the sign-in throttles: a
missing secret header counts as a malformed request (401, so the page quietly shows its
form), a wrong one as a global failure plus `LOGIN_FAILED` method `trusted-header-secret`
with the name masked. A missing secret is checked before the IP bucket, so the login page reached some other
way spends no attempts. With the right secret the named user must be the exact username,
as at password sign-in (Prisma's `mode: 'insensitive'` is an unescaped `ILIKE`, and case
folding would let a proxy's `Admin` in as `admin`); the per-name backoff is skipped, since
the proxy vouched for the name. A disabled or pending account or none is `LOGIN_FAILED`
method `trusted-header-no-account`, and nothing is ever provisioned. Header names HTTP,
Next.js or Helprr already use (`Cookie`, `User-Agent`, `X-Forwarded-For`, `Range`, `If-*`, `sec-*`, …) are
refused at config time. Success makes a normal session (`LOGIN_SUCCEEDED`, fields
`['trusted-header']`) without two-step sign-in: the proxy's sign-in is the second factor.
Its JWT carries the username in claim `tu` and an HMAC stamp of the proxy secret in `ts`
(`src/lib/trusted-session.ts`): the request proxy and `decodeToken` refuse it unless
trusted-header sign-in is still validly on with the same secret and the user header still
names exactly that user, so a sign-out at the proxy, another user signing in there, a
changed secret or the feature turned off refuses it on the next request (the row is not
revoked: restoring the same config makes it work again). The stamp is an HMAC under
`JWT_SECRET`, so a holder cannot test guesses at the proxy secret against it. Server auth
also refuses it once the account's username is no longer `tu`. Logout still revokes such a
session: the request proxy lets `/api/auth/logout` through without the binding, and
`getCurrentSid` checks only the signature. Only sessions made this way are bound; a
password session on the same browser is not.
The logger redacts the configured secret wherever it appears and the default header name
as a key; request headers are never logged.

Generated secrets: with the bundled Compose file, a short-lived `helprr-init`
service (`docker/init-secrets.sh`, the app image run as root with no network) makes
what `.env` does not set, once, on the fixed-name `helprr-secrets` volume: a root-only
master per value (`jwt_secret` and the time it was made, `vapid_keys` holding both
push keys, `postgres_password`, `redis_password`), published with `ln` so two runs at once never both write one
and never regenerated while it exists, plus per-reader copies in `app/` (the image's
`nextjs` group) and `worker/` (`TWITCH_PGID`). Readers own nothing in the volume:
folders are `root:<group>` 0750 and copies `root:<group>` 0640, staged in a per-run
root-only folder and moved in, so a reader cannot plant a link the root init would
follow; the app mounts the volume read-only. A value set in the environment always
wins, its stale copies are removed, and the VAPID pair is all or nothing. `docker-entrypoint.sh` exports the app's copies
before migrations and `node server.js` only when the environment has none, so the
proxy, startup validation and every token cipher see one value; the worker loads its
`JWT_SECRET` copy first thing in `main.ts`. An older Compose file has no init and no
volume, so the app never generates into its container layer and the environment must
provide the values, as before. `update.sh` runs the init (it never regenerates) before
replacing the app, and `backup.sh` saves the volume beside each dump as
`<dump>.secrets.tar`. When the generated JWT secret is younger than some user (the
volume was lost), the app warns at startup and on **Settings -> Status** for 14 days:
stored tokens are unreadable and every session ended. The same warning shows, wherever the
secret comes from, when a start cannot decrypt the stored `enc:v1:` values
(`checkStoredSecretsAtStartup`, run in the background once the database answers). One
readable value keeps it quiet, except that a Jellyfin or AniList token, which a new sign-in
stores under any secret, does not outvote two or more other values that all fail. An
unreadable AniList token alone says nothing (a settings import can bring one from another
install), and Twitch's app token does not count: it renews itself.

Start with no `.env`: `POSTGRES_PASSWORD` and `REDIS_PASSWORD` are generated the same
way when unset, so `docker compose up -d` with only the Compose file runs Helprr.
Postgres and Redis run as root at start (both then drop to their own user: Redis's
wrapper gives `/data` to uid 999, then starts through its image's
`docker-entrypoint.sh`, which drops root) and Redis's group is 1000, the worker's
default group, so they never mount `helprr-secrets`: each gets a root-only copy
(0600) of its own password on its own small volume
(`helprr-db-auth`, `helprr-redis-auth`), which init rewrites from the master on every
run. Their Compose entrypoints read the copy only when the environment has no
password and refuse to start when there is neither; the official image's
`POSTGRES_PASSWORD_FILE` is not used because it exits when `POSTGRES_PASSWORD` is also
set. Postgres reads the password only when it creates the database, so removing a
password from `.env` later does not change the database's password: keep `.env`
once it exists. The app gets `DATABASE_URL=${DATABASE_URL:-}` and builds the default
URL in `docker-entrypoint.sh`: an explicit URL, else `POSTGRES_PASSWORD`, else the
`app/` copy (generated passwords are hex, so nothing needs encoding); `REDIS_PASSWORD`
likewise. The worker builds its URL in the same order at the top of `main.ts`. The
development Compose file keeps requiring its explicit values.

Importing apps from Seerr and Prowlarr (`src/lib/service-import.ts`, admin only): Seerr's
`/settings/sonarr|radarr` return each server's API key, Prowlarr masks every key. Keys
never reach the browser; an import looks Seerr's key up again on the server and sends it
only to the exact address Seerr holds (scheme, host, port, path), else a typed key is
needed. To find an address Helprr can reach, the list sends credential-free `GET /ping`
requests (2.5 s, redirects not followed, exactly 200) to the addresses those apps hold,
the same port on Prowlarr's own host, and `host.docker.internal`. A changed Seerr or
Prowlarr config can therefore make each admin listing touch other addresses, learning
only whether they answered: the same trust as an admin-configured connection.

Public proxy exceptions must remain narrow. Liveness, readiness and the
first-admin screen and routes are exact paths, not prefixes. Share-target handling is public at the proxy only so
its route can preserve the incoming payload while applying its own auth check.

The calendar feed (`GET /api/calendar/feed.ics`, Calendar -> Subscribe in
Calendar) is an exact public path too: calendar apps send no session. Its
credential is a named `CalendarFeedToken` link (`src/lib/calendar-feed/token.ts`),
up to 10 per user, each with its own stored filters (type, instance, monitored
only): 32 random bytes sent as `?token=`, of which only the SHA-256 is stored, so
the link is shown once when made (`POST /api/calendar/feed-token` with a name and
filters, `calendar.view`). Turning one off deletes its row
(`DELETE /api/calendar/feed-token/[id]`, own links only, 404 otherwise); both are
in the security audit. The single link from before named links became one named
"Calendar" with no stored filters; its URL's `?type=&instance=&monitored=` still
apply, and on any link they can only narrow its own filters. Movie and album
releases are all-day events on their release day: Radarr and Lidarr send a day
as its UTC midnight, so the day is that value's UTC date in every zone
(`src/lib/release-day.ts`, shared with the Calendar page, the Dashboard widgets
and the daily digest; read as an instant it fell a day early west of UTC). The
feed's window is whole days in the link owner's time zone (`UserSettings.timeZone`,
Settings -> Preferences -> Your time zone, when set and valid, else the app's,
`AppSettings.timeZone`, Settings -> Preferences -> Timezone), and a release is in
it when its day is one of those days (`/api/calendar` does the same in the zone the
Calendar page sends, the browser's); episodes stay timed in UTC. A password change (own, an
admin reset, a reset link used, or the `HELPRR_ADMIN_PASSWORD_RESET` startup
reset), an admin disabling the user, and a settings import that restores a
different password hash or status also delete it, in the same transaction as the
user update, so re-enabling an account does not bring an old link back. Taking
`calendar.view` away (Settings -> Users permissions, or an import) deletes them
too, so giving it back does not either. Each of these ends every link the user has. "Sign out other sessions" leaves it. Every fetch re-reads the
owner's status, role and capabilities: an unknown, replaced or malformed token, a
disabled owner and a missing `calendar.view` all get the same bare 404. Only then
is it rate-limited per token hash in Redis (30 per 15 minutes, failing closed
when Redis is down), so guessed tokens never create per-token keys. Behind a
trusted proxy (the sign-in client IP), a well-formed token that opens no feed
also counts against the client IP: after about 30 in 15 minutes that IP gets 429
for any token until the window ends. The cap is checked before the lookup and
counted after it, so a burst of parallel requests can overshoot it; reading it
fails closed (503) and refused requests do not extend the window, while counting
a miss is best-effort. There is no global backstop, so one client cannot lock
everyone's feeds, provided `TRUSTED_PROXY_HOPS` matches the proxies in front:
with too few hops every visitor shares the proxy's address and its cap. The feed asks the *arrs for unmonitored items too, so a link's own
monitored-only switch decides (links made before that switch worked were set to
monitored only by migration `20261126120000`, which is what they had served).
The token grants only that read; `type`, `instance` and `monitored`
query parameters narrow it the way the Calendar page's filters do and are
validated. The window is 30 days back to 180 ahead (whole days in that time
zone); episodes are timed events, movie and album releases all-day. The request
log redacts the token, but a reverse proxy's access log may keep it.

Personal API tokens (`ApiToken`, `src/lib/api-tokens.ts`; Settings -> Sessions ->
API tokens) open the read-only status API and nothing else. A token is `hlp_` and
32 random bytes (base64url); only its SHA-256 is stored, so it is shown once when
made (`POST /api/me/api-tokens` with a name, scopes and an optional expiry of 1 to
365 days; up to 10 per user). Making one needs the `api.tokens` capability ("Make personal
API tokens": admins, and members only when turned on for them in Settings -> Users). Its scopes are read capabilities from a fixed list
(`src/lib/api-token-scopes.ts`), and each must be one the owner holds when it is
made (403 otherwise). It is sent as `Authorization: Bearer hlp_…`, which the proxy
lets through only for `GET /api/v1/summary` and `GET /api/v1/queue` (exact paths)
and refuses with 401 on every other path and method, before any other rule, so a
public path or a session cookie never carries one elsewhere; without the header
those two paths are 401 too, so a session never opens them. No CORS headers are
sent and preflights are refused. Each request (`authorizeApiTokenRequest`)
re-reads the token and its owner: a missing, malformed, unknown, turned-off or
expired token, or an owner who is not active, is the same 401 with
`WWW-Authenticate: Bearer`, and counts against the client IP behind a trusted
proxy: after 30 refusals in 15 minutes that IP's refused tokens get 429 instead
(reading the cap fails closed; refusals while held do not extend it). The cap is
applied only to refusals, after the lookup, so a stale widget's old token never
locks a live token on the same IP out. A live token is rate-limited by its hash
(300 per 5 minutes, failing closed), and only the scopes the owner still holds
are used; none left, or an owner who no longer has `api.tokens`, is 403. A role or
capability change therefore narrows or stops a token on its next request without ending it (Settings shows which scopes are not used now). A
password change (own, an admin reset, a reset link used, or the
`HELPRR_ADMIN_PASSWORD_RESET` startup reset), an admin disabling the user, a
settings import that restores a different password hash or status, and deleting
the user end every token the user has, and so does "Revoke all other sessions"
(`POST /api/sessions/revoke-others`); an admin turning off two-step sign-in does not. A token is made only while the creating
session is live, in a transaction that holds its row, so a password change either
deletes it or ends the session first. The first use from a network a token has
not been used from (the coarse IP, or `unknown` without a trusted proxy; the last
20 are kept per token) is an `API_TOKEN_NEW_NETWORK` audit row; making and turning
off a token are `API_TOKEN_CREATED` (with the scopes) and `API_TOKEN_REVOKED`,
with the token as the target (type `api-token`, its id and name). A password
change, reset or disable that ended some, and the startup reset, are one
`API_TOKEN_REVOKED` row on the user with the count; a settings import that ends
them is covered by its `SETTINGS_IMPORTED` row. Admins see a user's tokens (never a
hash) in Settings -> Users (`GET /api/users/[id]/api-tokens`) and turn one off there
(`DELETE /api/users/[id]/api-tokens/[tokenId]`, 404 for another user's token): an
`API_TOKEN_REVOKED` row with the admin as actor, the owner as target and fields
`['admin', <token name>]`. The status API
(`src/lib/status-api.ts`) is a public contract, versioned in the body: the summary
holds one section per scope the token may use (downloads from qBittorrent, the
queue size, free space on the disks of the apps whose view scope it has, the next
three releases, active Jellyfin streams, unread alerts), null when that service is
not set up or did not answer (the queue count is null when any instance did not
answer, which `QueueResult.partial` reports), and leaves the rest out; it is
cached for 10 seconds per scope set, never when a section did not answer (alerts
are per user and live). The queue is the first 100 items of the combined
Sonarr/Radarr/Lidarr queue (page 1 of each instance), soonest estimated
completion first, with `partial`, without paths, download ids or indexers.
Responses are `no-store`. The request log never holds the header, and the logger
redacts `Authorization` by key and any `hlp_…` string. Settings exports never
include tokens.

### Saves from an older page

Some pages save their whole document, so one opened before somebody else's change would
silently undo it. They send back what they were opened with as `loaded`, and the route
compares it with what is stored and writes in one transaction with the row locked: when it
differs the answer is 409 and nothing is written (`src/lib/stale-save.ts`). This covers
member permissions, both cleaners with their rules, library cleanup, the bandwidth
schedule, low-space alerts and the Twitch and YouTube rules. `loaded` must be the copy the
unsaved edits started from, never one that a refetch brought in since. A client that sends
no `loaded` is not checked and the last save wins, so a new page of this kind must send
it. The upper part of the user dialog sends only the fields that were changed, and
`PATCH /api/users/[id]` leaves a field it is not given alone: `null` clears a link, a
missing one does not. Dashboard and Discover layouts are not checked on purpose: the dashboard saves itself
after every move, and a lost arrangement is seen at once and harms nothing.

### What one member may add

`takeUserQuota` (`src/lib/user-quota.ts`) counts what a signed-in user spends per
fixed window in Redis, and in the process without it, so unlike the sign-in limits it
never refuses because Redis is down. It bounds recommendation events, browser logs and
requests parked for approval:

- `POST /api/logs/client` takes a body of at most 128 KB and about 1 MB of log lines
  per user in ten minutes, since log files are deleted by age only. Over that it
  answers 413 or 429, and the refused body is never logged.
- A request parked for approval (`POST /api/seerr/requests` without
  `requests.autoApprove`) pushes to every admin. A member can have 50 waiting and try
  50 an hour (429), and one their waiting requests already cover (same title, 4K
  choice and seasons) is refused with 409. The checks and the insert run
  under a per-member advisory lock. The stored title is Seerr's; the client's is
  ignored, and without an answer from Seerr it stays empty.
- The options a member chose with a parked request (server, quality profile, root
  folder, language profile, tags) must be ones Seerr offers for that media type, 4K
  choice and server; a server's own defaults always count (`src/lib/seerr-choices.ts`,
  the rule the routes and the sheet share). Parking refuses others with 400. Approval
  checks the stored ones again, since the row may be older or Seerr may have changed,
  and answers 409 and keeps the row: from the notification button, which sends no body,
  the admin then has to open the sheet, which marks each such choice and waits for
  another. In the approval body `null` means Seerr's default, a missing field the
  stored choice, and a value that repeats the stored choice is checked like it; other
  values are the admin's and go to Seerr unchecked. If Seerr cannot list its options,
  both routes answer 503 and store or send nothing. A request without choices needs no check.
  A member with `requests.autoApprove` passes the same check before the request goes to
  Seerr. What an admin requests, or an approver chooses, goes unchecked.

`GET` and `PUT /api/settings` are readable by every user, so they leave out the fields
that have their own closed route: database backups, low-space alerts (which name mount
paths) and the bandwidth schedule.

## Jellyfin Identity and Playback Credentials

Helprr holds two different Jellyfin credentials per member, and the split is
deliberate.

`ServiceConnection.apiKey` is the admin API key and serves every **read**.
Catalog, resume, watch-status, and next-up calls pass an explicit `userId`
parameter, so the key reads any member's data scoped to that member. Reads stay
on the key on purpose: a member's own token going bad must degrade playback
only, never blank someone's library.

`User.jellyfinToken` is the member's own Jellyfin access token and serves only
**playback**. This is not an optimization. Jellyfin resolves a session's user
from the token alone -- the `/Sessions/Playing*` models carry no `UserId` field
-- so an API-key session belongs to nobody. Before this split, every Helprr
session showed no user in the Jellyfin dashboard, `/Sessions/Playing/Progress`
was rejected on every tick, and Playback Reporting had nothing to attribute.
Resume state was correct then only because Helprr also wrote it out-of-band
through `POST /UserItems/{id}/UserData?userId=`. With the member's token, Jellyfin
saves the resume position from the session reports themselves, as it does for its
own clients (the latest report wins), so Helprr no longer makes that extra write.

Jellyfin has no impersonation endpoint, so an admin key cannot mint a member
token. Each member authenticates once themselves, either through "Sign in with
Jellyfin" (which stores the token as a side effect of logging in) or through
Settings -> Account, which posts to `/api/account/jellyfin/link`. That route
verifies the authenticated Jellyfin user matches the profile's existing
`jellyfinUserId` and rejects a mismatch, because valid credentials for a
*different* account would otherwise let a member watch and record history as
somebody else. A member with no link yet is auto-linked, guarded by the unique
index on `jellyfinUserId`. The route shares the per-IP, per-username, and global
backoff keys used by the login routes so it cannot be used to work around those
caps.

Tokens are encrypted at rest with AES-256-GCM under a key derived from
`JWT_SECRET`/`APP_PASSWORD`, marked by an `enc:v1:` prefix. The prefix means a
plaintext value written before encryption landed still reads back and is
re-encrypted on the next write. A token that cannot be decrypted -- typically
after a secret rotation -- is treated as absent rather than raising, so the
member is asked to reconnect instead of every playback request failing.
`toSafeUser` exposes only a boolean; the token itself never reaches a response.
Jellyfin signs the URLs in its playback negotiation with that token
(`TranscodingUrl` carries `ApiKey=`), so the `mediaSource` that
`buildHelprrStreamInfo` returns is limited to the fields the player reads, and
`mediaUrl` and the subtitle and attachment URLs are rewritten onto the media
proxy with token parameters stripped. The item beside it, and the catalog item
route's item and extras, pass through `withoutSourceLocation`: Jellyfin's
single-item endpoints return the server path and, for a remote source, its
address and request headers, and none of that is sent to the browser.

`JellyfinClient` takes the playback token beside the API key and **throws**
rather than falling back when it is missing, because silently signing a playback
call with the admin key is the exact defect this design removes.
`getJellyfinPlaybackContext` is the entry point for the JSON playback routes, and
`jellyfinConnectGateResponse` is where they answer
`409 { error: 'jellyfin_connect_required' }`; the media proxy resolves the member's
token itself and returns the same response. On the JSON routes both a missing
token and a missing identity link map to that one response, since connecting
also links. On the media proxy only a missing or rejected token does: an item
request from a member with no identity link fails the per-item access check
first and returns `404`.

Revocation has no push signal: a Jellyfin admin deleting the device in
Dashboard -> Devices invalidates the token silently. A `401`/`403` on any
playback call is therefore the only evidence, and the stored copy is dropped at
that point. The media proxy carries the token per HLS segment, so a mid-stream
revocation is caught there too.

Device identity matters in two places and they are not the same. A member's
token is minted against a stable per-account `DeviceId` derived from a hash of
the Jellyfin username, so members stop overwriting one shared device row in
Jellyfin's Devices view. Playback then presents that token with the *browser's*
own device id, giving one Jellyfin session per browser (browsers on the
`helprr-pwa` fallback share one). A token is accepted when
presented with a `DeviceId` other than the one it was minted against, which is
what makes a single stored token per member sufficient; that behaviour is
recorded as verified evidence in `docs/upstream-compatibility.md`.

### Player Queue and Next Up

`/Shows/NextUp` takes two narrowing parameters that are not interchangeable.
`ParentId` filters by **library**; `SeriesId` is the only way to ask for one
show. NextUp returns episodes, whose `ParentId` is their *season*, so a series
id passed as `ParentId` can never match a row and the call answers with an empty
list. `getNextUp` accepts both and `/api/jellyfin/catalog/next-up` exposes both;
every per-series caller must use `seriesId`.

The player's queue carries the **whole series** and the index carries the
position. jellyfin-web queues from the played episode onward and nothing before
it (`playbackManager.translateItemsForPlayback` filters the episode list with a
`foundItem` flag), which suits a player that only auto-advances. Helprr's player
has an episode panel, and a queue that begins at the current episode cannot show
one -- it reported a nine-item queue for a thirteen-episode show and marked row
one as playing. `resolvePlayable` therefore returns `{ items, startIndex }` and
`flattenPlayables` translates a caller's index into the flattened queue; the
series queue is capped at 500 episodes so one Play cannot become a
multi-megabyte payload.

"Add to queue" appends what an item holds, never a container: a series becomes
its episodes, a season only its own, an album its tracks. A container queued as
it stood was a row the player could not start. An addition belongs to the queue
it was asked for: a Play or a Stop discards one still being looked up, and a
Play that is still expanding its own container puts back, after the expansion,
whatever was queued in the meantime. While another item's start is in
flight the outgoing stream still belongs to the outgoing item, so nothing may
act on it as if it were the incoming one: a seek that restarts the stream waits
out the pending start, and the "has reached its start offset" flag is reset
only when the new stream is adopted, not when it is requested.

Two consequences worth preserving. `el.play()` rejecting with `AbortError` or
`NotAllowedError` is not a playback failure -- hls.js assigns its own
MediaSource URL from `attachMedia`, so an interrupted start is routine; this
mirrors jellyfin-web's `htmlMediaHelper.playWithPromise`. And every switch that
replaces the stream must release the outgoing `playSessionId`: Jellyfin holds a
transcode for its idle timeout after the client stops reading it, and a
superseded start attempt has to hand back the session it was granted.

### Live TV Tuners

`PlaybackInfo` for a channel opens a live stream in Jellyfin, which counts its
openings (viewers of one channel share a stream id) and frees the tuner at zero.
Every opening must therefore be closed exactly once; releasing the encoder does
not do it. A Stopped report with the stream id closes it, but only for a play
that was announced: Jellyfin ignores one from a session it does not know while
someone else watches. Otherwise `stream/stop-encodings` closes it directly.
Jellyfin also finishes an opening whose caller has gone, so `stream/info` answers
after 30 seconds but keeps that call open and hands back what it opened. Each
opening is kept in Redis by its play session, and the Stopped report,
`stop-encodings` or the session reaper has to take it before closing the stream,
so whichever comes second closes nothing.

### Jellyfin's Internet streaming limits

Jellyfin caps a remote client at the user's policy `RemoteClientBitrateLimit`,
or the server's when the user has none (`MediaInfoHelper.GetMaxBitrate`), and it
decides "remote" from the request's address. Every playback request reaches
Jellyfin from Helprr's own address, on Jellyfin's LAN, so Jellyfin counts every
viewer as local and never applies either limit (verified against 12.4.0).
`stream/info` applies it instead (`remoteBitrateCap`): it reads both limits and
`LocalNetworkSubnets` (cached 60 s) with the admin key, classifies the viewer's
address by Jellyfin's rules (its LAN subnets minus `!` exclusions, or loopback and
RFC 1918 when none parse, plus `fe80::/10` and `fc00::/7` only with `EnableIPv6`;
loopback is always local; an address is matched only against its own family),
and caps a remote viewer's request, Automatic and picked qualities alike, at that
limit. The player shows the cap as its ceiling.

The viewer's address comes from `getClientIp`, so Helprr only knows it behind a
trusted reverse proxy with `TRUST_FORWARDED_PROTO=true`. Without that, every
viewer counts as remote whenever such a limit is set, viewers at home included:
fail-safe, since an address Helprr cannot see cannot be shown to be on the LAN. A
Tailscale address (`100.64.0.0/10`, or `fd7a:115c:a1e0::/48`) is remote unless
that range is added to Jellyfin's LAN networks. A limit that cannot be read never means "unlimited": a
remote viewer then gets 20 Mbps, or a lower server limit that was read. Like
sign-in rate limiting, this trusts `X-Forwarded-For`, which any host that reaches
the app port directly can forge, so the port should answer the proxy only.
Jellyfin itself enforces the limit only in PlaybackInfo, so a hand-edited stream
URL through the media proxy is not capped, as it is not against Jellyfin.

## Destructive Operations and Audit

Destructive actions require capability checks and, for file operations,
ownership validation against the selected upstream media object. These checks
must occur before deletion, import, or mutation.

The unified `FileOperationAudit` model records file edits and deletes, manual
imports, and the destructive whole-media, torrent, and queue operations a user
performs directly, including removing *arr blocklist entries
(`REMOVE_BLOCKLIST`: one row per request and instance, with the entry ids in its
details; the request must name an instance of that service, never the default),
changing the root folder of library items from the bulk editor (`MOVE_MEDIA`:
one row per request and instance, with the item ids, the folder, and whether files
were to be moved; success means the *arr accepted the change and queued any move, not
that the move finished; it needs the service's `changePath` capability, and the folder must
be one of that instance's root folders), moving one title's files from its Edit page
(`MOVE_MEDIA` too, when the PUT carries `moveFiles=true`: the title, its old and new path in
the details; a member needs the service's `changePath` capability to ask for a move at all,
even with the path unchanged, and the new path must be a folder directly in one of that
instance's root folders, as it must for a member's path change. A path change without a move
is not audited there. Adding takes a root folder only: a member who sends a `path` is refused,
because the *arrs check it against no root folder),
removing several queue items from Activity's Select mode (`REMOVE_QUEUE`: one
row per request and instance, the queue ids and removal options in its details;
the client sends at most 1000 ids per request, one request at a time per
instance. The *arr removes item by item and skips ids it no longer has, so after
the call, failed or not, the route reads that instance's queue again (at most
10 s) and records `remainingIds` (still listed) and `removedIds` (no longer
listed, so it includes ids already gone before the call), with the item count as
`removedIds`, or `outcome: 'partial-unknown'` when the queue cannot be read in
full in time) and marking a grabbed or imported history event failed
(`MARK_FAILED`, which blocklists the release and searches again; the *arrs have
no history get-by-id, so the route forwards any numeric event id of that
instance and only the UI limits it to grabs and imports). Those two, and Grab now
on a delayed queue item, also require an explicitly named instance of that
service. Grab now is not audited: it releases a download early and removes
nothing. The selection bar's Grab (`POST /api/activity/queue/grab`, one request per
instance) is the same action for several pending releases: it reads the queue first
and sends only the ids still pending, reports each id as `grabbed`, `notGrabbed`,
`unknown` (a re-read failed) or `skipped` (not pending), and is not audited either. These interactive removals are a user's direct action, like the single
queue Remove, not a cleaner run, so they take no cleanup preview token.
The bulk editor's other settings (quality and
metadata profile, series type, season folder, monitor-new, minimum availability) are
admin-only, as on the single-item edit, and profile ids are checked against the
instance before the write.
It stores actor, service/instance, operation, target, item count, whether files/data were to be deleted (the choice made: a failed row may
have deleted nothing), structured details, success, and error
information, plus when the upstream call started and, for a row written while
an API request is handled, that request's `x-request-id` (`withApiLogging` opens
an `AsyncLocalStorage` request context that `recordOperationAudit` reads). The
row's `createdAt` is when the result was known: every caller writes it right
after. An import is checked before it is queued, because the *arr's
`ManualImport` command moves whatever path it is handed: from a title's file
manager every path must be in that title's folder, and from the Activity page
every path must be one the *arr lists for the download. A Lidarr import is also
checked against Lidarr's album: each album must be the named artist's, on one
of its releases, with the tracks that release's, because Lidarr
imports to whatever ids it is handed. The command routes do
not accept `ManualImport`. A rename's file ids are checked against the title it
names, as the file manager's edits and deletes are, because the *arr renames
whatever ids it is handed. A rename (per-file or Organize) needs `activity.manage`
and the title's file capability: `series.manageFiles`, `movies.manageFiles`, or
`music.manageFiles` (granted by the 20261108090000 migration wherever a user had a
`music.delete` override, which gated Lidarr renames before it; a settings import
does the same for an export whose `users` section lacks `musicManageFiles: true`). Renames
are not audited; the *arr keeps them in its own history. Queue and download cleaner runs, scheduled or interactive, send
their per-item outcomes to `CleanupHistory`, which records the trigger (`auto`
or `manual`), the actor (`actorUserId`/`actorUsername`: the user who ran the
preview or run, or `system:cleanup-scheduler` with a null id for a scheduled
cycle) and, for an interactive run, the preview id. Every upstream call a
cleaner makes that can delete something also gets its own operation-audit row,
written once that target is reconciled: `DELETE_TORRENT` for a qBittorrent
deletion, `REMOVE_QUEUE` with the service and instance for each *arr queue
removal. `success` is true only when the target's intended final state was
observed (the queue item gone and, when the call also removed the download from
the client, the torrent gone too); its details hold the hash, queue item id,
rule, preview id, options, before/after state and the call's error. Dry runs,
stale or failed revalidations and re-searches write no audit row, and the
preview token is never stored. Audit
persistence is intentionally fail-soft so an audit outage never changes the real
upstream result; it is not a substitute for authorization.

`SecurityAuditEvent` is the separate security and admin trail behind the
admin-only **Security** tab of Operation audit (`GET /api/security-audit`).
`src/lib/security-audit.ts` writes it, fail-soft and after the action, from
local and Jellyfin sign-in (success and failure, including a wrong current
password on the self password change, a Jellyfin account with no linked
profile, and a wrong password or wrong account when a member connects their own
Jellyfin account), first-admin setup, user create/edit/delete (an admin
password reset with the sessions it revoked), a member linking their own
Jellyfin account, permission changes, the self password change, session
revocations, service connection add/edit/delete (main, external URL, YouTube,
Twitch, AniList and the Seerr/Prowlarr import), settings import, every save of
server-wide settings (`SETTINGS_UPDATED` via `recordSettingsUpdated`: `/api/settings`,
low-space alerts, the bandwidth schedule, the Discover layout, database backup
schedule, Twitch and YouTube settings, retention policies (a channel's or streamer's
with its id as `targetId`), YouTube auto-cleanup, the Twitch and YouTube library links
and the YouTube cookies; `targetLabel` names what was saved and `fields` the keys
written, never values;
personal settings such as `/api/me/settings` are not audited), and a user
making or turning off a calendar feed link (renewals before named links appear as rotations), and making,
turning off or ending personal API tokens and a token's first use from a new network. A row holds the actor (id not a FK, username
denormalized), action, target type/id/label, the coarse IP (IPv4 /24, IPv6 /64,
from the trusted-proxy address only), a 256-character user agent, the request
id, and `fields`: the names of what changed (or the sign-in method, or the
imported sections), never a hash or key; the one value kept is a new role, as
`made admin` or `made member` in place of `role`. A failed sign-in has no actor
(the signed-in user for a self-service check) and keeps the username as typed
(owner decision 2026-11-07, accepting that a password typed into the username
box is kept too), with control and format characters (zero-width, bidi) and line
separators removed and at most 64 code points (`(unprintable)` when nothing is
left); the account is `targetId` when the name is an active Helprr
account. `recordFailedSignIn` upserts on a `coalesceKey` that is an HMAC under
`JWT_SECRET` (or `APP_PASSWORD`) of (method, full normalized username, coarse IP,
actor, minute), so repeats add to one row's `count`. The tab pages 50 rows at a time and can hide failed
sign-ins (`hideFailedSignIns=1`) so a flood cannot bury account and connection
changes; the switch also hides `INVITE_LINK_FAILED` rows. Only attempts that reach the credential check are recorded,
so the sign-in rate limits and global backstop also bound how many rows a flood
can write.

Interactive queue/download cleanup follows a two-stage protocol:

1. Preview computes the effective config, service scope, and exact candidate
   binding, then stores a random token in Redis for five minutes.
2. Execution atomically consumes that user/cleaner-bound token and rejects
   expiry, replay, user mismatch, cleaner mismatch, config/scope drift, or a
   changed candidate snapshot.
3. Immediately before each destructive call, the cleaner revalidates current
   upstream state and skips stale or no-longer-eligible candidates.
4. Every item receives a truthful outcome so partial success/failure and actual
   upstream state are reflected in history and UI.

Scheduled cleanup is a separate trusted background path and must not be forced
through an interactive token. Scheduler locking prevents overlapping cycles of
the same cleaner; the queue and download cleaners hold separate slots and can run
at the same time. A scheduled run waits for a preview that is still being computed and is
skipped only for another real run. Every upstream call carries its own timeout, so a cycle always
settles; the watchdog only logs one that runs past five minutes, and that
cleaner's next cycle stays blocked until it does.

The Queue Cleaner links each torrent, by hash, to the queue items of every
configured Sonarr, Radarr and Lidarr instance; a removal goes through each
instance that queued it, with that instance's id, and a re-search asks Sonarr
for the episodes or seasons, Radarr for the movie and Lidarr for the albums.
A queue that cannot be read completely aborts the cycle, and a check before
removal refuses the item. Each app can be turned off in the Queue Cleaner's
settings (`includeSonarr`/`includeRadarr`/`includeLidarr`): its queues are then
never read, so they cannot abort a cycle, and its torrents are evaluated as
unlinked (qBittorrent-side rules only; no blocklist, re-search or failed-import
strikes for that app).

Neither cleaner deletes files that another torrent of the same qBittorrent uses (a
cross-seed): `src/lib/cleanup/shared-files.ts` compares content paths, then file lists,
at preview and again right before removal. The torrent goes and its files stay, and the
reason names the other torrent; when all of them are due, the last one takes the files,
unless one's rule keeps files: then they stay for all. An Arr deletes the files whenever it
removes a torrent. For a blocklisted item it does so by itself only with its client's Remove
Failed and Remove Completed on, and only once the torrent has stopped after finishing and
reached its seed limit (`CanBeRemoved` in the qBittorrent client of Sonarr, Radarr and Lidarr).
Helprr doesn't rely on that: it removes the torrent first and asks the Arr only once it is gone. A torrent whose
files can't be compared is skipped with a warning.

While a qBittorrent reports `connection_status: disconnected`, or can't say, the Queue
Cleaner skips its torrents: no new strikes of any kind and no removals, a warning, and the
strikes they had stay. qBittorrent says so only when it listens on no address, such as a VPN
interface that went away. During an outage behind the router it still says `firewalled` or
`connected`, so that one isn't caught.

Cleanup evaluation fails closed on missing upstream data: a torrent whose
tracker lookup failed is skipped whenever the ignore list or a tracker-scoped
rule is configured; a torrent whose `private` flag is absent (qBittorrent < 5)
is treated as private for deletion gating and matches only `both`-scoped rules.
The one exception is opt-in: with `removeUnknownPrivacyMetadata` on, the metadata
rule may delete a torrent whose privacy is unknown because it has no metadata yet
(never one known to be private, and no other rule); `plannedAction` decides it
for the preview and the run alike, and the audit row keeps the reason. Further:
seed time uses qBittorrent's `seeding_time`, falling back to wall-clock time
since completion only when that field is absent;
import confirmation requires a complete import, not any import — an arr must
have grabbed the download, and every episode/movie in that arr's history for it
must have an import as its newest event (a newer failed or ignored event leaves
it unfinished), read from the download's full history rather than one page, so
a season pack with some episodes held back for manual import is kept; it only
accepts import events dated at/after the torrent's `added_on`, less a
five-minute clock-skew allowance (re-grabs must re-import); every configured arr
has a veto — confirmation is withheld while any arr queue lists the download in
a non-imported state, while any arr that grabbed the torrent has not finished
importing it, and whenever any arr's queue or history cannot be read completely;
a download no arr grabbed (added by hand, then imported) is never confirmed,
because without grabs nothing says what it should have delivered and an empty
arr queue is not proof the arr is finished; a paged arr read counts as complete
only when it delivers a records array that meets the arr's reported total; and
slow-rule triggers only apply in active download states so completed/seeding
torrents are never struck.
Cleaner intervals are validated to at most 7 days and defensively clamped below
the 32-bit `setInterval` limit. Cycles report `warnings` when a cycle aborts and
when torrents are skipped because an arr or tracker data could not be read,
surfaced in the preview dialog and the dashboard's last-cycle line.
A removal's outcome is decided from what the upstreams report afterwards, before
its `CleanupHistory` row is written. If that row cannot be written the failure is
logged and the outcome stands, so a torrent that was removed is never reported as
a failed removal.

## Library cleanup ("Leaving soon")

`src/lib/library-cleanup/` removes whole library titles nobody watches. It never
deletes on its own: preview → mark Leaving soon → countdown → an admin's
explicit, token-bound **Delete now**. Rules, preview, marking and deletion are
admin-role only (`requireAdmin`; `cleanup.manage` alone is not enough). The
shelf (`GET /api/leaving-soon`) lists only the types the caller may view, and
**Keep** (`POST /api/leaving-soon/[id]/keep`) needs view access to the stored
title's type. Keep and Delete now both claim the `LeavingSoonItem` row
(`deleteMany` by id, count 1) before calling the arr, so only one of them acts;
Keep then adds the configured keep tag through the arr's editor (`KEEP_MEDIA`
audit row; a failed tag write is a failed `KEEP_MEDIA` row), puts the row back
when the arr call fails, and answers 409 "Being processed, try again in a
moment" while a run (or another Keep) holds the title, to someone who may view
its type. Changing the keep tag stops protecting titles kept with
the old one.

- **Inputs** (`inputs.ts`), gathered fresh for every preview, mark and delete,
  fail closed with `LibraryCleanupUnavailableError` (503) when any configured
  Radarr/Sonarr instance (titles, tags, the complete queue), Jellyfin or Seerr
  cannot be read completely. The Jellyfin connection must have administrator
  access (`/ScheduledTasks` answers: an API key or an admin account), since a
  user token sees only its own sessions and users. Seerr not being connected at
  all (no connection row) is a warning for the preview, marking and Delete now
  (Helprr's pending requests still count): Delete now runs, its preview and
  result carry `seerrChecked: false` and the warning, each audit row records
  `seerrChecked`, and the binding's config fingerprint includes it, so Seerr
  connected or removed between preview and run makes the run stale. A Seerr
  that is connected but cannot be read still fails closed. Jellyfin not
  being connected blocks. For
  **every** Jellyfin user Helprr reads the library as that user sees it (the
  provider-id index is their union), everything marked played or partly
  watched, and every item
  with a `LastPlayedDate` (`SortBy=DatePlayed`, newest first, paged until the
  first undated item: a play in progress or stopped early has a date and a
  `PlayCount` but is neither played nor resumable). Series use their episodes,
  since series items carry no `LastPlayedDate`. Whatever `/Sessions` shows
  playing counts as watched now. A Seerr request waiting for approval is always
  open; 4K requests are judged by `status4k`; a partly available series stays
  protected.
- **Exclusions** (`evaluate.ts`, always on): keep tag, any watchlist (TMDB/TVDB,
  library-id saves on any instance, AniList via mapping or any name the arr
  knows the title by; a TMDB/TVDB save the title has no such id for matches by
  name, and one with no usable name protects it), an open Seerr or Helprr
  request or one created in the
  last N days, in the queue, watched in the last N days, a play without a date,
  not matched in Jellyfin, no files. For a marked title the window starts at the
  earlier of `markedAt` and N days ago, so a watch or request during the
  countdown always protects it. A request that cannot be compared by id (a
  series Sonarr knows by no TMDB id, a request Seerr knows by TMDB id only)
  by the TVDB id or name in Seerr's TV details when needed, else by name (with
  a trailing "(2024)"/"(US)" or year ignored on both sides); one whose name is unknown
  protects every title it cannot be told apart from.
- **Delete now** reuses the cleanup preview-token store with cleaner
  `library`; the binding holds the settings fingerprint, the arr connections,
  the import-list choice and the ready titles. Execution re-gathers everything
  and refuses the whole run (409, nothing deleted) when the ready set differs.
  A title whose instance is no longer connected, or whose arr id now carries
  other provider ids than when it was marked, is never deleted. Right before
  each call the run claims the row (a Keep that got there first wins) and
  re-reads that one title: a keep tag added in the arr (the tag list is re-read
  when the tag did not exist at the start), or other provider ids, stop it; so
  does one `/Sessions` read showing anyone playing it (by Jellyfin item or
  provider id), and an unreadable session list. Success is recorded only when
  the call succeeded and a re-read answers 404 (Sonarr/Radarr may still be
  removing the files then); a title gone after a failed call is recorded as
  "not confirmed as removed by Helprr", never as removed with files, and one
  already absent before the call as "this run did not delete it". Anything else
  puts the row back. Every attempted
  title writes one `DELETE_MEDIA` audit row and one `CleanupHistory` row
  (`cleaner: library`, `removedFromLibrary` / `failed` / `skipped`); titles
  already absent from the arr leave the list with a `skipped` row. One run per
  process at a time.
- Marking can push the title's past requesters (`leavingSoon`, gated by
  `notify.requests` and view access; watchlisted titles cannot be marked).
  Settings travel in the settings export's `cleanup.libraryConfig`; marked
  titles do not.

## Release links stay on the server

Sonarr, Radarr and Lidarr return each release's `downloadUrl` (and `magnetUrl`)
in search results and in history (`data.downloadUrl`, `data.guid`). For an
indexer behind Prowlarr the link is Prowlarr's proxy, `…/download?apikey=<key>`;
an indexer's own link can carry its key or a tracker passkey. Helprr reads none
of them (a grab sends indexerId + the release's own guid), so the three Arr
clients drop them as they arrive (`src/lib/arr-release-links.ts`), and no route,
cache or search provider can pass them on. The indexer page links that are shown
(`infoUrl`, `commentUrl`, history's `nzbInfoUrl`) stay, but only as http(s) links
without user info, a query parameter named like a key (also with `[]`, stray
spaces or `;`-joined) or a fragment holding a value; the rest of the query is kept
as written, and a key in the path is not detected. A search result's own `guid` can be
the same download link, and the grab needs it, so it stays on the server too:
the search routes hand the browser a per-user token for it
(`src/lib/release-tokens.ts`, one Redis entry per result for 30 minutes,
scoped to the app and the instance's connection id, resolved once per request,
so a search on the default instance resolves whether or not the grab names it,
and never on another instance after the default changes, even mid-search), and the grab
routes resolve it; a token from
another user, instance or app, or an expired one, is an expired result. The
download-client routes return only what the choice shows, not each client's
settings (host, port, user name).

A Prowlarr search result's token also holds its protocol and Prowlarr's
download links (`downloadUrl`, `magnetUrl`, which carry Prowlarr's key), so a
torrent result can be sent to Sonarr or Radarr as a manual download: the
manual-download routes take `prowlarrRelease: <token>` in place of a magnet or
file, check `prowlarr.manage` with the other capabilities before anything is
fetched, and the server fetches the release through Prowlarr
(`src/lib/manual-downloads/prowlarr-release.ts`: the magnet first, then the
.torrent; only a link on the connected Prowlarr's origin and base path; no
redirect followed, a `magnet:` redirect read as the magnet). Each fetch is a
grab in Prowlarr's history and a hit on the indexer (a private tracker may count
it), so a magnet or a .torrent up to 512 KB is kept in Redis for 10 minutes per
user and token, and a Check and the Send after it read the same release; a
larger .torrent is fetched again. Usenet results are not offered: manual
downloads follow torrents only.

Searching needs `prowlarr.search` or `prowlarr.manage` (the routes take either,
so no stored override is needed for someone who could already search); a grab,
the download-client list and a send to Sonarr or Radarr need `prowlarr.manage`.
Search categories are checked against Prowlarr's own tree
(`GET /api/v1/indexer/categories`, cached 10 minutes in the API read cache,
`src/lib/prowlarr-categories.ts`). A result's extra fields are rebuilt from an
allow-list: standard category names, grabs, and known indexer flags only (the
ratio flags are dropped on public trackers, which Prowlarr marks freeleech
throughout). A grab may name a download client; Prowlarr would hand the release
to whatever client the id names, so the route first checks it is enabled and
for the release's protocol. The client list leaves the server as id, name and
protocol only: each client's `fields` hold its password.

The Prowlarr page's commands go through `POST /api/prowlarr/command`, which
sends only the names on its allow-list (`ApplicationIndexerSync` for Sync All,
`CheckHealth` for the health banner's Re-check) and needs `prowlarr.manage`;
`GET /api/prowlarr/command/[id]` follows one until it ends and passes on its id,
name and status only. Select mode on the Indexers tab edits through
`PUT /api/prowlarr/indexers/bulk` and deletes through
`DELETE /api/prowlarr/indexers/bulk` (`prowlarr.manage`, at most 200 ids):
every id must be one Prowlarr has, or nothing is sent, and since Prowlarr's
answer does not say which went, the route reads the list again and reports each
id as deleted or not. Indexer deletes, single or bulk, remove Prowlarr settings
rather than media, files or downloads and are not in the operation audit. The
indexer list's search, sort and filters run over the loaded list and are kept in
the UI store (`prowlarrIndexerView`). Indexer proxies
(`GET /api/prowlarr/indexerproxies`, `prowlarr.view`) leave the server as id,
name, type, tags and the indexers sharing a tag with each; their `fields` (host,
user name, password) never do. Test and Test All (`prowlarr.manage`) answer pass
or fail only, since Prowlarr's failure text can name the proxy's host.

qBittorrent's `transfer/info` also carries `last_external_address_v4` and `_v6`,
the owner's public IP. `/api/qbittorrent/transfer` and the summary (full, `view=delta`,
`view=counters`, and the delta history behind them) rebuild it with
`normalizeTransferInfo` (`src/lib/qbittorrent-summary.ts`): speeds, session totals,
rate limits, DHT nodes and connection status, for every user. The client's
`getTransferInfo` applies it too, so a new caller can't pass the address on. Preferences are read
through methods that copy out named keys (`getSpeedLimits`, `getSavePathPreferences`,
`isQueueingEnabled`, `isSubcategoriesEnabled`, `getQueueSeedingPreferences`), since `app/preferences` holds the Web UI and proxy passwords.

The torrents summary, the server stats (`/api/qbittorrent/transfer/stats`) and
the qBittorrent poll read one merged `sync/maindata` state
(`src/lib/qbittorrent-sync.ts`) instead of `torrents/info`, `transfer/info` and
`transfer/speedLimitsMode`: after a first full update qBittorrent sends only what
changed since the response id (rid) it last gave. The state is read again at
most once per 2 s however many tabs poll, and at once when the qBittorrent cache
version moves (every Helprr action bumps it), so a refetch after an action is
current. qBittorrent keeps one rid per Web UI session and answers a repeated
older rid with the changes since its last answer, not a full update, so reads
are chained, never concurrent, and any failed or odd read starts the next from
rid 0; a `full_update` (a new session, a restarted qBittorrent) replaces
everything. The client keeps any `SID` qBittorrent sets, not only the sign-in's:
with "bypass authentication" a restarted qBittorrent answers a stale cookie with a
new session instead of a 403, and without it every read would start another
session and come back in full. The state lives on `globalThis`, one per
qBittorrent instance (and replaced when that connection's address or password
changes), since the routes and the poll started from instrumentation can load
separate copies of the module; Helprr runs one Node process (`node server.js`),
so it is not in Redis. The client (and its sign-in) is also one per instance and
setting (`qbittorrentClientFor`, `src/lib/service-helpers.ts`), shared by the
routes, the pollers and the reachability probe: a client per probe signed in on
every poll cycle. It signs in again only on a 403 or a changed connection, so a
password changed inside qBittorrent shows as unreachable once qBittorrent ends
that session. It holds magnets, tracker URLs and server_state's public IP as qBittorrent
sends them and never leaves the server so: rows go out through
`projectTorrentForSummary`, figures through `normalizeTransferInfo` and
`serverStatsFrom`, and the trackers map isn't kept. Only that module calls the
client's `getMaindata`. The browser contract (full, `view=delta` with a server-owned cursor,
`view=counters`, ETags) is unchanged; the summary takes only the `filter` the page
sends and applies the page's own `matchesTorrentFilter`.

Helprr can have several qBittorrents (QBT-29), stored as `ServiceConnection` rows
of type `QBITTORRENT` with a name and one default, as the arrs are; an existing
single connection is simply the default instance, with no data migration. Every
`/api/qbittorrent/*` route takes `?instanceId=`, checked by
`qbittorrentInstanceParam` (`src/lib/server/qbittorrent-instance.ts`) before any
upstream call: an id that is not a qBittorrent connection is a 400, never the
default; no id is the default instance. `getQBittorrentClient(instanceId)` keeps
one client (one Web UI session) per instance and setting, and the client carries
its `instanceId`, under which the sync state, the cache version
(`helprr:cache:qbit:ver:<id>`) and the summary and peer delta scopes are kept, so
no list, cursor or version crosses instances. The Torrents pages show one
instance at a time: `useQbitInstance` reads a link's `?instance=` (adopted as the
choice), then the persisted choice (`torrentsInstance`), else the default, and the
list is remounted per instance so no selection or optimistic change carries over.
The poll reads each instance into its own `PollingState`, names and links each push
to its instance (`?instance=`), groups per instance, and sums the downloads badge;
the dashboard widget (`summary?view=counters&instanceId=all`), the status API,
Insights, global search and the cleanup scope options cover every instance. The
bandwidth schedule applies to every instance and tracks what it applied per
instance. Each rule's `target` says which limits it sets: `global` (the default
for rules saved before the choice) writes `dl_limit`/`up_limit` only, so it waits
while alternative speed mode is on; `active` reads `transfer/speedLimitsMode`
each cycle and writes `alt_dl_limit`/`alt_up_limit` while that mode is on, the
regular ones otherwise. Before the first write to the alternative limits it keeps
the user's own in Redis (`helprr:qbt:bandwidth-saved-alt`, a field per instance,
no expiry, outside the purgeable cache keys) and writes nothing if that fails. While
held they are read every cycle, and values other than the rule's (the user changed
them) become the saved copy and the rule is written again. They are put back when the rule ends, the mode goes back to normal, or the next rule
sets the global limits. The hash also records that a rule wrote the regular limits,
so a rule that ends while Helprr is down is still lifted at the next start. A
restarted process reads that hash before writing or
releasing anything, so it never takes a rule's values for the user's. The cleaners list every instance (`src/lib/cleanup/torrent-sources.ts`):
each torrent carries its `qbitInstanceId` into the decision, the preview binding,
the revalidation, the delete and its audit row; one instance that cannot list
stops the cycle (its strikes would look orphaned), and a hash two instances list
is skipped. A manual download's torrent is found by hash
(`fallbackTorrentHome`); two instances listing it, or (before a change) one not
answering, refuses rather than guessing. Settings export writes every connection;
import matches qBittorrent by type and name like the arrs, a nameless older export
matching the connection named "qBittorrent".

Queueing and the global seeding limits (QBT-25, `/api/qbittorrent/queue-seeding`)
are the only other preferences Helprr writes. `src/lib/qbittorrent-queue-seeding.ts`
holds the twelve keys: the route refuses a body naming any other key (the Web UI
password, the program run on completion), checks types, ranges and the
`max_ratio_act` values, and takes a limit's value only with its switch turned on
(qBittorrent reads a missing value as 0, which would act on every seeding torrent).
The client rebuilds the payload from the same list. Reading needs `torrents.view`;
writing is admin-only and records a `SETTINGS_UPDATED` security event with the keys.
The page asks before choosing a removing action, and, while one is chosen,
before a save that turns a limit on or lowers it (torrents already past it go at
once); the server accepts an explicit 0, as qBittorrent's Web UI does.

qBittorrent's main log (QBT-24, `/api/qbittorrent/log`, admin-only, page
`/torrents/log`) lists forward from an id only, so the route reads all it keeps
(`log/main`, at most 20 000 messages) and pages newest first by `before`. Each
entry is rebuilt from id, time, type and message; the message has IP addresses
masked (the external IP, listen addresses, Web UI login addresses; not
`0.0.0.0`, `::` or loopback), then `redactLogText`: URLs cut to their host,
credentials, keys and magnets removed. File paths are kept for the admin.

qBittorrent's announce URLs carry a private tracker's passkey, in the path or the
query, and so does each `tr=` of a torrent's magnet. The torrent lists
(`/api/qbittorrent`, its summary and delta, and the delta history behind them) are
built field by field without `magnet_uri` or `tracker`; for the Tracker filter they
carry only the current tracker's host name (`tracker_host`: no scheme, port, user
info, path or query). The details route gives an
admin qBittorrent's tracker list and magnet as they are; anyone else gets
each tracker's `scheme://host[:port]` (DHT, PeX and LSD as named), its status,
tier and counts, its message with URLs cut to their origin and any piece of the
torrent's tracker URLs replaced, and a magnet with only `xt` and `dn`
(`src/lib/qbittorrent-tracker-links.ts`). Copy Magnet URI uses that value, built
on the server. Search, insights, cleanup, audit and push name torrents only, and
cleanup matches trackers by host on the server. Tracker edits (`POST /api/qbittorrent/[hash]/trackers`,
`torrents.manage`) keep to that: an edit or removal names the tracker by its place
in qBittorrent's list, what the user was shown there and the list's length, and the
server reads the list again and takes the URL from it, refusing a place that moved
(qBittorrent reorders the list on every change) and DHT, PeX and LSD
(`src/lib/qbittorrent-tracker-edits.ts`). New URLs must be http, https, udp or wss with
no whitespace, control character or `|`, since qBittorrent splits added URLs on
newlines and removed ones on `|`. The answer is the new list as the user may see it,
and request bodies stay out of the failed-request log. A private torrent's trackers
(or any torrent qBittorrent doesn't call public, as 4.x never does) are an admin's to
change: a third-party tracker on it leaks the torrent, and a replaced passkey tracker
can only be restored by someone who can see it. Tracker changes delete nothing
and are not operation-audited, like tags, location and rename.

The save-path folder picker (`GET /api/qbittorrent/folders?for=add|location|category&path=`)
lists folders with qBittorrent 5's `app/getDirectoryContent` only inside the download
roots the save-path checks use (`src/lib/qbittorrent-inputs.ts`): the default save path
and every category's for Add (`torrents.add`) and Set location (`torrents.manage`), the
default save path alone for a category (admin, as the categories route requires). Only
absolute roots count. The requested path is read as those checks read it (dots-only
parts, a backslash outside Windows and control characters refused) and that checked
form, without empty or `.` parts and with a bare drive kept as `D:/`, is what
qBittorrent is asked to list. The answer is folder names, sorted and capped
at 500, without the ones a save path could not name, and the folder above only while it
is still inside a root. qBittorrent follows symbolic links and its API can't tell one
from a folder, so a link placed inside a download folder is listed like a folder, as the
save-path checks also read paths by their text. Renaming a file or folder inside a
torrent (`POST /api/qbittorrent/[hash]/files/rename`, `torrents.manage`) takes the old
path, which must be one in the torrent's own file list, and a new name with no slash,
backslash, control character or dots-only value (255 bytes at most); the server puts it
beside the old one, so a rename never moves anything out of its folder. A torrent whose
category a Sonarr, Radarr or Lidarr download client names (exactly, or an instance that
did not answer) needs `confirm`, as removing such a category does; only an admin is
told the instances' names (anyone else gets the app's). Renames are logged with the user,
not operation-audited.

The details route copies `torrents/properties` out by an allow-list. The torrent's
comment and "created by" are free text whoever made the torrent wrote, where a
private tracker can put a passkey link: an admin gets them as written, anyone else
with the tracker-message cleaning above plus links written without a scheme cut to
their host (`torrentTextForViewer`), and the drawer shows both as plain text.

Export (`GET /api/qbittorrent/[hash]/export?instanceId=`) hands an admin the
torrent's `.torrent` from qBittorrent's `torrents/export`, with the full announce
URLs a passkey is in, so no one else may: `requireAdmin`, before the instance is
checked. The body must parse as a torrent (25 MB at most) and goes out as
`application/x-bittorrent` with `Cache-Control: private, no-store` (the service
worker leaves `/api` reads to the network), named after the torrent as qBittorrent
lists it, made safe to save (`src/lib/torrent-export-name.ts`), in both `filename`
and `filename*`. qBittorrent's 409 (no metadata yet) becomes a 409 that says so.

A peer's IP address is personal data, and qBittorrent's `sync/torrentPeers` keys
every peer by `ip:port`. The peers route (`GET /api/qbittorrent/[hash]/peers?cursor=`,
`torrents.view`) rebuilds each peer from an allow-list (`src/lib/qbittorrent-peers.ts`):
client, country, connection, flags, progress, relevance, speeds and totals for
everyone; the address only for an admin. Peers are keyed by an HMAC of the torrent
and the address under `JWT_SECRET`, so the page can follow a peer without being sent
the address. The route always asks qBittorrent for the full list: qBittorrent keeps
one sync state per Web UI session for every torrent, Helprr is one session, and a
`rid=0` request restarts its ids at 1, so its `rid` could name another torrent's
list. Helprr works out the deltas itself, like the torrent list's: a server-owned
cursor read back only in the scope that made it (user, torrent, address view),
64 entries and two minutes at most, a full list otherwise
(`src/lib/cache/qbittorrent-peer-delta.ts`); the page merges them
(`src/lib/qbittorrent-peer-view.ts`). Adding peers (`POST`, `torrents.manage`)
takes at most 50 `ip:port` lines, IPv6 as `[address]:port`, checked with `net.isIP`,
and never an unspecified, loopback, multicast or broadcast address. A private
torrent's peers come from its tracker only (one added by hand gets the content, and
qBittorrent offers no Add Peers for one), so adding to it is an admin's, and a
torrent qBittorrent doesn't call public counts as private, as for its trackers. A
ban (`POST .../peers/ban`) is global and kept in qBittorrent's banned IP list until
removed there, so it is an admin's only: the browser names the peer by its key and
the server bans the address qBittorrent lists under that key now. Each ban is a
`SETTINGS_UPDATED` row in the security audit (target: the torrent's hash; the
address is not recorded). An add's request body, which holds addresses, stays out of
the failed-request log.

Adding torrents (`POST /api/qbittorrent`, `torrents.add`) takes up to 20 magnets and
http(s) `.torrent` links, one per line, or up to 20 files, in one request. A link
is fetched by Helprr, not handed to qBittorrent's `urls=`: qBittorrent answers
"Ok." and drops a failed download quietly, so only a fetched file gives the info
hash that lets the route say "already there", confirm the add and offer Choose
Files. The fetch (`src/lib/torrent-link-fetch.ts`, on `src/lib/outbound-url.ts`)
follows the notification channels' address rules, `{ allowPrivate: role === 'admin' }`:
an admin may reach LAN, loopback and Tailscale addresses (a Prowlarr or Jackett at
home), anyone else public addresses only, and nobody a link-local, metadata or
reserved address; checked on the name and on every resolved address at connect
time. http and https only, no proxy and no credentials, at most three redirects
each checked again under the same user's rules (a redirect to a magnet is that
magnet; to any other scheme it fails), a 15-second deadline and a 10 MB cap; the
bytes then go to qBittorrent as a file. Every line is checked before anything is fetched or added.
One item answers as a single add always has (200 with its hash, 409, or the error);
several answer 200 with a result per non-blank line or file, in order (`added`,
`exists`, or `failed` with a fixed phrase), and never repeat a link. Request bodies
stay out of the failed-request log, since a link or a magnet's tracker can carry a
passkey in its path.

The Android share target also takes `.torrent` files (the manifest's `torrent`
field). A user with `torrents.add` who shares one is sent to Torrents → Add with
it: the POST can only redirect, so the files that parse as torrents are kept in
Redis under one slot per user (`helprr:share:torrents:<userId>`, 15 minutes, 4 MB
in all; a new share replaces it) and read back by `GET /api/share/torrents` for
that user only. A shared magnet or link whose path ends in `.torrent` is sent to
Add by the `/share` page (so it also survives a sign-in), and the Add page takes
it out of the address bar once it is in the form. Anyone without `torrents.add`
gets the usual share resolution; signed out, a share that large (only a file
makes one) goes to sign-in without it.

Compose caps Redis at 256 MB with `maxmemory-policy noeviction` (Helprr itself
uses tens of MB). Past the cap Redis refuses writes rather than evicting keys,
because the login, two-step and replay limits live in Redis beside the caches
and must not be dropped; those checks fail closed when a write fails. Because Redis can
refuse writes while it still answers reads, every route that checks a password or the
trusted-header secret first makes one write (`enforceLoginWritable`, after the read checks)
and answers 503 without checking the credential when Redis refuses it: a 503 only for wrong
guesses would otherwise let guessing go on uncounted. That write counts the check itself:
checks started in the current 20-second window count next to the recorded failures, so requests
sent together stay near the global cap instead of all passing the read checks. Every code at sign-in, and an
authenticator code anywhere, is counted by `startMfaAttempt` before it is checked, which
fails closed the same way; a recovery code at step-up comes after that request's password
write check. As a backstop, a failure the username backoff or the global
backstop cannot record still answers 503 rather than 401 or 403 (`recordUsernameFailure`
and `recordGlobalLoginFailure` report whether they wrote).

## Interactive search grabs (Sonarr/Radarr)

`POST /api/{sonarr,radarr}/release` (`activity.manage`) grabs a release from the
*arr's own search cache (indexerId + guid, about 30 minutes). `src/lib/arr-grab.ts`
accepts three bodies, rebuilt from validated fields only, as Sonarr's and Radarr's
own UIs send them: plain; with the searched item (`episodeId`, or `seriesId` and
`seasonNumber`, or `movieId`), which the *arr uses only for a release it couldn't
match; and Manual grab (`shouldOverride` with `seriesId` + `episodeIds` or
`movieId`, `quality`, `languages`). A release with `downloadAllowed: false` asks
before a plain grab (Grab anyway / Choose manually). The *arr's refusals are
recognised by their `message` only and answered in Helprr's words with a `code`
(`expired`, `unmatched`, `indexer`, `client`); the message and its stack trace
are never passed on. Manual grab's quality and language lists also accept
`activity.manage`; the library list keeps `series.view` / `movies.view`, and
without it the sheet keeps the searched series or movie. Lidarr keeps its plain
grab and download-client override.

## Manual Downloads (Sonarr/Radarr)

Add Torrent can send a magnet or `.torrent` to Sonarr or Radarr for one title
(`src/lib/manual-downloads/`, `src/app/api/manual-downloads/`, model
`ManualDownload` with its `ManualDownloadEvent` history). Arr owns the download;
Helprr authors no parsing and never trusts its own reading of a release.

- **Arr-managed (default).** `preflight.ts` asks Arr: the title by TMDB/TVDB id,
  the add options, `GET /api/v3/parse` for the release name (Radarr maps by TMDB
  id only when the year agrees; Sonarr maps by title first), monitoring, an
  earlier grab of the same hash, and the download client (Arr's tag and priority
  rules; several eligible clients mean the user chooses). `send.ts` records the
  workflow under an advisory lock (one active workflow per instance and hash;
  `@@unique([createdByUserId, clientRequestId])` makes a retried submission
  return the same workflow), adds the title with searches off when it is new,
  pushes the release (`POST /api/v3/release/push` with `downloadClientId`), and
  proves the grab from Arr's history by download id. A `.torrent` is offered to
  Arr through a single-use link: the bytes sit in Redis under a 256-bit token
  for two minutes (`GETDEL`), served by the public, unlogged
  `/api/manual-downloads/torrent/[token]` at `ARR_CALLBACK_ORIGIN` (else
  `APP_ORIGIN`). When Arr cannot have the release (a failure before the push,
  a release Arr turns down or answers with its own 4xx, or one it accepts
  without grabbing), a title the workflow added is removed while it has no
  files and nothing else uses it. When the outcome is unknown (a lost answer, a
  gateway's 5xx), the title stays and the workflow goes to `BLOCKED` for the
  status worker to follow.
- **Advanced fallback (`QBIT_REVIEWED`).** For choosing files first: the torrent
  is Helprr's own in qBittorrent, outside any category Arr watches, and every
  file is recorded (`ManualDownloadFile`) as chosen or not; one workflow per
  torrent across instances (an advisory lock on the hash). A download client in
  Arr with no category watches every torrent: the check warns, and Arr may then
  import the torrent on its own, outside Helprr's choice. The check proves Arr can
  see qBittorrent's save folder (the remote path mappings for the host Arr knows
  Helprr's qBittorrent by, longest first, then the path unchanged, each
  confirmed by Arr's own folder listing); every scan resolves it again. When the
  torrent completes, each chosen file is checked in qBittorrent (same index,
  name and size, set to download, complete), then Arr's manual import reads it
  (never with a title id, which makes Arr scan the title's folder); candidates
  are matched by exact path. Helprr imports on its own only when Arr maps every
  chosen video to the target without objection (a chosen video Arr leaves out
  goes to the user), otherwise `NEEDS_MAPPING` until the user decides per file
  on the Map files page, after Arr has checked that exact mapping. Imports use
  `ManualImport` with `importMode: copy` (hardlinks), so the torrent keeps
  seeding; an import that upgrades a file replaces it (Arr deletes or recycles
  the old one, and the audit lists it in `replacesFileIds`); with Arr's Import
  Extra Files on, an import stops when a video's
  folder holds an extra that was not chosen. A scan, an import or a cancel first
  claims the workflow (a conditional update to `IMPORT_PENDING` from the status
  and `updatedAt` read) and writes only while still holding it, so none of them
  overlap (the status worker takes over a claim held for 10 minutes) and races
  run once. The decisions, targets, baseline and send time (`importSentAt`) are
  saved before Arr is asked: an import interrupted by a restart, or one Arr did
  not answer, stays claimed until the status worker proves it from history,
  adopts it from Arr's command list (queued since it was sent), or leaves it to
  the user; it is never sent again on Helprr's own. Only a claim that sent an
  import is recovered this way; any other expired claim (a scan, a cancel, or an
  import interrupted before it was sent) reads the files again and leaves the
  import to the user (`NEEDS_MAPPING`).
- **Status authority.** The `pollManualDownloads` polling source reconciles
  every open workflow each cycle against its own instance: Arr's queue, then its
  history, or qBittorrent for the fallback. `IMPORTED` requires file ids the
  target did not have before (a new movie file; for Sonarr, a new file on every
  target episode), each from this download's own import event; for the
  fallback, from the decided file's own path. Writes apply only from the status
  and `updatedAt` read at the start of the cycle, so a cancel landing meanwhile
  wins. Sends interrupted by a restart are settled after 10 minutes from Arr's
  grab history. Only Arr history from an hour before the workflow began counts
  (an earlier send of the release is at least 12 hours older), so Helprr's and
  Arr's clocks must agree within that hour.
- **Permissions and audit.** Sending needs `torrents.add` + `activity.manage` +
  the service's `movies.add` / `series.add` (the fallback also `torrents.manage`);
  reading needs `torrents.view` + `activity.view`; importing, scanning again,
  cancelling and unlinking need `activity.manage`, and cancel's removals also
  `torrents.delete` and `movies.delete` / `series.delete`. Adding a title
  (`CREATE_MEDIA`), pushing a release (`PUSH_RELEASE`), imports, queue removals,
  torrent and title deletions are all operation-audited. Magnets and torrent
  links are never stored or logged: a workflow keeps the info hash and name.

## PWA and Push

Authenticated routes share scroll restoration in `AppShell`. Navigation captures
the outgoing route before displaying its loading feedback, which preserves the
outgoing page's layout height. Positions are tab-scoped and keyed by pathname and
canonical query string, including service instance. Only Back/Forward and reload
restore a saved position; a push (or a plain replace) starts the new view at the
top, and a `scroll:false` URL sync keeps the viewport, restoring the synced URL's
own offset only when the view was not itself a fresh, unscrolled arrival. Because
positions are per URL, two history entries for the same URL share one. The shared controller restores
the document and nested scrollers as content becomes available, and yields to user
scroll gestures and explicit controls. Saved destinations settle after 400 ms of
quiet layout, with an eight-second upper bound for unreachable positions. Lazy
placeholders below the viewport do not block restoration. A layout-induced
clamp does not overwrite a higher saved destination. Inline overflow and Radix
scrollports participate, and dashboard keys include widget identity. Page components must not add competing mount-time scroll resets.
Use `data-scroll-restoration-key` for independently scrolling rails and panels.

`useRouteViewState` retains small presentation state that determines the layout,
such as expanded seasons, selected sections, filters, and table pages.
`useRestorableInfiniteQuery` retains the loaded page count and rebuilds that depth
after the query payload cache expires. Payloads remain in TanStack Query; action
dialogs, pending mutations, and credentials are not retained as view state.

Production uses `src/app/sw.ts`, compiled by Serwist for precaching, runtime
caching, offline behavior, and push handling. `npm run build` explicitly uses
webpack because the current Serwist integration is not compatible with the
default Turbopack production build.

The `pages`, `api-readonly`, and `api-images` caches belong to one signed-in
session (`src/lib/client-cache.ts`). Login clears them when it opens and
`/api/me` answers 401, which covers sign-out, expiry, and a session revoked from
another device; a signed-in or offline visitor keeps them. Sign-in clears them
again before it completes and refuses to sign in if it cannot. A sign-out the
server did not confirm (no connection) is remembered in `localStorage`
(`helprr:sign-out-pending`), since scripts cannot drop the session cookie: the next
signed-in shell goes straight to Login, and Login signs out before anything else.

The `pages` cache stores HTML shells stamped with the current build version;
older or unstamped shells are cache misses because they can reference removed
chunks. Shells whose CSP nonce differs from the first body nonce are never
stored and are evicted on read. Validation reads only through that first nonce,
preserving streaming and fast cached starts. A mismatched navigation response,
including navigation preload, is retried once with a plain fetch; if that fails
or still mismatches, the worker returns the precached `/offline.html`. The retry
is served directly; subsequent background revalidation can refill the cache.
In-app navigation fetches RSC payloads (network-only), never a document, so
the (app) layout's `PageCacheWarmup` posts `helprr-cache-page` to the worker
for each page it opens, and for `/` and the default page it redirects to (the
installed app's way in). The worker builds the request (`src/lib/page-warmup.ts`:
same origin, not `/api/` or `/invite`, `redirect: 'manual'` so a signed-out
redirect stays an uncacheable opaque redirect) and runs it CacheFirst through the
same `pages` plugins as a navigation (refetched once the kept copy is a day old),
then runs the build assets the document names through their usual routes, so a
page kept without being rendered can still hydrate offline. Only plain
same-origin `/_next/static/` paths count (no `..`, query or fragment, at most
200), because the document also carries server-rendered third-party text. Each
page is warmed once per worker run; that memory is cleared with the user-scoped
caches. Offline, a failed RSC fetch falls back to a hard navigation, which the
cached document answers. Calendar, Library Gaps and History reads revalidate past
the browser HTTP cache (`SNAPSHOT_REVALIDATE`: their routes send a `max-age`
and their screens show the saved-data notice), so offline they come from the
labelled `api-readonly` snapshot (at most five minutes old) rather than an
unlabelled browser copy. Reference data keeps its browser cache. The start page
(`HomeRedirect`) loads its target in full, so from the saved copy, when the in-app
redirect has had no answer for 3 seconds.
The browser does not tell a worker that a page dropped a picture it is fetching, so
`FadeInImage` posts `helprr-cancel-image` when an unfinished one leaves the page
(`src/lib/image-load-cancel.ts`); otherwise cards scrolled past load before those on
screen. A write with no answer after 6 minutes fails (`limitWrite` in
`src/lib/query-client.ts`).
`/offline.html` (also the fallback for a never-visited route) reloads itself
every 10 seconds with a meta refresh so it leaves on its own once the connection
returns; it cannot use a script because it is served with the nonce CSP.
Navigation preload is off, and the worker turns it off on activate because the
flag lives on the registration: after a cache hit WebKit cancels the preload and
the worker's wait on `preloadResponse` never settles, which kept the previous
worker busy and an update "waiting" until the installed app was force-quit. The
mismatch retry above only matters while a registration still has preload on.
The worker that first ships this was preceded by one with preload on, so that one
handover can still need a force-quit; later updates take over on their own.

Development disables the Serwist build and registers `public/sw-push.js`, a
lightweight push-only worker that avoids production precache URLs and Fast
Refresh loops. `src/components/sw-register.tsx` selects the worker by
environment and is the only registration: Serwist's own is off
(`register: false`).

VAPID is runtime configuration. `VAPID_PUBLIC_KEY` is served by
`/api/push/public-key`; the legacy `NEXT_PUBLIC_VAPID_PUBLIC_KEY` remains a
fallback. Subscriptions and preferences are per user/device, and notification
capabilities are an outer gate around per-device event preferences.

On app open and notification settings visits, the push hook compares the browser
subscription's application server key with the runtime public key before
re-registering a missing server row. After a key rotation, granted permission
allows it to unsubscribe the stale browser subscription and register a new
subscription that takes over the old server row (preferences and name are kept).
A revoked device stays revoked. If automatic recovery fails, the device is shown
as disabled and the re-enable banner offers
the same replacement with one tap. Explicit enable/disable actions clear the
re-registration notice across the banner and settings. Browser subscription
lookups time out after five seconds so an unresponsive PushManager cannot keep
the controls loading indefinitely. The Devices page flags consecutive delivery
failures with recovery guidance alongside the recorded failure and delivery times;
the subscription stores those counts/times, not the push service's error text.

Sonarr and Radarr history imports send `imported`, or `upgraded` when the
import replaced a file the episode or movie already had
(`src/lib/polling/upgrade-imports.ts`): the arr writes the old file's
`episodeFileDeleted`/`movieFileDeleted` row with `data.reason` "Upgrade" just
before the import (same second or the one before), so an import is an upgrade
when the poll's fetched history (not only its new rows; a page always reaches
back past the cursor, so a deletion the previous poll read still counts) has
such a deletion for the same episode or movie, written before the import (a
lower id, at most a minute earlier). The deletion
carries the old quality and the import the new one, for the "A → B" body.
`upgraded` is gated by `notify.media` and filtered by quality and tag like
`imported`. Migration `20261124120000_upgraded_notification_event` gave every
existing device preference and channel the choice it had for `imported`;
devices without a row get it on. A settings import of an older file does the
same: a device rule for `imported` without one for `upgraded`, and the
channels of a `users` section without `upgradedEvent: true`. Lidarr imports
are always `imported`.

The opt-in Sonarr/Radarr events (AR-17) are in `DEFAULT_OFF_EVENT_TYPES`
(`src/lib/notification-events.ts`), so a device without a row and a channel
that does not list them get none; that is also their starting state on devices,
channels and settings files from before them, so no migration or import marker
was needed. While nobody takes one (`usersWhoCouldReceive`), the pollers do not
send it at all (`wantedNotices` in `src/lib/polling/shared.ts`), so it adds no
row to the admins' notification list.
- `fileDeleted` / `fileRenamed` (`notify.media`) come from the history poll
  (`src/lib/polling/file-changes.ts`): an `episodeFileDeleted`/`movieFileDeleted`
  row is one notification per file, except reason `Upgrade` (the other half of
  `upgraded`); renames are one per series or movie per poll. Bodies name the
  title, episode, quality and reason, or the new file name, never a disk path.
- `titleAdded` / `titleDeleted` (`notify.media`): the arrs write no history for
  them, so the cache warm (`warmLibrary` in `src/lib/polling-service.ts`) hands
  each library read to `src/lib/polling/library-changes.ts`, which keeps every
  instance's `[id, name]` list in Redis (`helprr:library-ids:<service>:<id>`,
  30-day TTL) and compares. The first list, a list after the connection changed
  (`updatedAt`) and an instance that did not answer only record or are skipped;
  the new list is saved before sending, so a refused write sends nothing. It is
  saved whether or not anyone takes the events. A deleted title opens the
  library page.
- `arrUpdateAvailable` (`notify.health`, admins only): `checkArrUpdates`
  (`src/lib/polling/arr-updates.ts`) reads each Sonarr, Radarr, Lidarr and
  Prowlarr `GET /update` once a day; while no admin takes it, the apps are not
  asked and it looks again hourly (as after a failure). The release marked `latest` is announced when it is not the
  installed one and is listed above it, once per version and instance (Redis
  `helprr:arr-update:notified:<id>` plus the dedupe key). It opens Settings →
  Service status.
- "Manual Interaction Required" is the existing `importFailed` (a queue item in
  `importBlocked`, or `importPending` with a warning), for Sonarr as for Radarr.

qBittorrent's `torrentErrored` and `torrentStalled` (QBT-12, `notify.torrents`)
come from the qBittorrent poll (`src/lib/polling/torrent-problems.ts`). Each
torrent's entry in its `PollingState.lastQueueIds` carries `errored`,
`stuckSince`, `stuckSent` and `unstuckSince`, saved every poll with the rest, so no Redis key or
extra write is needed: `torrentErrored` goes out when a torrent is in `error` or
`missingFiles` and was not at the last poll (also for one new since then), and
again only after it has left those states. `torrentStalled` goes out once per
stall when `stalledDL`, `metaDL` or `forcedMetaDL` has lasted
`AppSettings.torrentStalledAlertMins` (5–1440, default 30, an admin setting
under the Torrent Stalled switch), timed from the first poll that saw it.
Before the push any other state ends the stall; after it, the stall ends only
once the torrent has been out of those states for the stall time, so one that
gets a moment of data now and then is not announced again each time.
`checkingResumeData`, `checkingDL`, `checkingUP`, `moving` and `unknown` carry
the marks over unchanged, so a torrent still errored after qBittorrent
restarts is not announced twice. The first run, and entries saved before these
marks (no `errored`), only record, so an upgrade announces nothing already
broken. While nobody takes one, `wantedNotices` drops it (no history row); the
marks are saved anyway, so turning it on later replays nothing. Both are in `DEFAULT_OFF_EVENT_TYPES`, so devices and channels without
a choice get none and no migration seeded them. They open
`/torrents/<hash>/settings` (an error: Location) and
`/torrents/<hash>/trackers` (a stall).

"Now in your library" (`watchlistAvailable`, `src/lib/polling/watchlist-available.ts`)
is sent from the Radarr/Sonarr history poll: a non-upgrade import of a title on
someone's watchlist sends that person their own copy (a follower event, gated by
`notify.watchlist` plus `movies.view`/`series.view` and `watchlist.view`). Items
match by TMDB/TVDB id, or by the arr id for items saved from a library page (with
several instances of the app, the title must match too). An upgrade (as above)
is skipped. Each watchlist item is claimed once through
`WatchlistItem.availableNotifiedAt` before sending (at most once: a failed send
is not retried), so imports on several instances, later episodes and cleared
notification lists never push again; the history dedupe key is per person per
title, for two instances claiming different saved copies of one title. The
tap opens `/watchlist?focus=<id>` (Open or Remove), the iOS stand-in for the
Android/desktop Remove button.

"New episode" (`watchingNewEpisode`, `src/lib/polling/watching-episodes.ts`) runs
right after it in the Sonarr poll. A non-upgrade episode import alerts each active
person with their own Jellyfin link (`User.jellyfinUserId`; the admin fallback to
the connection user is not used) who played that series in Jellyfin within
`UserSettings.watchingEpisodeDays` (default 14, 0 = off; Settings → Notifications
→ Watchlist), gated by `series.view` and `notify.watchlist`. Plays come from
Jellyfin's own per-user play state (`/Items` sorted by `DatePlayed`, paged until
older than the 90-day maximum or 1,000 plays, then the series' provider ids in chunks of 100),
cached per person for the watch-status TTL, so the Playback Reporting plugin is
not needed. Series match by TVDB id when both sides have one, otherwise TMDB id.
A Jellyfin error skips that person; two people in a row with no answer end the batch.
Both personal alerts claim each episode they announce in `AnnouncedEpisode`
(`userId` + `<title key>:S01E05`, inserted with `skipDuplicates`, keys sorted)
before sending, so an episode reaches a person once across instances and across
the two alerts, even after they clear their notifications; "Now in your library"
skips a series send whose episodes were all claimed already and releases
its watchlist claim for the next episode. Rows are never
pruned (one per person per announced episode). With grouping on, three or more
new episodes for a person in one poll send one grouped push.

A subscription's endpoint is a URL the server posts to, and it arrives in a
request. `src/lib/push-endpoint.ts` therefore accepts only the push services
browsers use (FCM, Mozilla autopush, Apple, Windows Notification Services): the
subscribe route refuses any other address and logs its host, and the sender
checks again before every push. A browser on another push service cannot
subscribe until its host is added there.

### Outbound notification channels

`NotificationChannel` rows (ntfy, Gotify, Apprise, JSON webhook, SMTP email)
belong to one user. `config` holds the non-secret fields; the secret fields are
one enc:v1: encrypted JSON object (`src/lib/notification-channels/config.ts`,
the TOTP/Twitch cipher) that the API never returns: it reports only which
secret fields are set. An empty secret field keeps the saved value, null clears
it, and keeping a secret while the channel's address changes is refused, the
rule masked service-connection keys follow. Every user, admins included, reads
and changes only their own channels; an admin also gets counts of everyone's.
A settings export with secrets carries only the exporter's own channel secrets.

`notifyEvent` claims the dedupe row, then selects the enabled channels that
picked the event, filters them through the same `recipientAllowed` gate as push
(capability, `ADMIN_ONLY_EVENT_TYPES`, targeted `userIds`), the owner's quiet
hours and a per-channel backoff (5 minutes doubling to 6 hours), and starts
delivery without awaiting it, so a slow endpoint never holds up a polling cycle.
Grouping happens before `notifyEvent`, so channels get grouped messages.
The history row is that dedupe marker, so deleting one (`src/lib/deleted-notices.ts`)
keeps its keys in Redis for 10 days (`helprr:notifications:deleted:<event type>`);
`notifyEvent` and the upcoming poll read them, so an event is not sent again
because its notification was cleared.

Every outbound address goes through `src/lib/outbound-url.ts`: http(s) only, no
credentials in the URL, and link-local, cloud metadata and reserved addresses
(also wrapped in NAT64, 6to4 or IPv4-compatible IPv6) refused both as typed and
for every address a name resolves to at connect time (`createGuardedLookup`;
SMTP connects to the address resolved through the same guard, with the name
kept for TLS). LAN, loopback and Tailscale addresses are allowed for an admin's
channel (the reach service connections have, which only admins manage) and
refused for anyone else's, decided by the owner's current role at save and at
send time. At most two guarded DNS lookups run at once. HTTP sends refuse
redirects to another host, bypass any proxy, and stop at 10 seconds. Sends to
one channel run one at a time in a process; after a failure the rest of a
burst is dropped, and failures within a minute count once. A failure stores only a fixed short reason (`HTTP 401`, `Timed out`),
never a response body or a secret; channel routes do not log bodies and the
logger redacts the channel secret field names.

`updateAvailable` (once per release: a Redis marker of the last announced
version plus the dedupe key `updateAvailable:<version>`, from a six-hourly
polling job using the update-check cache; `AppSettings.updateCheckEnabled` off
skips that job and makes `/api/admin/update-check` answer `disabled` without
asking GitHub) and
`securityAlert` (an admin's sign-in from a user agent family, versions
stripped, not among their last 200 sign-ins; 10 failed sign-ins
in 10 minutes, two-step sign-in turned off; raised from the security audit
writes without being awaited) are admin-only events for push and channels, and so
is `jellyfinPlaybackStart`, which names who is watching what. A member never sees
an event of `ADMIN_ONLY_EVENT_TYPES`, whatever they were granted: the preferences
and channel APIs leave them out and refuse or drop them on save, and
`historyScope` keeps them out of their list, badge and search, although a
playback row is stamped with the person streaming. A choice a member saved
earlier has no effect. "Download my data" still holds the member's own rows.

## Persistence, Migrations, and Retention

Prisma 6 and PostgreSQL are intentional. Prisma migrations are the only schema
source of truth. The Docker entrypoint applies `prisma migrate deploy` before
starting Next.js. Never use `prisma db push` as a release path, edit a migration
listed in a released snapshot, or run development migrations against stable
data.

`prisma/release-snapshots` records immutable migration names and checksums for
released versions. `npm run test:migrations` reconstructs each released baseline
in a disposable database named exactly `helprr_migration_test`, seeds
representative user/service/cleanup/audit data, deploys all current migrations,
and verifies preservation and final migration state.

Database backups come from two places. `scripts/backup.sh` runs `pg_dump` in the
database container and saves the generated secrets beside the dump. After a dump is
validated and its secrets are saved, it records the time in
`AppSettings.lastDatabaseBackupAt` with one `UPDATE` through the same container; that
write is best effort and never fails the backup.

Backups made in Helprr (`src/lib/database-backup.ts`) run `pg_dump` from the app image
(`postgresql16-client`, the bundled server's major) into `BACKUP_DIR` (`/app/backups`,
the `helprr-backups` volume; `helprr-dev-backups` for development). The connection goes
to the child only in libpq's variables (`PGHOST`, `PGUSER`, `PGPASSWORD`, ...), never in
argv, and its environment is only those and `PATH`. The dump is written to an exclusive
0600 partial file, checked with `pg_restore --list`, then hard-linked to
`helprr-backup-<UTC stamp>.dump` (renamed after a free-name check where the folder has
no hard links), so nothing is overwritten. A client past its timeout gets SIGTERM, then
SIGKILL, and the run ends either way, so a hung mount cannot hold the lock. In the Docker image the folder must be a mount (read from
`/proc/self/mountinfo`), or no backup is made: one in the container's own layer would be
lost on the next update. One run at a time per process (a promise on `globalThis`), for
**Back up now** (`POST /api/admin/database-backup`, 202, 409 while running) and the
schedule alike. Success records `lastDatabaseBackupAt` and prunes to the newest
`databaseBackupKeep` of its own names; each success or failure writes a security audit
row (`DATABASE_BACKUP_CREATED`/`_FAILED`, fields: trigger, size or reason code). The
dumps are listed by name and size and never served. `helprr-init` gives an empty,
root-owned backup folder changed in the last five minutes (a host folder Docker has just
made) to the app's user.

The poll source `checkDatabaseBackup` starts the scheduled backup (daily or weekly, on
the first poll at or after `databaseBackupHour` in the app time zone, claimed in
`databaseBackupScheduledAt` so a window is tried once) without waiting for it. A
`PUT` that changes the schedule, hour or day and makes today's window due when it was
not before claims that window (`databaseBackupScheduledAt` = now), so turning a
schedule on after the hour waits for the next one; a window already due (downtime over
the hour) is left to catch up. It pushes admins (`databaseBackup`, `userIds` = active
admins) when a scheduled run fails, and, whatever the schedule, when
`lastDatabaseBackupAt` is older than `databaseBackupAlertDays` plus six hours' grace,
at most daily (`databaseBackupAlertedAt`). With no backup ever recorded it pushes once,
when the first `User.createdAt` is older than that, and not again while
`databaseBackupAlertedAt` is set and no backup is recorded. `0` turns both off.

The admin-only `/api/admin/database-backup` serves all of this to **Settings -> Backup &
Restore** (amber when no backup is recorded or it is over seven days old;
`GET /api/settings` leaves out the backup time and schedule), and a recorded backup
ticks the setup checklist's backup step. Backups made another way are not seen. The
settings export is not a backup, does not carry the backup schedule, and does not tick
that step.

Persistent runtime data is bounded through the relevant subsystem:

- Notification retention follows `AppSettings.notificationHistoryRetentionDays`.
- Cleanup history and settled scheduled-alert occurrences use bounded history
  retention.
- Expired and idle sessions and old operation and security audit rows are pruned.
- Disk samples and log files use their own retention windows.
- Image-cache retention reconciles Redis generation and metadata records with the
  files on disk and removes orphans.

The bundled stable and development Compose stacks persist image bytes in the
distinct `helprr-image-cache` and `helprr-dev-image-cache` named volumes, both
mounted at `/app/image-cache`. Authorization decisions are never stored there:
both image routes reauthorize before cache lookup, and the Jellyfin route also
rechecks per-item access unless the user is an admin or holds `jellyfin.sessions`
or `jellyfin.stats`. A generation bump remains authoritative over browser,
PWA, Redis, foreground fills, and background refreshes.

Fresh files are returned without queue or rate accounting. Expired files inside
the stale window are returned immediately and schedule one low-priority,
generation-safe refresh. True misses enter a bounded per-instance fair queue,
coordinate five-per-user/sixteen-global running leases through Redis, and charge
the per-user token bucket only immediately before a real upstream start. Local
promise coalescing and the Redis fill lock prevent duplicate fetches. Successful
transforms are written to randomized immutable files before a short, bounded
quota-lock transaction registers metadata and performs deterministic LRU
eviction. Retention uses a separate renewable-duration maintenance lease.
Settings and administrator support bundles expose only bounded aggregate image
diagnostics; source URLs, cache keys, filesystem paths, credentials, and raw
user identifiers are excluded.

`/api/image` always re-encodes, so Sharp metadata validation is followed by one
full transform decode; pass-through `/api/jellyfin/image` keeps the separate
full-decode validation. TMDB URLs are right-sized server-side without changing
the logical cache key. The PWA caches only non-stale `/api/image` responses for
a fixed seven days from fetch and never caches Jellyfin artwork. Jellyfin artwork
is requested from Jellyfin as WebP (default quality 80) and served
`private, no-cache` with a strong ETag of the bytes, so the browser revalidates
each use and gets an empty 304 only after both authorization checks pass.

An upstream 404, 413 or 415 is remembered in Redis for ten minutes per cache key
and generation (`helprr:cache:image-negative:*`), and both routes send that
answer as `private, max-age=600`, so a broken image is not refetched upstream on
every render; a browser can therefore keep showing it for up to about twenty
minutes. Stale bytes are still served meanwhile, without a background refresh.
Outages, timeouts and rate limits are never remembered, and without Redis every
request goes upstream as before.

When adding a new history or audit table, define and test its retention behavior
instead of leaving it unbounded.

## Health, Readiness, and Diagnostics

`GET /api/health` is unauthenticated liveness only: a success means the Node
process can serve a request and says nothing about dependencies.

`GET /api/ready` performs bounded checks for PostgreSQL, Redis, and the exact set
of fully applied migration directories. It returns HTTP 200 only when all checks
are `ok`, otherwise 503. From the moment a SIGTERM/SIGINT drain begins it reports
`stopping` (503), so nothing reading readiness sends the draining instance new work. Responses expose coarse status only, never connection
details or secrets.

Admin diagnostics include an update notice and downloadable support bundle. The
bundle collects version/runtime metadata, coarse readiness, safe database counts,
service configuration presence, migration names, and recent logs. It redacts
known current secrets, URL credentials, sensitive fields, and likely historical
credential shapes. A redacted support bundle is still private operational data.

Settings imports are hostile input: validate schema, reject unsafe values, and
preserve secret-handling behavior before applying any imported configuration.

An import is checked before any database work: 4 MiB, 20,000 array entries and
50,000 object properties for the document, then per-section limits
(`src/lib/settings-import/limits.ts`) where the app itself caps the data
(dashboard layouts, notification rules), plus YouTube channel and playlist
follows (2,000 each, far more than the daily API quota can poll), which are
written row by row, so no export of a real install is refused. Each section lives in its own module under `src/lib/settings-import/`;
the large ones (watchlists, alerts, anime mappings) are validated and normalized
before the transaction opens and written with bulk statements. The whole import
is one transaction, so a failure in any section saves nothing, with an explicit
60-second timeout (`IMPORT_TRANSACTION_TIMEOUT_MS`). Its duration and per-section
counts are logged, never values. A document at the size limits commits in well
under a second into an empty database; the slowest one the limits allow (about
4,000 user accounts, still written one by one) takes about 9 seconds on local
PostgreSQL. `src/lib/__tests__/settings-import.integration.test.ts` measures
both against a disposable PostgreSQL (`SETTINGS_IMPORT_TEST_DATABASE_URL`, a
database named `helprr_import_test`) and checks that a failure in each section
rolls back the others.

The `users` section matches accounts by the request's `usersMode`
(`src/lib/settings-import/users-mode.ts`), which is not part of the file:
`restore` matches the bootstrap admin by its fixed id and other accounts by id,
then username, and creates missing ones under the file's id; `match-username` and
`keep-first-admin` match by username only and give new accounts fresh ids, since
every install's first admin shares `user-bootstrap-admin` and another install's
ids mean nothing here. `keep-first-admin` skips any entry that reaches this
install's bootstrap admin. `restore` applies the file's bootstrap entry first, so
a same-named entry earlier in a reordered file cannot update that account in its
place. A request without a mode is `restore`, the behaviour before the choice
existed; an unknown one is refused before the step-up. Whatever entry reaches the
bootstrap admin, it stays admin, active and on the admin template. The importer's
own role and status are kept. A new password for them ends their sessions, and so
does a rename while they are signed in through the trusted proxy header (that
session names its account by username); the response says so
(`importerSignedOut`, with the username to sign in with). The session can end at
commit, seconds before the answer (the follow-ups run first), so the dialog defers
the 401 redirect to Sign in for the whole request (`deferLoginRedirect` in
`src/lib/query-client.ts`). A signed-out answer turns that into a hold, so the
message stays until the importer goes to Sign in; any other answer or an error
releases it, and a 401 that came meanwhile then goes to Sign in.
It preselects `keep-first-admin`, and reads this install's users to warn about
both the importer's account and the bootstrap admin.

After the import transaction commits, `src/lib/settings-import/follow-ups.ts`
brings the running server in line with it: loading app settings, purging the
image cache (`purgeOlderCacheGenerations`, which fails loudly and sweeps every
older generation, so a retry finishes what a failed run left; the Settings
toggle keeps its fail-soft purge), restarting polling and the cleanup schedulers, pruning orphan
strikes, resolving release alerts, clearing the dashboard layout cache and
repairing default instances. A step that fails does not fail the saved import.
It comes back in the response's `warnings` with fixed text (never an upstream
error, credential or header). The Backup page keeps them across the reload that
applies an import and shows them with a Retry button. Each step reads
what it needs from the database, so `POST /api/settings/import/follow-up` can
re-run it without the file. That retry keeps the import's boundary: a member may
retry only the resolution of their own alerts.

## Docker and Release Boundaries

The stable and development Compose files are standalone stacks. They use
different container names, networks, image-cache/database/Redis/log volumes, databases, credentials, and host
ports. Source and `edge` builds belong only in the development stack. Stable
application replacement must target only `helprr`; PostgreSQL and Redis remain
running unless a separately authorized recovery procedure requires otherwise.

GitHub CI runs `git diff --check` on the change, a production dependency audit,
settings-export validation, ESLint, Vitest, Prisma validation, released-snapshot
upgrade tests, and a production build. On a pull request it also validates both
Compose files, each with its own generated env file, builds the amd64 image,
starts it with the stable Compose file until `/api/health` and `/api/ready`
answer 200, and scans it. Every
workflow action is pinned to a commit SHA, and Dependabot proposes updates to
those pins against `development`. Docker publication
builds native amd64 and arm64 images, scans both with Trivy, and assembles the
multi-architecture manifest only after both pass.

A push to `development` publishes `edge`. A version tag builds only the exact
version image and a draft release with the no-clone deployment assets. Stable,
minor, and major aliases move only after the exact digest has been backed up,
deployed, and smoke-tested through the manual promotion workflow, which scans both
images again first. See
`maintainer-development-release-workflow.md` for the complete runbook.

## Current Technology Constraints

- Next.js 16 renamed `middleware.ts` to `proxy.ts`. A proxy always runs on the
  Node.js runtime and rejects the `runtime` segment config; it must stay
  DB-free and never exit the process, since it runs on every request.
- Tailwind CSS 4 uses `@tailwindcss/postcss`.
- Prefer Sonner over deprecated toast components.
- Strict TypeScript service-worker code requires Web Worker-specific typing;
  `src/app/sw.ts` is intentionally outside the main DOM-oriented type path.

## Twitch and YouTube archivers

Both run on one shared engine. `src/lib/archive/` and `src/worker/archive/` hold what they
share, each row carries an `ArchivePlatform`, and a `PlatformAdapter` supplies what differs.
The section below describes the engine through Twitch. YouTube differs as follows.

- **Tools:** YouTube has its own yt-dlp (`ytdlpYoutube`), so updating it cannot move Twitch's
  tested version. `extractorFailures` and `toolsPausedAt` are per platform, and `claimJob`
  takes the platforms it may claim. A failed install or smoke test never stops the worker or the
  other platform: each tool keeps the version it has, a platform's downloads wait only without
  one, and the worker tries again every 30 minutes. `PlatformTools` (`platform-tools.ts`) holds
  that state per platform, apart from `main.ts`, which cannot be unit tested because it starts
  on import. The heartbeat's `tools.ytdlpFailed`, `tdFailed` and `ytdlpYoutubeFailed` name the
  version that could not be installed: the queue pages show them, and the YouTube
  settings show the last.
  `KNOWN_GOOD` in `tools.ts` is the least a tool may be: a start installs it over an older
  version, which also ends a pause, and keeps a newer one that an update or a repair installed.
  So a restart no longer undoes a bad update. A pin wins, up or down, and stops updates
  and repairs of that tool. Clearing a pin keeps a newer version and moves an older one forward
  to the known good one. All pins share the JSON column `ArchiveSettings.pinnedTools`, but the
  Twitch settings hold only `ytdlp` and `td` and the YouTube settings only `ytdlpYoutube`.
  `tool-pins.ts` writes each side in one statement that keeps the other's, and the worker
  applies them apart, so a bad pin on one platform cannot hold up the other.
- **Library:** Compose mounts `/dev/null` at `/media/youtube` when no folder is chosen, so
  nothing is created and nothing can be written. YouTube joins `PLATFORMS` only after
  `isMountedFolder` confirms a mounted directory.
- **API quota:** counted per Pacific day with conditional updates, so requests running
  together cannot lose a count or pass a limit. `search.list` has its own daily bucket.
- **Discovery:** one unit per channel for its uploads list, then `videos.list` only for new
  ids and streams that have not ended. A playlist spends one unit on its item count, and
  reads its items only when that moved. Titles come free with the list. A video a sweep adds
  is `pending` on its playlist row until its alert is out and its download is queued, so a
  sweep that stops halfway repeats it; a list's first sweep marks nothing.
- **`FORMATS` jobs:** a small lane with one reserved slot, so a person is never kept waiting
  by long downloads. Only format ids, picture sizes, codecs and byte sizes are stored, never a
  format link, and the job row is removed when it finishes.
- **One format decision:** `pickDownload` in `src/lib/youtube/formats.ts` is used by the sheet
  on the stored list and by the worker on a fresh list, which then passes exact format ids to
  yt-dlp. So what the sheet shows is what is fetched, and no yt-dlp selector can disagree.
  Quality outranks codec. A format's quality is YouTube's own label, or the smallest standard
  frame it fits, never its height alone: 2:1 and portrait videos would be misnamed. The worker
  records its choice in `chosenFormat`, for the Queue and the video page.
- **Spare account:** stored `enc:v1`, write-only through its routes, and written to a mode 600
  file for one job only when a video needs it. With no working account an age-restricted job
  stops before YouTube is asked, because repeated failed logins could harm the account.

### Automatic cleanup

Twitch's cleanup only runs when a person presses Run. YouTube's `sweepWatchedVideos` runs
hourly, so its safety rules are strict. Change them only with care.

- The watched rule is YouTube's only cleanup rule, so an unwatched video can never clear
  itself. Keep the latest and Delete after are Twitch's: the YouTube rules pages don't offer
  them, and values stored earlier stay but are ignored.
- A watch from before the file was saved does not count (`watchedSinceSaved`, Twitch's cleanup
  too): Jellyfin gives a deleted video that is downloaded again its old item id and date.
  Downloading over a saved copy counts as saving it anew (`publish()` moves `createdAt`).
- It reads as the stored viewer on the stored connection, and checks the connection's
  fingerprint, because editing a connection keeps its id. There is no fallback to another user.
- Any failed read stops the sweep. It does not use `loadPlayedDates`, which returns nothing on
  failure. Sessions are read last, and a video playing now is skipped.
- 20 files a sweep and 50 a day. Going over pauses cleanup and sends a push.
- The worker checks keep forever, cleanup on and the rule generation under the file lock, and
  claims the file there with `REMOVING_STAGE`. Removal stays outside the lock, so a slow disk
  cannot outlast it. `setKeepForever` takes the same lock, and refuses once a file is claimed.
- Accepted: the worker has no Jellyfin access, so playback starting in the moments after the
  session check is not seen. The video is already watched and can be downloaded again.

### Seen and watched

Seen is Helprr's own `CreatorVideoState.seenAt`. Watched is the viewer's Jellyfin played state,
which the cleanup rules go by. `/api/{twitch,youtube}/videos/state` reads and marks both, up to
100 videos a request (`src/lib/archive/video-state.ts`).

- The client sends the videos to mark watched and those to mark seen in separate lists. Watched
  also needs `jellyfin.watchedState` and a linked account.
- Jellyfin goes first. A video it refuses is left alone in Helprr too, so nothing says watched
  that Jellyfin does not. The answer names both halves per video.
- `libraryHiddenFrom` reads the user's Jellyfin folders, so someone who may not open the library
  is only offered seen. Listing items by id would not tell: Jellyfin answers for hidden ones too.
- `markPlayed` sends the date. Without it, Jellyfin keeps the date of an earlier, unfinished
  play, and cleanup could delete the video at once.
- A video already in the wanted state is skipped: marking it again would move its watched date,
  and unmarking a part-watched one would lose its place.
- `?cleanup=1` adds the days after which cleanup may delete a video once this user has watched
  it. The bulk mark asks for it and warns first.

### What counts as new

`feedWhere` in `src/lib/archive/feed.ts` holds the rules. The badge (`countNewVideos`), the New
filter, "N new" per channel and the flags on each row all come from it, so they cannot differ.

- A video counts when it arrived through a source whose bell is on, `sourceCreatedAt` is at most
  90 days old, and it is not seen. A date in `CreatorVideoState.seenAt` is seen. Without a row, a
  saved file (`UserSettings.downloadedCountsAsSeen`) or an `ArchiveDeletedFile` of kind `FILE` is
  seen too. Those two are read, never written, so they hold for every user and follow the setting.
- A row without a date is "Mark unseen" and wins over both. Showing a hidden video again
  therefore deletes a row that only hiding made.
- Prisma leaves an empty `OR` out beside other conditions, which would match everything.
  `arrived` returns an impossible condition instead when no source is left.
- All playlists go into one subquery. One each made PostgreSQL compile the badge query (JIT).
- `POST /feed/seen` covers more than New: muted sources, Shorts and saved videos as well, so a
  bell or setting switched back later does not bring back what was dealt with.
- **Scrolling** (`scroll-tracker.ts`, `use-seen-on-scroll.tsx`): a card counts after a second at
  60% on screen, once it leaves through the top. Nothing counts before the first scroll gesture,
  as the page may still be restoring its position, nor during a selection. Batches go to
  `/videos/state` with `scrolled`, which only adds rows and so cannot undo "Mark unseen".
- **The New list is held still** (`feed-cache.ts`): the first page's server time goes back as
  `asOf` with every later read, and what was seen, saved or deleted after it stays listed. So the
  offset paging skips nothing. A refresh, other filters or a new visit let go of it; Back does not.
- **Jellyfin** (`jellyfin-watched.ts`): the poller asks once per linked user every three minutes,
  at most 200 items at a time in turn, only about unseen saved videos. An error marks nothing.
  "Mark unseen" holds unless `LastPlayedDate` is later than the mark.

## Twitch archiver

Optional, and off until a Twitch connection is saved. Admin-only by default: the
`twitch.*` capabilities are not in `MEMBER_ALLOWED`.

- **App** (the normal image): UI, API, authorization, per-user state, Helix
  discovery in `pollTwitch`, the rules engine, enqueueing, notifications, and
  every Jellyfin call. It never reads or writes media files or runs an external
  program.
- **Worker** (`helprr-twitch-worker`, Compose profile `twitch` or `youtube`): the only process
  that runs yt-dlp, TwitchDownloaderCLI and ffmpeg, touches the library, or uses
  `/dev/dri`. It holds no Helix credentials, no Jellyfin access and no push keys.
- They talk only through PostgreSQL. There is no new HTTP surface and `src/proxy.ts`
  is unchanged. The app owns migrations; the worker waits for them and never runs one.

Invariants:

- Enqueueing goes through `enqueueDownload`: at most one active download per video,
  checked under an advisory lock, and `clientRequestId` makes a repeat harmless.
- The worker claims with `FOR UPDATE SKIP LOCKED` and a 60 s lease renewed every 20 s.
  A write back is conditional on still owning the lease, so a takeover wins. A
  shutdown requeues what was running and gives its attempt back. A worker that dies
  does not, and a job whose sixth attempt ends that way is failed (`workerStopped`).
- Child processes lead their own process group and are killed as a group, or
  ffmpeg outlives yt-dlp. Arguments are arrays with no shell; tokens are mode-600
  files, never argv; yt-dlp's JSON holds signed URLs and stays out of errors.
- A file is published with its sidecars first and the video last, from staging on
  the same disk. Jellyfin finds items by the tag `twitch-v<id>`, never by path, and
  paths are never sent to the browser.
- `autoDownloadEnabled` is off by default and is checked before the rule layers, so
  no rule, urgency or backfill can queue anything while it is off.
- A re-encode swaps under the same name, so Jellyfin keeps the item and its watched
  state, only after validation and only if at least 10% smaller. The original is
  kept for `keepOriginalDays`, and its deletion is audited.
- Retention revalidates each candidate at run time, and never deletes a keep-forever
  file or one with a job in progress. An unreachable Jellyfin means nothing is known
  to be watched, so the watched rule then deletes nothing.
- Three extractor failures in a row, across jobs, pause downloads and send a push: that
  pattern points at the tools rather than a video. The worker installs newer tools then,
  or when the owner asks, and never while a download is running.
- The worker creates library files group-writable and adds group write to older ones, so a
  Jellyfin sharing the worker's group can delete them. The worker then forgets a file that vanished, every two minutes, and
  sweeps its sidecars with an audit row. It acts only on a clear not-found, and only with
  the `.helprr-library` marker present, so an unmounted disk cannot look like a deletion.
- `pollTwitch` spends nothing on a streamer with no subscribers. Subscribing again takes
  a new silent baseline, so a gap cannot arrive as a flood of pushes.
- Polling and rules are per creator (and per playlist), not per follower: anyone still
  following keeps it polled and its rule downloading, and so does a followed YouTube playlist
  holding a channel's videos. So an unfollow answers whether anyone else still follows and,
  to a `*.manage` holder only, how many and whether a rule would still download
  (`src/lib/archive/followers.ts`, before title or length conditions). For a channel or
  streamer the page then offers **Turn off auto-download** through the normal policies
  route; for a playlist it links to the rules of up to three of its channels whose rules
  still download. Only `*.manage` holders get a creator's or playlist's follower count, and
  never names.
- A user's own Twitch sign-in (`TwitchUserLink`, device code flow) has one scope,
  `user:read:follows`, and importing follows only ever adds subscriptions.
- A video's category comes from the live stream or its chapters, because Helix has none,
  so older videos have no category.
- The Library (`/twitch/library`) reads `ArchiveMediaFile`, and `serializeFile` is the only
  shape that leaves the server, so a stored path never reaches the browser. `sizeBytes`
  is always the file as it is now; a re-encode keeps the size before it in
  `originalSizeBytes`. Deleting and restoring an original are worker jobs
  (`DELETE_ORIGINAL`, `RESTORE_ORIGINAL`) like any other file change: the app only
  queues them, under the same per-file advisory lock as `enqueueFileDelete`, and refuses
  while another job is on the file. A restore is one rename over the same name, so the
  video is never missing and Jellyfin keeps the item.
- A re-encode at `REENCODE_NOW_PRIORITY` or above skips the night window and the Jellyfin
  hold, because a person asked for it. Anything below still waits for both.
- `ArchiveDeletedFile` is the Library's own record of what was deleted. It is separate from
  `FileOperationAudit`, which holds paths and is pruned on its own schedule.
- Creators, videos, files, jobs and deletion history carry a `platform`. Ids, folder names,
  paths and request ids are unique per platform, and every Twitch route names `TWITCH`, so an
  id from another platform finds nothing. `platform-isolation.integration.test.ts` proves this
  on PostgreSQL, because mocked queries cannot.
- Each platform has its own library root, from `libraryFor(platform)`. Every file operation
  takes the root from the file's own platform, and the path helpers have no default root. The
  worker stops at start if the roots it uses overlap, including through a link, and never
  follows a link on the way from a root to a file.
- Shared rows, cards and hooks live in `src/components/creators`. They take the API path, links
  and permissions from `CreatorPlatformProvider`, which has no default, so a page outside a
  section fails instead of showing another platform's data.
- Twitch settings live in `ArchiveSettings`, not `AppSettings`, because `GET /api/settings`
  returns that row to any signed-in user. The browser token is `enc:v1` and no API
  returns it.
