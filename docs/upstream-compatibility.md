# Upstream compatibility

Last verified: **2026-10-07**, from Helprr's isolated development stack on the
Helprr 1.6.0 release commit. Every product version below was read back that day
through Helprr's own connection test, and every integration answered a live read.
Five services had moved to a newer version since the previous check, so their rows
now name both versions and say which evidence belongs to which; see
[2026-10-07 re-verification](#2026-10-07-re-verification) for what was and was not
re-run.

Earlier checks: the first matrix dates from **2026-07-14** (Helprr 1.1.0). The
`JELLYFIN` row was re-verified on **2026-08-28** for the in-app Watch and playback
work; see [Jellyfin in-app playback](#jellyfin-in-app-playback). Jellyfin
**12.0.0** was checked on **2026-09-13** with the qualification limits below.

## How to read this matrix

The versions below are exact, point-in-time reference versions that Helprr has
actually connected to. They are not minimums, maximums, or promises that every
release between two versions is compatible. The API contract column records the
namespace Helprr currently calls; it must not be read as a supported product-version
range.

No minimum or maximum upstream version is claimed yet. A different patch, minor, or
major version may work when it preserves the same API, but it remains unqualified until
the affected Helprr flows are tested. Unversioned hosted APIs can change without a
product release number.

## Verified reference versions

| Service type | Integration | API contract used by Helprr | Exact version verified | Verification evidence |
| --- | --- | --- | --- | --- |
| `SONARR` | Sonarr | REST `/api/v3` | `4.0.20.3014` (two instances); `4.0.19.2979` (earlier qualification) | On `4.0.20.3014`: system-status probe; live series, queue, history, and wanted reads; unmatched-download queue listing, manual-import scan, series re-evaluation, and manual import (see below). On `4.0.19.2979`: live cleanup, file, and whole-series operations |
| `RADARR` | Radarr | REST `/api/v3` | `7.0.3.10918` (two instances; interactive-search grabs only); `6.4.4.10685` (two instances); `6.2.1.10461` (earlier qualification) | On `7.0.3.10918`: interactive search and its plain, searched-movie and Manual grab bodies (see Interactive-search grabs). On `6.4.4.10685`: system-status probe; live movie-list and quality-profile reads; paged reads checked. On `6.2.1.10461`: live cleanup and whole-movie operations |
| `LIDARR` | Lidarr | REST `/api/v1` | `3.1.2.4913` | Authenticated system-status probe; live track-file and album operations. Artist-list and health reads re-run 2026-10-07 |
| `QBITTORRENT` | qBittorrent | Web API `/api/v2` | `v5.3.1` (client calls only); `v5.1.4` | On `5.3.1`: see qBittorrent 5.2 and 5.3. On `5.1.4`: authenticated app-version probe; live queue, cleanup, keep-data, and delete-data operations. Torrent-list, transfer-summary, and category reads re-run 2026-10-07 |
| `PROWLARR` | Prowlarr | REST `/api/v1` | `2.5.2.5491`; `2.4.0.5397` (earlier qualification) | Authenticated system-status probe on both; live indexer-list, status, health and history reads and `PUT /api/v1/indexer/bulk` enable, priority and tags (other properties unchanged, unknown id refused), `GET`/`POST /api/v1/search` with a real grab, and applications list and test on `2.5.2.5491` |
| `JELLYFIN` | Jellyfin | Unversioned REST routes such as `/System/Info`, `/Items`, `/Items/{id}/PlaybackInfo`, `/Videos/{id}/…`, `/Audio/{id}/…`, `/Sessions/Playing*`, `/Users/AuthenticateByName` | `12.2.0`; `12.0.0` and `10.11.11` (earlier qualifications) | On `12.2.0`: catalog reads, playback negotiation, HLS and subtitle delivery through the media proxy, member-attributed sessions under a new device id, resume, proxy refusals, and Playback Reporting reads; in-player direct play, remux, transcode, track and quality changes, libass, burned-in PGS, and Live TV on 2026-10-08 (see below). On `12.0.0`: live v12 API, catalog, and Chrome HLS playback checks with legacy authorization disabled (see below) |
| `TMDB` | TMDB | Hosted API `v3` | No product version exposed | Authenticated `/configuration` request succeeded; Discover read re-run 2026-10-07 |
| `ANILIST` | AniList | Hosted GraphQL API at `graphql.anilist.co` | No product version exposed | OAuth-authenticated Viewer query succeeded; Anime home read re-run 2026-10-07 |
| `SEERR` | Seerr | REST `/api/v1` | `3.4.1`; `3.3.0` (earlier qualification) | Authenticated current-user and status probes on both; live request-list and user-list reads on `3.4.1` |
| `TWITCH` | Twitch | Hosted Helix API at `api.twitch.tv/helix`; OAuth client-credentials at `id.twitch.tv/oauth2` | No product version exposed | On 2026-10-30: app-token request, `/oauth2/validate`, device code sign-in, and `/users`, `/streams`, `/videos`, `/search/channels` and `/channels/followed` reads against the live API |
| `YOUTUBE` | YouTube | Hosted YouTube Data API v3 at `www.googleapis.com/youtube/v3`, using an API key | No product version exposed | On 2026-11-01: `channels` by handle, `playlists`, `playlistItems` including the `UULF`, `UUSH` and `UULV` lists, `videos` with live and rating details, and `search` for channels, against the live API. Google's quota page (updated 2026-10-15) gives `search.list` its own 100 calls a day, apart from the 10,000 units, so Helprr counts it separately |

The live probes above used the isolated Helprr development database and application.
They made read-only status, configuration, or viewer requests. The destructive-flow
evidence refers to intentionally created test downloads/media and did not target the
stable Helprr database. The 2026-10-07 manual imports are the exception: they imported
real hand-added downloads into the library, on purpose, through a local build.

### 2026-10-07 re-verification

Versions and live reads were taken from the development stack on Helprr 1.6.0
(`2ea86dc`), signed in as an administrator. The feature flows ran earlier the same
week on the builds named with them.

- **Versions.** Each version in the matrix is what `POST /api/services/test` returned
  that day, the same probe as **Settings → Instances → Test**. Sonarr, Radarr,
  Prowlarr, Jellyfin, and Seerr had moved since the previous check; Lidarr and
  qBittorrent had not. AniList signs in with OAuth and has no connection test, and
  TMDB reports no version.
- **Live reads.** Through Helprr's own routes, each of these returned live data:
  Sonarr series, quality profiles, queue, history, and wanted; Radarr movies and
  quality profiles; Lidarr artists and health; qBittorrent torrents, transfer
  summary, and categories; Prowlarr indexers and status; Jellyfin system info,
  libraries, counts, and sessions; Seerr requests and users; TMDB Discover; and the
  AniList-backed Anime home.
- **Sonarr `4.0.20.3014` feature flows**, exercised on 2026-10-06 and 2026-10-07
  while building Helprr 1.6.0, on a local build unless noted:
  - The queue listed a hand-added download Sonarr could not match once Helprr
    asked for unknown-series items, and polling announced it as "Manual Import
    Required".
  - The manual-import scan returned each file's own series, season, and episode.
    For a pack Sonarr returned as "Unknown Series", its re-evaluation with the
    series supplied mapped all 25 files.
  - Two manual imports ran through Helprr, of ten and of 25 files. Sonarr dropped
    the first from its queue; after the second the Activity badge returned to 0
    and each file carried its release group.
  - Paged reads against the live instance honoured page sizes of 1,000 and 5,000,
    reported totals that matched the rows delivered, and returned history newest
    first. The same check passed on Radarr `6.4.4.10685`.
- **Jellyfin `12.2.0` playback re-qualification.** Run through Helprr's own routes
  on the development stack, signed in through `/Users/AuthenticateByName` as a
  Jellyfin-linked administrator. Unless marked as seen in a player, these are
  API-level checks: the request Helprr sends and the bytes or state Jellyfin
  returns.
  - **Catalog.** Library views, home rails, next-up, resume, recently added,
    search, paged movie and series queries, filters, and the Live TV listing
    returned live data.
  - **Negotiation and delivery.** `PlaybackInfo` for a 4K HEVC film with a
    transcode-only profile returned an HLS transcode. The master playlist, the
    variant playlist, and the first media segment came back through
    `/api/jellyfin/media`, with every playlist entry on a Helprr URL and no
    `api_key` or `ApiKey`. A text subtitle (`mov_text`) was delivered as WebVTT.
    This check read the playlists, not the negotiation response itself, which
    still returned the upstream media source with `ApiKey` in its
    `TranscodingUrl`. Its `mediaSource` is now limited to the fields the player
    reads, and its item no longer carries the file path or a media source's
    address and headers. On 2026-10-09 a local build of that fix, negotiating a
    1080p H.264 film against the same server with a transcode-only and a
    direct-play profile, returned no credential-shaped parameter anywhere in the
    response (both negotiated a transcode), and the film played with its ASS
    track in a desktop Chromium browser and in Safari on the iOS Simulator
    (iOS 27). The negotiation and catalog item responses for a film, a series,
    an episode and a Live TV channel carried no `Path`, `RequiredHttpHeaders`,
    `EncoderPath`, `OpenToken`, `TranscodingUrl` or `DirectStreamUrl`.
  - **Token/DeviceId independence.** The member token had been minted against the
    per-account device id. Playback reports were then sent under a new, never-used
    browser device id: Jellyfin listed a session for that device id owned by the
    signed-in member, accepted `/Sessions/Playing/Progress`, and its position
    advanced across successive reads. One stored token per member is still
    sufficient on `12.2.0`.
  - **Track, seek, and quality requests.** Asking for the second audio track, a
    subtitle track, a start offset at half the runtime, and a 1.5 Mbps cap each
    produced a stream that carried the choice. These were negotiated, not played.
  - **Stop and resume.** A stop at 10% saved exactly the ticks sent
    (`6315584000`) in the item's user data, the item appeared in Continue
    Watching, a fresh negotiation started from that offset, the active encoding
    was released, and the session disappeared. The position was then reset.
  - **Refusals.** The media proxy answered `404` for a non-allowlisted path, two
    path-traversal forms, and an unknown item id, and `401` without a Helprr
    session.
  - **Playback Reporting and administration reads.** Activity, hourly, movie, TV,
    device, and playback-method reports, user lists, devices, users, scheduled
    tasks, and the activity log returned data. A favourite was toggled and
    restored.
  - **Seen in a player.** An episode played as a transcode in the installed app on
    the iOS Simulator (iOS 27) with English subtitles displayed, and a film played
    in a desktop browser at 1440×900. Both showed as a session under the member
    and left none behind when stopped. Two transcoded playbacks earlier that day,
    on the development server at `cc3494a` and on a local build, behaved the same.
- **Jellyfin play history for library cleanup, 2026-11-07.** Read-only, on the
  development stack's Jellyfin (11 users), to fix what library cleanup reads:
  `Series` items carry `UserData` without `LastPlayedDate` (only episodes and
  movies have it); a play in progress or stopped early has `PlayCount > 0` and
  a `LastPlayedDate` but `Played: false` and no position, so neither
  `Filters=IsPlayed` nor `IsResumable` returns it; `SortBy=DatePlayed&SortOrder=Descending`
  lists every dated item before the undated ones; `/Sessions` answers an array
  whose entries carry `NowPlayingItem` only while something plays. Helprr reads
  all three (played, resumable, the dated scan) plus sessions.
- **Jellyfin `12.2.0` in a player, 2026-10-08.** Played on the development stack
  at `e1ee60c` (Helprr 1.6.0 plus documentation commits) as a Jellyfin-linked
  administrator, in desktop Chrome 154 and in Safari on the iOS Simulator
  (iOS 27). The delivery method was read from Jellyfin's session list, because
  Helprr labels a remux as a transcode.
  - **Direct play.** An H.264/AAC MP4 played from `stream.mp4` over range
    requests under a `DirectPlay` session, in both browsers. An H.264 MKV played
    directly in Chrome.
  - **Remux and transcode.** A HEVC MKV played as fMP4 HLS with the video and
    audio copied, in both browsers. A 4K Dolby Vision/HDR10 film played in Chrome
    with the video copied and its E-AC-3 audio transcoded.
  - **Changes inside a playing session.** In both browsers: switching the audio
    track, switching the subtitle track, seeking by dragging the bar, and
    lowering the quality, which delivered 1280×720. In Chrome also: a jump from
    the chapter list, and a quality change while paused, which kept the exact
    position. Stopping saved the resume position.
  - **ASS/SSA through libass.** Rendered through libass in Chrome, where all 23
    of an episode's attached fonts were fetched through the media proxy. On the
    iOS Simulator this build burned ASS/SSA in instead: the libass canvas was
    never sized under Safari's native HLS. That was fixed in #280, merged after
    1.6.1.
  - **Burned-in PGS.** Present in the picture in both browsers; in Chrome
    confirmed by comparing the same frame with the track on and off.
  - **Live TV.** One channel played in Chrome as a live HLS transcode under a
    `TvChannel` session. The player showed it with the on-demand seek bar; it
    now reads `IsInfiniteStream` from the negotiated source and shows a LIVE
    indicator instead, with no scrubber, clocks, or ten-second skips. On
    2026-10-12 a channel also played in Safari on the iOS Simulator (iOS 27)
    against the development server, marked LIVE with no seek bar. That was a
    feature flow on the Simulator only; Safari on macOS and a physical iPhone
    were not run.
  - **Defects found, fixed in Helprr 1.6.1.** All three predate `12.2.0` and none
    is a Jellyfin contract change: Chrome drew native text subtitles through the
    seek bar while the controls were up (see the corrected cue-placement entry
    under [Jellyfin in-app playback](#jellyfin-in-app-playback)); a single tap
    on the seek bar in iOS Safari did not seek, and the next touch applied that
    tap's position; and the Skip Intro and Next episode buttons covered the
    controls of an open panel. The fixes were checked on a local build in
    desktop Chrome, on the iOS Simulator, and in Chrome 149 on the Android
    emulator.
- **Trickplay and alternate versions on `12.2.0`, 2026-10-18.** The reference
  server has neither, so a synthetic two-minute test-pattern movie was made in
  two versions (`- 1080p` and `- 720p` files, H.264/AAC in MKV) and put in a
  temporary library with trickplay extraction on. Jellyfin grouped the files as
  one movie with two media sources and generated 320 px tiles for each (10 × 10
  sheets, one tile every 10 seconds). Played on the development server in
  Chromium as a Jellyfin-linked member; the library and files were removed
  afterwards.
  - **Trickplay.** Hovering the seek bar at 1:12 showed that position's tile,
    fetched through the media proxy from `/Videos/{id}/Trickplay/320/0.jpg` with
    the playing version's `MediaSourceId`. A click there seeked, and playback
    carried on.
  - **Alternate versions.** Playback started the first version (1080p,
    negotiated as HLS in this browser). Asking `/api/jellyfin/stream/info` for
    the 720p source returned that source, 1280 pixels wide, as direct play.
    Helprr has no version picker: it picks a media source itself (the first
    that can be direct played, then direct streamed, then transcoded), where
    jellyfin-web lets the viewer choose.
- **Not re-run on the newer versions.** These still rest on the earlier
  qualification named in the matrix:
  - Download Cleaner and Queue Cleaner removals, and every delete flow, on Sonarr,
    Radarr, and qBittorrent. The rewritten import confirmation was replayed against
    real history, not against a live removal.
  - Radarr's unmatched-download listing and movie chooser, which are covered by
    tests only: there was no unmatched movie download to try.
  - Queue Cleaner removals on Lidarr (`DELETE /api/v1/queue/{id}` with
    `removeFromClient`, `blocklist` and `changeCategory`, then `AlbumSearch`),
    added 2026-11-07 and covered by tests only.
  - Prowlarr and Seerr beyond the reads above.
  - On Jellyfin `12.2.0`: token revocation, which means revoking a live member
    token; Live TV in Safari on macOS (Safari was run only on the iOS
    Simulator, above); and playback on a physical iPhone.

### Jellyfin 12 compatibility (2026-09-13)

The configured server returned `Version: 12.0.0` and
`EnableLegacyAuthorization: false`. Its live `/api-docs/openapi.json` and the
[official v12.0 server source](https://github.com/jellyfin/jellyfin/tree/v12.0)
were compared with Helprr's client and media proxies. See also the
[Jellyfin 12 release notes](https://jellyfin.org/posts/jellyfin-release-12.0/).

- Catalog calls now use `/UserViews`, `/Items`, `/Items/Latest`, and
  `/Items/{itemId}` with explicit user IDs, including local trailers and special
  features. The older `/Users/{userId}/...` aliases remain in the v12 source but
  are obsolete and hidden from its API specification. Query parameters cannot
  override the client's scoped user identity.
- Authentication, image delivery, and playback requests use the standard
  `Authorization: MediaBrowser ...` header. Duplicate legacy `X-Emby-*` headers
  were removed. Tokens returned in media URLs, including `ApiKey` and legacy
  `api_key`, continue to be stripped before browser-facing proxy URLs are built.
- Explicit catalog recursion, item types, pagination, filters, and abort signals
  are preserved. Helprr does not parse the old `10.x` version prefix, use the
  removed Quick Connect GET route, or call the removed no-op administration APIs.
- Live client checks passed for library views and virtual folders, item counts,
  latest/resume/next-up/recommendations, catalog/detail/search, seasons/episodes,
  people/genres/studios, trailers/theme media/media segments, devices/users/tasks,
  activity, and Live TV listings. Existing member-scoped catalog reads also
  passed. A favorite was toggled and restored successfully.
- Installed Playback Reporting plugin reads passed, including activity, hourly,
  movie/TV, and device breakdown reports. This is evidence for the installed
  plugin, not a promise that older plugin binaries work on v12.
- Chrome 152 on macOS exercised Watch home, catalog/search, episode details,
  artwork and HEVC/MKV HLS transcoding for Friends S1E1. The catalog check ran in
  a 150 × 863 CSS-pixel viewport, which does not qualify a normal desktop layout
  or an iPhone PWA; the playback check ran at 1728 × 997. After account connection,
  real UI clicks verified advancing unmuted video, pause/resume, seeking, English
  SUBRIP subtitles delivered as WebVTT (HTTP 200), and quality changes both paused
  and playing. Paused quality changes preserved the exact position and intent.
  Playback/session and encoding cleanup requests returned HTTP 200. Background
  preview traffic was not isolated in the final post-stop network capture, so
  this does not establish zero post-stop media requests. An isolated
  stop saved exactly `1895470570` ticks (3:09.547057) in Jellyfin's user-data and
  item responses; a fresh page offered Resume and negotiated that exact offset,
  then video advanced normally. An abandoned paused test tab had
  initially overwritten progress, so concurrent same-account players are not
  qualified by this run. Token revocation was covered by regression tests rather
  than revoking the user's live credentials.
- Artwork format, 2026-11-06, Jellyfin `12.4.0`: `/Items/{id}/Images/Backdrop`
  with `maxWidth=1280&quality=80&format=Webp` returned real `image/webp` bytes
  (16.8 KB, against 100 KB JPEG at Helprr's former quality 90). Helprr's image
  proxy now always asks for WebP; Jellyfin `10.11` was not re-checked for this.
- No Live TV tuner was available, so empty channel/program/recording responses
  only qualify listing contracts. Physical iPhone/PWA playback, alternate episode
  versions, book reading, server restart/shutdown, task execution and device
  deletion were not exercised. New Jellyfin features are not automatically new
  Helprr features.

### Jellyfin in-app playback

Helprr's Watch section plays a Jellyfin library in-app, so it depends on more than
`/System/Info`. Verified against Jellyfin `10.11.11` from the isolated development
stack on **2026-08-28**:

- **Catalog and proxy flows, re-verified 2026-08-28.** Library views, home rails,
  next-up, search, filtered item queries, and Live TV channel listings returned live
  data. The image and media proxies served real bytes, resolved each
  item-specific request to an item (Jellyfin's `/FallbackFont/Fonts` is the one
  allowlisted path with none), and refused non-allowlisted upstream paths, path
  traversal, and items the requesting user cannot see. The image proxy is the
  exception to the last: it serves server-wide artwork to admins and to
  `jellyfin.view` users who also hold `jellyfin.sessions` or `jellyfin.stats`.
- **Playback flows, from the development-stack testing recorded during this work.**
  Direct play, remux, and server-side HLS transcode selected from a browser
  capability profile; audio and subtitle track switching; ASS/SSA rendering through
  libass; burned-in PGS; and trickplay thumbnails against a library with generated
  tiles.
- **Per-member session attribution, verified 2026-08-28.** Playback is signed
  with the member's own access token rather than the admin API key. Measured
  side by side on the same item and device id: under the API key
  `/Sessions/Playing` was accepted but the session carried no user and
  `/Sessions/Playing/Progress` returned `400`; under a member token the session
  reported that member and progress returned `204` with the position advancing
  across successive reads. `/Users/AuthenticateByName` issued the token and
  `POST /UserItems/{id}/UserData?userId=` persisted resume position. On
  2026-10-18, on `12.2.0`, a probe with a member token and no user-data write
  found the position saved from a playing progress report, a paused one, and the
  stop report; Helprr now leaves resume to those reports.
- **Token/DeviceId independence, verified 2026-08-28.** A member access token is
  accepted, and attributes correctly, when presented with a `DeviceId` other
  than the one it was minted against. Helprr's design depends on this: it stores
  one token per member and presents it with each browser's own device id.
  **Re-test this specifically after a Jellyfin upgrade** — if a future release
  binds a token to its minting device, one stored token per member stops being
  sufficient and playback breaks for every member on a second browser.
  Re-tested on `12.2.0` on 2026-10-07 and still holds; see
  [2026-10-07 re-verification](#2026-10-07-re-verification).
- **Revocation behaviour, verified 2026-08-28.** Revoking a member's token
  mid-playback causes the next media request to fail with an upstream
  `401`/`403`, which Helprr treats as the only available revocation signal. This
  was exercised during an active HLS transcode: the segment after the last
  successful one was refused and the player surfaced the connect gate.
- **Deliberate divergence: native cue placement, 2026-09-04.** jellyfin-web
  places WebVTT/SRT cues by counting text rows from the bottom of the video box
  (`htmlVideoPlayer/plugin.js` `renderTracksEvents`), and Helprr followed it.
  Rows are text-sized and the player chrome is pixel-sized, so on a phone they
  disagree: at 426x876 the seek bar was drawn through the last line of a cue,
  and in landscape through the middle of a two-line one. Helprr now keeps the
  row placement only while the chrome is hidden, and pins the cue box's bottom
  to the top of the chrome (`snapToLines: false`, `lineAlign: 'end'`, a
  percentage `line`) while it is up. Verified rendering on Safari 26.4. Do not
  "restore parity" here without re-measuring on a phone.
  **Corrected 2026-10-08.** The original entry also named Chrome for Android.
  Blink has no `VTTCue.lineAlign`, so through Helprr 1.6.0 Chrome anchored the
  percentage line at the cue's top edge and drew the cue through the seek bar.
  From 1.6.1 Chrome keeps the cue on the bottom row and raises the browser's cue
  container by the height of the chrome. Rendering was checked with the chrome up
  and hidden in desktop Chrome 154 at four viewport sizes, in Chrome 149 on the
  Android emulator in portrait and landscape, and in Safari on the iOS Simulator
  (iOS 27), where placement was already correct and has not changed. Firefox was
  not checked.
  **Corrected 2026-10-17.** Firefox 150 has `VTTCue.lineAlign` but swaps
  `'end'` and `'center'` for a percentage line: `'end'` centres the box on the
  line, so the second line of a two-line cue sat on the seek bar. Measured on a
  plain page with one to three lines. From 1.6.3 Firefox anchors with
  `'center'` (`cueBottomLineAlign`), which it draws as a bottom anchor; Chrome
  and Safari are unchanged. Checked live with the chrome up in Firefox 150 and
  Chromium at 1280x800: one-, two- and three-line cues all end above the
  chrome (before, in Firefox, they ended 9 to 35 px into it).
- **Web Push on Android, verified 2026-09-04.** Exercised for the first time
  against the installed WebAPK over an HTTPS origin: `pushManager.subscribe`
  returned an FCM endpoint, the subscription persisted, and
  `POST /api/notifications/test` reported `{"sent":1}` with the notification
  posted by the WebAPK's own package (title, body, icon and origin subtext
  correct). Push cannot be exercised over a plain-HTTP origin at all — there is
  no secure context, so the service worker API is absent.
- **Not qualified at the time.** Live TV *playback* had not been exercised — no
  tuner was configured on the reference server, so only channel listing was
  covered. Chapter markers were likewise unexercised because no item reached
  during testing carried chapters. Both were first exercised on `12.2.0` on
  2026-10-08; see [2026-10-07 re-verification](#2026-10-07-re-verification).

Jellyfin exposes these routes without an API version, so a future release can
change them without a contract change. Re-run the flows above after upgrading rather
than treating a successful connection test as proof that playback still works.

### Wanted list order (source contract)

Activity → Missing and Cutoff Unmet ask each app for newest first
(`sortDirection=descending`), except Radarr's Missing, which asks for oldest first
(`ascending`). Sonarr and Radarr accept only the sort keys on their
wanted controllers' allow-lists and silently use their default key for any other,
keeping the requested direction. Helprr sends the exact keys:

- Sonarr `episodes.airDateUtc`, which is also its default, so the earlier
  `airDateUtc` already gave this order.
- Radarr `movieMetadata.inCinemas`. Its default is `movieMetadata.sortTitle`, so the
  earlier `date` came back in reverse title order. Radarr's missing list includes
  films not out yet; read oldest first, the overdue films lead and those come last
  (films with no cinema date come first on a SQLite-backed Radarr and last on a
  PostgreSQL-backed one). Activity folds them under **Not released yet**. A row shows
  its home-release date when it has one, so rows can look slightly out of order.
  Library Gaps reads one page of 50, so it keeps `movieMetadata.sortTitle` to stop
  upcoming films crowding out overdue ones.
- Lidarr `releaseDate`. Lidarr passes the key through without an allow-list, and
  this is the key its own Wanted pages use.

Read from the Sonarr `v4.0.20.3014`, Radarr `v6.4.4.10685` and Lidarr
`v3.1.2.4902` sources (Lidarr has no tag for `3.1.2.4913`) on 2026-11-07.

### Sonarr and Radarr manual releases

Manual downloads hand a magnet or .torrent to Sonarr or Radarr as a release, so
Arr picks the client, downloads, imports and renames. Probed live on **2026-10-19**
against Sonarr `4.0.20.3014` and Radarr `6.4.4.10685` (qBittorrent `5.1.4`), on
test instances, with locally generated torrents of random bytes:

- **Ingestion.** `POST /api/v3/release/push` with `title`, `protocol: "torrent"`,
  `publishDate` and `magnetUrl` (or `downloadUrl`) on both. There is no upload
  endpoint: a .torrent must be at a URL Arr can reach, which Arr fetches once,
  during the push, without credentials, and passes to the client as bytes.
  `downloadClientId` picks the client; without it Arr takes the lowest priority
  number and rotates between equals.
- **Success.** `approved: true` does not mean the release was grabbed: a failed
  .torrent fetch, an unknown client id or a hash the client already holds all
  return it with nothing grabbed. The proof is a history `grabbed` record whose
  `downloadId` is the uppercase v1 info hash (written before the push returns;
  the lookup is case-sensitive). The queue item follows about 5 s later.
- **Mapping.** Arr maps a pushed release by parsing `title`; `movieId`,
  `seriesId` and `episodeIds` are ignored. Radarr's `tmdbId` matches only when
  the parsed year equals the movie's (or its secondary year), or when the name
  has no year (Radarr reads it below 1800; per its `ParsingService` source, not
  probed live). Sonarr's `tvdbId` is used only when the
  title parses to no library series, so a title naming another library series is
  grabbed for that series. An unparseable title is refused (400) and an
  `Unknown` quality is rejected by profiles. `GET /api/v3/parse?title=` shows the
  mapping without side effects, for titles already in the library.
- **Monitoring.** The movie, or the series and every episode the release covers,
  must be monitored. Adding a series with `addOptions.monitor: "none"` leaves the
  series unmonitored.
- **Recent grabs.** Arr's history specification looks at the newest history
  event of the movie (Sonarr: of each episode): while that is a grab under 12
  hours old, Arr refuses any release that is not an upgrade of it, whichever
  release was grabbed; an older grab is ignored only with Completed Download
  Handling on. Helprr's preflight checks only for a recent grab of the same
  hash (an older one is a warning); the other cases surface as Arr's push
  rejection.
- **Removal.** Removing the queue item with `removeFromClient=true` and no
  blocklist writes no history event, so pushes for that title are refused as a
  recent grab for 12 hours.
- **Imports.** Each file Arr imports from a download writes a
  `downloadFolderImported` history record with the release's `downloadId`
  (Sonarr: one per episode, with its `episodeId`) and `data.fileId`, the id of
  the file the import created.

### Interactive-search grabs (2026-11-23)

`POST /api/v3/release` grabs a release from the *arr's search cache, found by
`indexerId` + `guid` (source: `ReleaseController.DownloadRelease`, Sonarr
`v4.0.20.3014`, Radarr `v7.0.3.10918`). Live on Sonarr `4.0.20.3014` and Radarr
`7.0.3.10918` (the dummy instances, qBittorrent `5.1.4`), through a local build:

- **Unmatched releases.** A search returns releases the *arr couldn't match with
  `downloadAllowed: false`, no `mappedSeriesId` / `mappedMovieId`, and the rejection
  "Unknown Series" / "Unknown Movie. Unable to match to correct movie using release
  title." (7 of 9 for *Love in Disguise* S01E03; 40 of 76 for *Us*). A plain grab of
  one is refused with 404 `{ message: "Unable to find matching series and episodes,
  will need to be manually provided" }` (Radarr: "…matching movie…"). The body's
  `description` is the server's stack trace.
- **Searched item.** The same release with `episodeId` (Sonarr) or `movieId`
  (Radarr) added was grabbed: history `grabbed` for S01E03, and for *Us*. Sonarr also
  takes `seriesId` + `seasonNumber` and then reads the episodes from the title,
  refusing with 404 "Unable to parse episodes in the release…" when it finds none.
- **Manual grab.** `shouldOverride: true` with `seriesId`, `episodeIds`, `quality`
  (with its full `revision`) and `languages` (Radarr: `movieId`) was grabbed as sent:
  Sonarr's history shows two `grabbed` records, S01E03 and S01E04, quality
  `WEBDL-720p` revision 2 and languages Unknown, English; Radarr's shows revision 2
  and Unknown, English. The queue afterwards shows the *arr's own reading of the
  torrent's name, not the override.
- **Errors.** An unknown guid is 404 "Couldn't find requested release in cache, try
  searching again" on both; an empty guid or `indexerId: 0` is a 400 validation list.
  Release guids may be whole magnet links (up to about 1.5 KB seen).

### Sonarr and Radarr manual import (advanced fallback)

Live-probed on 2026-10-19 against the same versions. The fallback downloads in
Helprr's qBittorrent, outside any Arr category, and imports through Arr's manual
import.

- **Scan a path, not a title.** `GET /api/v3/manualimport?folder=<path>` lists the
  video files under that folder, or just that file when the path is a file. Each
  candidate carries Arr's mapping (movie, or series and episodes, including anime
  absolute numbering), quality, languages, release group and rejections such as
  `Sample`, `Unknown Series` or `Not an upgrade for existing episode file(s)`.
  Non-video files are not listed.
- **No title id with a folder.** Adding `movieId` or `seriesId` makes Arr scan the
  title's own library folder instead of the given one; Radarr answers 500 when that
  folder does not exist yet.
- **Visibility.** `GET /api/v3/filesystem?path=<folder>/&includeFiles=true` lists
  names and sizes. A missing folder lists as empty rather than failing, and
  `filesystem/type` reports `folder` for a missing path, so Helprr checks a path by
  listing its parent and matching the name (and size for files). qBittorrent's
  paths are translated through Arr's remote path mappings (see Remote path
  mappings), longest remote path first, then the path unchanged, and only a
  translation Arr can list is used.
- **Import.** `POST /api/v3/command` with `name: ManualImport`,
  `importMode: copy` and the candidate's `path`, `movieId` or
  `seriesId`/`episodeIds`, `quality`, `languages` and `releaseGroup` hardlinks the
  file into the library (the source stays, so the torrent keeps seeding). History
  records `downloadFolderImported` without a download id, with `data.droppedPath`
  (the file imported from) and `data.fileId` (the library file it created). That
  pair, for a file id the title did not have before, in the title's own history
  (see History filters; Sonarr's records carry the `episodeId`), is the proof. An
  upgrade replaces (deletes or recycles) the file already there.
- **Commands.** `GET /api/v3/command` lists recent commands, a `ManualImport` with
  its `queued` time and `body.files[].path`, so an import whose answer was lost can
  be found; Arr forgets its commands when it restarts.
- **Remote path mappings** (`GET /api/v3/remotepathmapping`) carry the download
  client's `host` as Arr knows it; only the mappings for the host Arr uses for
  Helprr's qBittorrent apply.
- **Extras.** With **Import Extra Files** on (`config/mediamanagement`
  `importExtraFiles`, `extraFileExtensions` such as `srt, .sub`), each import also
  takes files with those extensions from the video's folder. Without a
  `folderName` in the command, only that folder's top level is searched
  (`ExtraService` in Sonarr `4.0.20.3014`; Helprr applies the same check to
  Radarr).
- **History filters.** Sonarr's paged `/api/v3/history` ignores `seriesId` (it
  takes `seriesIds`); `GET /api/v3/history/series?seriesId=&eventType=3` and
  Radarr's `/api/v3/history/movie?movieId=&eventType=3` return one title's imports.

### Wanted searches (source contract, not yet live-qualified)

Activity → Missing and Cutoff Unmet search a selection with each app's item
command (`EpisodeSearch` `episodeIds`, `MoviesSearch` `movieIds`, Lidarr
`AlbumSearch` `albumIds`), one command per instance. **Search all** sends the
whole-list command with no other fields, one per instance the filters cover:
Sonarr `MissingEpisodeSearch` / `CutoffUnmetEpisodeSearch` (their `Monitored`
defaults to true), Radarr `CutoffUnmetMoviesSearch` (monitored movies only,
skipping those already queued) and Lidarr `MissingAlbumSearch` /
`CutoffUnmetAlbumSearch`. Radarr's wanted records carry `isAvailable` (its
minimum-availability check), `inCinemas`, `digitalRelease` and `physicalRelease`;
Missing groups films none of whose dates has passed under **Not released yet**.
A command sent through the API runs as a manual search, which skips Radarr's
availability check, so Radarr's own `MissingMoviesSearch` would search those
films too. Helprr's `/api/radarr/command` therefore answers `MissingMoviesSearch`
by reading `/api/v3/wanted/missing` (monitored films, 500 a page), keeping the
films that are out, leaving out those in the queue, and sending `MoviesSearch`
with at most 100 `movieIds` per command; the confirm says so. A batch Radarr refuses
does not undo the others: the answer gives how many films were queued and how many
could not be (the request fails only when none were), and one `radarr` log entry
names the user, the queued and not-queued film ids and the command ids. With no
released film missing, no command is sent and the answer says so. Read from the
Sonarr v5-develop, Radarr and Lidarr develop sources on 2026-11-06; the oldest-first
order was checked read-only against the Radarr on the test host on 2026-11-07.

**Unmonitored items.** Sonarr, Radarr and Lidarr `GET wanted/missing` and
`wanted/cutoff` take `monitored` (default `true`: monitored items of monitored
series, films or artists); `monitored=false` lists only the others, never both. With
Activity's **Show → Unmonitored** on, `/api/activity/wanted?unmonitored=1` reads
each instance a second time with `monitored=false` and lists those rows after every
monitored one, marked `unmonitored` and counted in `unmonitoredTotal`. Search all
still searches monitored items only: Sonarr's `MissingEpisodeSearch` /
`CutoffUnmetEpisodeSearch` take a `Monitored` flag (default `true`, `false` searches
the unmonitored episodes), so Helprr sends `monitored: true` explicitly; Lidarr's
whole-list commands have no such flag and search monitored albums only. Checked live
on Sonarr `4.0.20.3014` and Radarr `7.0.3.10918` (the test dummies) on 2026-11-25:
no parameter and `monitored=true` gave the same monitored count, `monitored=false`
the unmonitored one. Lidarr is from its `develop` source.

### Music alerts (source contract)

A scheduled alert for one album reads Lidarr `GET /api/v1/album/{id}`; an alert for an
artist's next album reads `GET /api/v1/album?artistId=&includeAllArtistAlbums=true`
on each refresh. Lidarr's album resource has no "added" time, so Helprr keeps the
albums ahead it has already seen in the alert's metadata (`knownAlbumKeys`) and
pushes once for each new one; the first resolve only records them. Lidarr's
`releaseDate` is a calendar day at midnight UTC (checked read-only on the test host's
Lidarr on 2026-11-07), so the release reminder is set from that day in the alert's
time zone. A 404 for the album means Lidarr no longer has it and gives no reminder.
Lidarr ids repeat across instances, so an alert made on the default instance is tied
to it.

### Calls added in 1.15.0

Each line says how it was checked: "source" means read from the upstream source only,
"live" means checked read-only against the test host's instance.

- **Prowlarr history filter** (live, Prowlarr `2.7.0.5723`): `GET /api/v1/history`
  filters only on `indexerIds`; `indexerId` is ignored (`?indexerId=1` returned all
  127,724 rows, `?indexerIds=1` returned 41,005, all from indexer 1).
- **Lidarr queue, unmatched items** (source, `QueueController`): `GET /api/v1/queue` lists
  downloads Lidarr could not match only with `includeUnknownArtistItems=true`.
- **Lidarr manual import** (source, Lidarr `develop`; not live-probed):
  `GET`/`POST /api/v1/manualimport`, the `ManualImport` command and
  `GET /api/v1/track?albumReleaseId=`. Lidarr trusts the ids it is sent, so Helprr checks
  album, release and track ownership itself.
- **Blocklist** (source): `GET /blocklist`, `DELETE /blocklist/{id}` and
  `DELETE /blocklist/bulk` (Sonarr and Radarr `/api/v3`, Lidarr `/api/v1`).
- **History and queue actions** (source): `POST history/failed/{id}`,
  `POST queue/grab/{id}` and `DELETE queue/bulk`, with every option explicit in the
  query, since upstream removes from the download client unless told not to.
  `POST queue/grab/bulk {ids}` grabs in order and answers 404 at the first id that is
  not a pending release, keeping the grabs before it; a pending season pack lists one
  id per episode, and grabbing one sends the pack and drops the others. Helprr's bulk
  grab therefore sends only ids its own read of the queue marks pending, and after a
  stop reads again and resends what is still pending.
- **Bulk editor and rename** (source): the `PUT …/editor` fields Helprr sends per app,
  and Sonarr `RenameSeries` binding `seriesIds` (the singular `seriesId` is ignored).
- **Sonarr `monitorNewItems`** (source, Sonarr v4): `all`/`none` on add and edit.
- **qBittorrent 5.1.4** (source and live): tracker status codes 0–4 and `-1` counts;
  `setLocation`; `addTags` (creates unknown tags); `removeTags` (an empty list removes
  every tag, so Helprr refuses it); `topPrio`/`increasePrio`/`decreasePrio`/`bottomPrio`
  (409 while queueing is off); `app/preferences` for queueing.
- **Seerr server defaults** (live): `GET /api/v1/settings/sonarr` and `/radarr`,
  matched by API key or address, including `activeAnimeProfileId` and
  `activeAnimeDirectory`.
- **Jellyfin tag lookup** (live, Jellyfin `12.4.0`):
  `/Items?ParentId=&Tags=a|b|c&Fields=Tags,Path` returns items carrying any of the tags.
- **Jellyfin per-user play history** (live): `/Items` sorted by `DatePlayed`, paged, with
  the series provider ids (Tvdb, Tmdb); library cleanup and the "New episode"
  notification both use it.

### Calls added in 1.16.0

- **Jellyfin remote bitrate limits** (live, Jellyfin `12.4.0`, #727): Helprr reads
  `RemoteClientBitrateLimit` from `GET /System/Configuration`, `LocalNetworkSubnets`
  from `GET /System/Configuration/network` (both admin key, read only) and the user's
  `Policy.RemoteClientBitrateLimit` from `GET /Users/{id}`. A user limit above 0 wins
  over the server's, as in `MediaInfoHelper.GetMaxBitrate`. Live check: with the test
  user's limit at 3 Mbps, Jellyfin still granted a 120 Mbps transcode through Helprr,
  because it saw Helprr's LAN address. So Helprr applies the limit itself. The test
  user's policy was restored afterwards; the server settings were only read.
- **Jellyfin bitrate test** (source, jellyfin-web `utils/bitrateTest.ts`): Helprr serves
  its own random-byte test at `/api/jellyfin/stream/bitrate-test` instead of proxying
  `/Playback/BitrateTest`. The sizes and the 70% rule follow jellyfin-web.
- **Jellyfin sign-in DeviceId** (live, Jellyfin `12.4.0`, #710): signing the same user in
  again with the same `DeviceId` revokes the token issued before, so each install now
  keys its DeviceId with its own secret.

### qBittorrent speed limits (2026-11-24)

Live on a disposable qBittorrent `5.1.4`. `transfer/downloadLimit`, `uploadLimit`,
`setDownloadLimit` and `setUploadLimit` follow the active mode: with alternative speed
mode on they read and write `alt_dl_limit` / `alt_up_limit`. `app/setPreferences` with
`dl_limit`, `up_limit`, `alt_dl_limit` or `alt_up_limit` writes exactly that key in
either mode, and `app/preferences` returns all four. Every one of them is bytes per
second; `0` is unlimited, and `-1` is stored as `0`. So the bandwidth schedule and the
Torrents settings page read and write the four keys as preferences, through an
allow-list, since `setPreferences` also takes the Web UI password and the program run
on completion.

### qBittorrent torrent export (2026-11-25)

Live on a disposable qBittorrent `5.1.4`. `GET torrents/export?hash=` answers `200`
with `application/x-bittorrent` and an `attachment` named after the hash; the file is
the torrent as qBittorrent keeps it (the announce URL with its passkey included, not
byte for byte the file that was added). A magnet still without metadata answers `409`
"Unable to export torrent file. Error: Missing metadata", and an unknown hash `404`.

### qBittorrent queueing, seeding limits and log (2026-11-25)

Live on a disposable qBittorrent `5.1.4`. `app/preferences` has `queueing_enabled`,
`max_active_downloads`, `max_active_uploads`, `max_active_torrents` (`-1` no limit),
`dont_count_slow_torrents`, `max_ratio_enabled` / `max_ratio`,
`max_seeding_time_enabled` / `max_seeding_time`, `max_inactive_seeding_time_enabled` /
`max_inactive_seeding_time` (minutes; a limit that is off reads `-1`) and `max_ratio_act`
(0 stop, 1 remove, 2 super seeding, 3 remove with files). `app/setPreferences` reads a
limit's value only under its switch: `{"max_seeding_time_enabled":true}` alone set the
time to `0`, and `{"max_ratio":3}` alone changed nothing. `log/main?normal=&info=&
warning=&critical=&last_known_id=` returns `{id, message, timestamp, type}` oldest
first, ids counting up across every type, `timestamp` in seconds and `type` 1 normal,
2 info, 4 warning, 8 critical. Its messages name the host's external IP ("Detected
external IP"), the addresses it listens on and the IP of each Web UI login. A complete
torrent whose file is moved away keeps seeding (`stalledUP`) until qBittorrent restarts
and rejects its resume data, then shows `missingFiles` (a recheck instead starts it
downloading again); a magnet nobody seeds stays in `metaDL`, not `stalledDL`.

### System version, tasks and logs (2026-11-24)

Live, read only, on the dummy Sonarr `4.0.20.3014` and Radarr `7.0.3.10918` (Docker)
and Prowlarr `3.0.2.5780`; Lidarr from the shared `/api/v1` contract. `GET
/api/{v3,v1}/system/status` gives `version` and `branch`. `GET /update` lists releases
newest first with `latest`, `installed` and `installable` (`installable` is false under
Docker, which still lists newer releases), so an update is the `latest` entry when it is
not `installed`. `GET /system/task` gives `taskName`, `name`, `interval` (minutes),
`lastExecution`, `nextExecution` and `lastDuration` (`d.hh:mm:ss.fffffff`). Radarr
calls its update check `ApplicationCheckUpdate`; Sonarr, Lidarr and Prowlarr
`ApplicationUpdateCheck`. `GET /log?page&pageSize&sortKey=time&sortDirection=descending
&level=warn` returns warnings and worse (`level=error` errors only), with `id`, `time`,
`level`, `logger`, `message`, and in Prowlarr also `exception` and `exceptionType`;
messages and exceptions reach 28 KB. `POST /command {name}` with `CheckHealth` was run
once on the dummy Sonarr and completed.

### Restart, shut down and backups (2026-11-25)

Live on disposable `lscr.io/linuxserver` containers only: Sonarr `4.0.20.3014`, Radarr
`7.0.3.10918`, Lidarr `3.1.6.5079` and Prowlarr `3.1.0.5799`; the backup list alone was
also read on the dummy Sonarr and Radarr. `POST /api/{v3,v1}/system/restart` and
`/system/shutdown` answer before the app stops. In the linuxserver images s6 starts
the app again after a shutdown, so there it acts as a restart. `GET /system/backup`
lists `id` (a positive 31-bit hash of type and name), `name`, `path`
(`/backup/<type>/<name>`, without the URL base), `type` (`scheduled`, `manual`,
`update`), `size` and `time`. The file is served at that path under the URL base and
takes the `X-Api-Key` header; it is a zip of `config.xml`, `<app>.db` and `INFO`.
`POST /command {name: Backup}` makes a `manual` backup. `DELETE /system/backup/{id}`
deletes one. `POST /system/backup/restore/{id}` and multipart `POST
/system/backup/restore/upload` (any field name; the app checks only the extension:
`.zip`, `.db` or `.xml`) answer `{restartRequired: true}`: `config.xml` is moved into
place at once and the database on the next start. A zip with neither file fails, but
one with only `config.xml` (another app's backup) is still taken: a Radarr backup sent
to the disposable Sonarr put Radarr's port in its `config.xml`. That is why Helprr
checks for the app's own database first. Restores of a listed backup and of an
uploaded one were checked by a tag added after the backup being gone after the restart.

### qBittorrent folders and file renames (2026-11-25)

Live on a disposable qBittorrent `5.1.4` (Web API `2.11.4`).
`GET app/getDirectoryContent?dirPath=&mode=dirs` answers each folder's full path
(`<dirPath>/<name>`, unsorted), leaves out hidden ones (a name starting with a dot,
`...` too), follows symbolic links (a link to `/` inside the download folder listed
`/`), lists `/downloads/../etc` as `/etc`, answers 400 for a relative path and 404
"Directory does not exist" for a missing one; an unknown endpoint is a bare 404
"Not Found". `POST torrents/renameFile` and `renameFolder` (`hash`, `oldPath`,
`newPath`, paths as `torrents/files` names them) rename on disk at once, answer 409
for a taken name or an unknown old path, and answer 200 while doing nothing for a
`newPath` of `../x`. Helprr sends only a checked folder and a new path it builds
from the old one's folder and a checked name.

### qBittorrent incremental sync (2026-11-25)

Live on a disposable qBittorrent `5.1.4`. `GET sync/maindata?rid=0` answers
`full_update: true`, every torrent keyed by hash (no `hash` field of its own; the
same fields as `torrents/info`, `magnet_uri` and `tracker` included), a `trackers`
map of announce URL to hashes, and `server_state` with transfer/info's eight figures,
`last_external_address_v4`/`_v6`, `use_alt_speed_limits`, `free_space_on_disk`,
`alltime_dl`/`_ul` and `global_ratio` (text). `rid=<last>` answers only changed
fields, `torrents_removed` and changed `server_state` keys. The rid is per Web UI
session: a `rid=0` from the same session, a future rid or a new session's first read
answers in full, but a repeated older rid is answered with the changes since the
session's last answer, not in full, so reads must not overlap. `sync/torrentPeers`
on the same session does not reset it. A restart forgets sessions: with sign-in
required a stale cookie gets 403, and with "bypass authentication" for the client's
subnet it gets a new session and `Set-Cookie: SID=…` with 200, so the client keeps
any `SID` it is sent (`src/lib/qbittorrent-client.ts`, `src/lib/qbittorrent-sync.ts`).

### qBittorrent 5.2 and 5.3 (2026-12-31)

Live on a disposable qBittorrent `5.3.1` (Web API `2.16.2`) beside a `5.1.4`, by driving
`src/lib/qbittorrent-client.ts` through sign-in, adds, organizing, limits, trackers,
files, export and deletion on both; the versions below are from qBittorrent's
`WebAPI_Changelog.md` and source.

- Sign-in (5.2): a right password answers an empty `204` with `Set-Cookie:
  QBT_SID_<port>=…` and a wrong one `401` "Unauthorized" (`200` "Ok."/"Fails." and `SID`
  before). Only that cookie name is accepted; `SID` gets 403, as no session does.
- `torrents/setShareLimits` requires `shareLimitAction` (5.2) and `shareLimitsMode`
  (5.3), 400 without them. Helprr reads each torrent's own from `torrents/info` and
  sends them back, so an action set in qBittorrent survives.
- `torrents/editTracker` takes `url` instead of `origUrl` (5.2), and `torrents/add`
  `seedMode` instead of `skip_checking` (5.3). Helprr sends both names.
- `torrents/add` answers JSON counts, and 409 when every torrent fails (5.2).
- `app/preferences` has no `use_subcategories` (5.2): subcategories are always on.
- `torrents/trackers` adds status `5` (tracker error) and `6` (unreachable) (5.2).

Not checked on `5.3.1`: cleanup runs, polling over a long session, and Helprr's screens.

### Library filters (2026-11-24)

Live on the dummy Sonarr `4.0.20.3014` and Radarr `7.0.3.10918`. `GET /api/v3/series`
and `GET /api/v3/movie` give every item its `rootFolderPath`, which the Root folder
filter uses; Radarr's list also embeds each film's `movieFile` with
`qualityCutoffNotMet`, which the Movies Cutoff Unmet filter reads (a film without its
file is never below the cutoff). A series has no cutoff state, so the Series filter
reads `GET /api/v3/wanted/cutoff` with `monitored=true`, `includeSeries=false`,
`includeEpisodeFile=false` and `includeImages=false` in one page of up to 20 000: Sonarr
ignores an unknown `sortKey` and always orders that list by air date, which can skip
or repeat rows across page edges. Lidarr's artist list (not qualified here) falls back
to the folder above the artist's own when it has no `rootFolderPath`.

### Prowlarr indexer tools (2026-11-25)

Checked against the test host's Prowlarr `3.0.2.5780`:

- **Indexer proxies** (live, read and test only): `GET /api/v1/indexerproxy` returns
  each proxy with `name`, `implementation`, `implementationName`, `tags` and
  `fields` (the host and login). A proxy serves the indexers that share one of its
  tags; one without tags serves none. `POST /api/v1/indexerproxy/test` takes the whole
  proxy as read, and `POST /api/v1/indexerproxy/testall` answers like the indexer
  test-all.
- **CheckHealth** (live): `POST /api/v1/command` with `CheckHealth` reruns the health
  checks; `GET /api/v1/command/{id}` follows it to `completed`.
- **Indexer `added`** (live): `GET /api/v1/indexer` carries each indexer's `added`
  date, which the Added sort reads.
- **Bulk delete** (source, not called on a real Prowlarr): `DELETE /api/v1/indexer/bulk`
  with `{ ids }` deletes the ids it has, skips unknown ones without an error (unlike
  the bulk editor, which refuses a batch with a gone id), and answers `{}`, so Helprr
  checks the ids first and reads the list again afterwards.

## Before reporting an upstream compatibility problem

1. In **Settings → Instances**, re-test the affected connection and record the exact
   upstream version.
2. Reproduce the smallest affected Helprr flow. A successful connection test proves
   authentication and that service's own probe endpoint only (for Jellyfin, also
   that the key is an administrator's and resolves to a user); it does not prove
   every feature.
3. Download the admin support bundle from **Settings → Service status**. Review it
   before sharing because operational metadata and recent redacted logs may still be
   private.
4. Include the Helprr version/commit, upstream product version, failing action, HTTP
   status, and whether the same action still works in the upstream application's UI.

## Maintaining this matrix

Update a row only after observing the version from the isolated development stack and
testing the affected integration. Record a new verification date and state whether the
evidence was only a connection probe or included real feature flows. Do not turn two
successful point versions into an inclusive range: a minimum/maximum claim requires
explicit boundary testing and remains outside Helprr's current compatibility policy.
