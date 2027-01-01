# Changelog

All notable changes to Helprr are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Many videos at once in the Twitch and YouTube Library, new-video counts that go down
again, warnings before a delete takes files another torrent uses, tighter limits on what
members can see and do, better use with a screen reader or a keyboard, and fixes from
testing the whole app on phones and desktop. Three
small database migrations (52–54) run on start; back up first, as for any upgrade, and
take this release's scripts before you update (see **For admins**).

### Added

**Twitch and YouTube**

- **Select many videos in the Library**, or a whole channel, and delete them or mark them
  watched together. Deleting asks first, with the total size and how many are set to Keep
  forever, and leaves out any video a job is working on. A video whose re-encode has not
  started yet can now be deleted.
- **Mark as watched and Mark as unwatched** in the menu of every video that is in your
  Jellyfin; they change it there too. Other videos have Mark seen and Mark unseen. If a
  cleanup rule can then delete any of several videos you mark, Helprr says so first.
- **Mark all as seen** is always in the feed's toolbar, and in a channel's menu for that
  channel alone.
- **Settings → Appearance → New videos** hides the numbers, or keeps downloaded videos new
  until you see them.
- **Pin YouTube's yt-dlp** to a version (Settings → YouTube → Tool version), to go back
  after a bad update. The Queue pages say which version of a tool could not be installed.

**Torrents and cleanup**

- **Queue Cleaner → Also remove when it may be private** (off by default) lets the "Stuck
  on metadata" rule remove a magnet although qBittorrent can't tell yet whether it is
  private. With auto-run on, magnets that already have enough strikes go on the next run.
- The Torrents page says when its list couldn't be refreshed, with Retry.

**First install**

- **The sign-in page of a new install says why no admin was made** when Helprr refuses
  `APP_PASSWORD`, for example because it is too short, and what to do.
- The installer stops at a mistyped timezone and says so. It also stops when Docker still
  has the data of an earlier Helprr, and says how to keep or delete it. Before, installing
  again after removing only the folder left Helprr restarting for ever.

### Changed

- **New Twitch and YouTube videos** no longer count in the badge on More; each keeps its
  own number. A video counts for 90 days at most, and only through a channel, streamer or
  playlist whose bell is on. It also counts as seen once you scroll past it, watch it in
  Jellyfin with your linked account, download it, or its file is deleted.
- **"Playback Started" goes to admins only.** Members no longer get it, or see it in their
  notification settings, list or activity digest. App updates and security alerts are no
  longer counted in members' digests either.
- **Notifications and digests about series and movies**, health warnings included, go only
  to people who may view that library, as already for music. Reminders for a Sonarr or
  Radarr title stop while their owner may not view it.
- **Notification settings offer only what can reach you**, and the Watchlist Reminder
  switch, which nothing used any more, is gone.
- **Before a delete takes files that other torrents use** (a cross-seed), Helprr names
  those torrents: when you delete torrents, cancel a linked download or remove a download
  from Activity → Queue. Deleting stays your choice.
- **Blocklisting a download but keeping its data** warns when Sonarr, Radarr or Lidarr may
  delete the data by itself, in Activity → Queue and when you cancel a linked download.
- **Delete dialogs** in Torrents, Movies, Series and Music say when the selection includes
  items hidden by a search or filter, and Select all in Torrents picks only the listed ones.
- **The Queue Cleaner gives no strikes and removes nothing while qBittorrent says it has no
  network connection**, for example when its VPN is down. When only the internet behind your
  router is down, qBittorrent doesn't say so, and strikes go on.
- **Requests waiting for approval:** asking for the same thing twice no longer makes a
  second request or push, and a member can have at most 50 waiting. A member can only
  choose a server, quality profile, folder and tags that Seerr offers. When you approve, the
  sheet marks a choice that is gone, to replace or remove first; a request for a server that
  is gone goes to the default one.
- **YouTube no longer offers "Keep the latest" and "Delete after"**, which its cleanup never
  ran, or shows files as due because of them. Twitch keeps both.
- **yt-dlp 2026.12.12** for Twitch and YouTube, which solves YouTube's current challenge. A
  newer version you installed, or Helprr did to repair downloads, now stays when the worker
  restarts.
- **The dashboard and Discover open faster**, and pictures out of view no longer keep the
  phone busy while they wait to load. Other pages open with less work for the phone too,
  most of all the Jellyfin library.
- **Alerts about the Twitch token, YouTube cookies and paused YouTube cleanup** go only to
  people who can change those settings.
- Sign-in limits count checks as they start, and invite links are checked first.
- **Seen** is shown on the thumbnail in the Twitch and YouTube Library.
- Shorter, consistent error texts in cleanup history, manual downloads and notifications.
- **`backup.sh` reminds you to keep a copy of `.env`**, which holds the session secret of a
  default install and is in no backup. `update.sh` says which image runs after the update.
- The support bundle downloads like the other files, with the share sheet on an iPhone.
- **An action tapped while offline fails at once** with a message. Before, it could wait
  silently and be sent when the connection came back, even a confirmed delete. One that
  never gets an answer now fails after six minutes instead of staying busy, and asks you to
  check before you try again.
- A change to someone's permissions shows in their open app when they come back to it,
  without a reload.

### Fixed

**Twitch and YouTube**

- **A video you downloaded again could be cleared at once**, because Jellyfin still had the
  old copy's watched date. A watch from before the download no longer counts.
- Downloading over a saved video keeps Keep forever on, and deleting the video later also
  removes files the new download added beside it. A delete that was still waiting no longer
  removes a copy you downloaded since.
- **"Your spare account needs signing in"** is no longer sent when a download failed for
  another reason. The setting says "Not confirmed yet" while Helprr can't tell.
- The worker keeps running through a short database outage, and when a tool can't be
  installed, so a Twitch tool no longer stops YouTube. Downloads paused because of a broken
  tool start again once a restart or update brings a newer one, and Update is no longer
  lost during the daily tool check.
- A rule's download is no longer lost when it couldn't be queued, a download that fails
  again after Retry is announced, and one that stops the worker each time fails after six
  tries instead of going on for ever.
- Download times are right with your own PostgreSQL server that is not in UTC.
- The feed keeps its videos when loading more fails, shows none twice after a new one
  arrives, and keeps your selection after Cancel or a failed action. The Library shows no
  row twice after "Load more" either. Long links wrap.
- The YouTube file page and cleanup confirmation say what really deletes a video.

**Player and Jellyfin**

- **Live TV frees the tuner when nobody watches any more**, also after changing channels
  quickly, closing the app or changing the quality. Before, a tuner could stay busy for
  everyone until Jellyfin restarted.
- **Live TV shows what is on now and next** for every channel and keeps it current. A
  channel that stops sending says so, with Retry; one that never starts holds up the others
  for less time. Live channels no longer offer speed or skip lengths, and long channel names
  fit on a phone.
- Synced lyrics stay in view, and lyrics without times no longer mark a line as current.
- A video you minimize while it loads stays minimized, and Escape closes the music queue.
- The now-playing bar is readable in the cinematic skin with light Liquid Glass.
- **Films that Safari can play as they are** could be converted first, because Helprr sent
  the file without its length. On a very fast network, Automatic quality in Safari could
  start at 6 Mbps. Tested with Safari's engine on Linux, not on an iPhone.
- **Marking a title watched records today's date.** Before, a title you had half watched
  long ago counted as watched then, which cleanup goes by. Unmarking a series or season
  keeps your place in part-watched episodes.
- Play on a very long show goes on from your next episode instead of the first. Playlists
  of films and episodes play, and playlists and albums keep their order.
- The player keeps the speed you picked on the next title, plays the audio track picked on
  a title's page, keeps your place when you go back in the queue, starts the title you
  picked after a shuffle, and counts each repeat. Subtitle delay works, in the direction it
  says, and browser shortcuts no longer drive the player.
- You stay signed in to Jellyfin when it refuses you for a while, for example outside your
  account's allowed hours.
- The player says in plain words why a title can't play. Next is offered only when
  something follows.
- Watch asks you to connect your Jellyfin account on every tab that needs it, instead of
  looking empty. Watched and favorite buttons answer at once, go back if Jellyfin refuses,
  and show only to people who may use them.
- Jellyfin → History shows only to people who may see it, and says when Jellyfin can't be
  reached.
- The Jellyfin page says when Jellyfin is not connected, instead of unreachable.
- Watch no longer shows a film twice when its digital and disc releases are on one day.

**Notifications**

- **Downloads and torrents are no longer announced again** after Sonarr, Radarr, Lidarr or
  qBittorrent restarts and briefly reports an empty list.
- **"Download Failed" now arrives** when Sonarr, Radarr or Lidarr gives up on a download
  itself. Before, it hardly ever did. You get one for each download, and none for a release
  someone marked as failed.
- **Apps are no longer called unreachable while they run** because the internet's name
  service (DNS) doesn't answer. Pages that need Sonarr, Jellyfin or another local app could
  also take up to 30 seconds or fail then; now they stay fast.
- **An imported album is announced once**, by its name, not as one album per track. A file
  with two episodes sends one notice.
- **The Requests badge counts members' requests that wait in Helprr**, not only those in
  Seerr. Approvers no longer get "New Request" for one they just approved, and the notices
  about an approved or declined request name the member who asked.
- A health alert gives every problem some room, so a long one no longer hides the others.
- **An app that answers with a web page**, such as a proxy's error or login page, is now
  reported as unreachable instead of counting as fine.
- The digest and a notice's details name their source in words.
- **Health Restored** is sent only for a problem you were warned about.
- A deleted notification is not sent again while its event is still due.
- Pushes about two apps, instances or groups no longer replace each other on the device,
  and devices are no longer removed after about a day without internet on the server.
- The daily "Upcoming" digest goes out later the same day when Helprr or an app was down at
  its hour, and the same day when you choose it after that hour.
- Quiet hours say that nothing is muted when From and Until are the same hour.
- "Request Available" is not repeated for an older request that comes back among the newest
  50. The first request on an empty Seerr is announced. Low-disk alerts and imports are no
  longer sometimes sent twice.
- The notification list skips, repeats and brings back no rows, its date filter uses your
  device's day, and opening an unread one no longer waits for the server.
- Helprr notices when notifications were blocked in the phone's settings while it was open,
  and turning them on again on Android no longer adds the phone twice.
- Turning notifications on or off says so when the server doesn't answer within 15 seconds,
  instead of waiting on.
- A notification button that fails opens the request, download or watchlist item, not the
  dashboard. **Check push setup** says where the installed app's notifications are allowed,
  and what to do when Chrome on Android marks them as "Possible spam".

**Torrents and cleanup**

- **Clearing Max ratio or Max seed time in a seeding rule saved 0**, which means "remove at
  once". An empty field now goes back to its last number, and `-1` (off) can be typed. If
  you ever cleared one of these fields, check your rules: see **For admins**.
- **Cleanup keeps unsaved changes** when you open another of its tabs or the connection comes
  back, or you tap Retry on the saved-data notice, and Back or a reload asks first. Its
  totals include what Library cleanup deleted, a list that couldn't be loaded says so with
  Retry, and deleting filtered history says how many records go. The
  "24h" filter is now called Today, which is what it showed.
- A scheduled Queue or Download Cleaner run is no longer lost when a preview is open at that
  moment.
- The Download Cleaner's setting to remove imported downloads no longer leaves a second,
  outdated rule behind.
- **qBittorrent 5.2 and 5.3 connect again** (#827). They name the session cookie after
  the Web UI port and refuse the old name, so every sign-in looked like a different
  app. Setting share limits, editing a tracker, adding a torrent without a hash check,
  subcategories, the Active and Inactive filters and limits set by a category now follow
  the newer versions too, and a torrent keeps what it does at its limits. A wrong password
  is reported as one, and the two newer tracker states are named.
- **The Download and Queue Cleaner no longer delete files another torrent in the same
  qBittorrent still uses.** The torrent goes, its files stay, and the preview and history
  name the other torrent.
- The Queue Cleaner's preview shows what a run will really do: which torrents it would skip,
  only take out of the queue or only move to another category, and why.
- **A torrent the Queue Cleaner leaves alone on purpose**, such as a private one, no longer
  brings a "Cleanup: action failed" alert every half hour. It counts as skipped, with one
  history row a day instead of one at every run, also for torrents waiting for an app that
  doesn't answer. The first-strike alert counts torrents, not strikes.
- A bandwidth rule that ended while Helprr was down is lifted at the next start, and the
  cleaners start even when the database wasn't ready at first.
- Add Torrent starts on "Add to qBittorrent only" when neither Sonarr nor Radarr is
  connected. Sending a release to Radarr warns when the movie already has a file, and when
  an app didn't grab a torrent Helprr lists the possible causes.
- Messages after acting on several torrents say how many.

**Library, Activity and Discover**

- **A page opened from an old link stays on its instance.** With more than one Sonarr,
  Radarr or Lidarr, such a page named none, so after the default changed, a save or delete
  could reach another title. Interactive search stays on the one it searched, too.
- **Edit forms keep what you changed** when a movie or artist refreshes behind them, for
  example when you come back to the app. The series form no longer saves old values over
  newer ones. The watchlist and alert dialogs, and Manage tags, keep unsaved changes too.
- **With several Sonarrs, Radarrs or Lidarrs**, the delete dialogs, Library Gaps, Leaving
  soon and the Blocklist say which one a title is in. A link to a title in an app you removed
  says it was not found.
- **Queue, Needs import, Missing, Cutoff, Calendar and Library Gaps say when an app could not
  be reached**, instead of looking as if it had nothing.
- Date range calendars stay open until both days are picked.
- Quick taps on season or album monitoring no longer undo each other or show an old state,
  and a season change Sonarr refused says so.
- "Finale" is no longer shown on specials or, in most cases, on running seasons.
- Back works on pages opened from a link, and a failed file scan is no longer shown as "No
  files found".
- On a phone, Back leaves selecting several rows before it leaves the page, and minimizes
  the open player instead of leaving the page behind it.
- Pages say you're offline instead of "Nothing here" or "not found", and more error pages
  have Retry. Discover says when TMDB is not connected, and when results couldn't be
  loaded, instead of "No matches found".
- Discover, Anime, For You and the Requests widget no longer ask again and again for a next
  page that failed. They keep what is loaded and offer Retry.
- Global search names the libraries it could not search, and a failed search on the add
  pages is no longer shown as "No results".
- **Insights** shows grab-to-import times and failures per indexer again. It counts in your
  device's days, and its cards say when your apps don't answer instead of showing an empty
  library. An empty Movies, Series or Music list no longer asks for a connection you have.
- Album search shows seeders and links for torrent releases.
- Rare failed calls to an app that was just closing an idle connection are gone.
- Calendar, Insights and the anime schedule open without an error when the server's day is
  not your device's. The schedule, the Jellyfin charts and New & Hot follow your date format.
- **Approving a request also approves the other members' waiting requests for the same
  title.** One for a title that Seerr already approved can be approved too, and a series
  request is no longer called approved when Seerr took no season from it.
- **After scrolling fast through a big library, the posters on screen load first**, not those
  you already passed.
- The app no longer stays blank when you open it on a connection that never answers. It shows
  its saved copy after three seconds.
- A slow or missing poster no longer covers the requests waiting for approval. Approving one
  twice, or approving and declining it at the same moment, no longer does both.
- A title added through Seerr shows in the library as soon as its download is seen.
- Cancelling a linked download but keeping its torrent says that Sonarr, Radarr or Lidarr can
  pick it up again once the title is removed.
- Prowlarr's failed count includes failed sign-ins, and its history repeats no rows.
- A page that failed to load part of the app reloads itself once instead of staying stuck.
- The in-library tick no longer covers the rating on dashboard posters.
- An open page refreshes itself soon after Helprr restarts, and Try again works on Calendar.
- **4K requests are told apart from normal ones** in lists, notices and status.
- Approving or editing a 4K request, or one on a second server, from the requests list shows
  that server's options and keeps the request on it.
- Approving or editing a request whose server was removed from Seerr shows which choices to
  make again.
- The choices made while approving or editing a request are checked the same way as in a new
  request.
- "1 album", "1 track", "1 episode", "1 movie" and "1 vote" are no longer plural.

**Sign-in and connections**

- **When your session has ended, any action takes you to sign-in** and back to the page you
  were on, instead of showing "Page not found", "Unauthorized" or "Failed". If you had typed
  something, the page stays open so that you can copy it first. A refused AniList connection
  no longer sends you to sign-in.
- **Behind a proxy with its own sign-in**, such as Authelia, Helprr leads back to that
  sign-in when it ends, instead of saying "You're offline". The
  [HTTPS guide](https://saibarathr.github.io/helprr/https/) has a corrected nginx example, and
  a rule that lets calendar links and API tokens through.
- Phone keyboards no longer capitalise the username, which is case-sensitive.
- The sign-in, invite and first-admin pages say when Helprr can't be reached. Creating the
  first admin says when an admin already exists.
- **Test names the wrong app**, such as Radarr's address in the Sonarr form, which used to
  pass, and a new test clears the last failure message.
- **Settings → Instances says "Key refused"** (qBittorrent: "Sign-in refused") instead of
  "Connected" when an app refused the saved key, and "Saved, not tested" after a save without
  a test.
- A TMDB key that TMDB refuses is no longer saved and shown as "Connected".
- The demo's Torrents page lists its torrents.

**Screen readers, keyboard and large text**

Tested with a keyboard in Chromium and partly in Safari's engine on Linux, not yet with
VoiceOver on an iPhone.

- **Sheets, dialogs and the video player** take the focus when they open and give it back
  when they close, so a screen reader or the Tab key no longer goes on through the page
  behind them.
- The name of the page you moved to, how many results a search found, and why a sign-in was
  refused are now announced to screen readers.
- Search boxes show a clear ring when you reach them with the keyboard.
- Buttons, selects and filters have names, say which row they belong to, and say whether
  they are chosen or open.
- Faint text is easier to read, mainly in the light themes.
- Tabs and buttons stay on the screen when the browser's text size is doubled.
- **Reduce motion** also stops the turning banner, the sliding sheets, smooth scrolling and
  the Like animation.

**Settings and access**

- **A page opened earlier no longer undoes someone else's newer change.** That could even
  give back a permission or take admin away without a word. Member permissions, the cleaners
  and Library cleanup, bandwidth, low-space alerts, and Twitch and YouTube rules now refuse
  the save and say so; what you typed in a form stays. In Settings → Users, saving someone's
  details sends only what you changed.
- Settings → Downloads shows the new schedule when you open it again right after saving, and
  a settings import no longer clashes with a Download Cleaner save at the same moment.
- Copy buttons say so when the browser can't copy, as over plain `http://`.
- Adding a title to the watchlist twice, or deleting the same rule, layout or connection
  twice, no longer shows an error although it worked. Saving a connection, an AniList title or
  a cleanup rule from two places at once no longer fails, and a member can be deleted while
  their request is being approved. The limits on calendar links, API
  tokens, notification channels and dashboard layouts also hold when many are made at once.
- Members no longer see pages, buttons, settings or a default page they can't use, and
  messages no longer send them to settings they can't open.
- **Importing another Helprr's settings** keeps a working Twitch token and settings, no longer
  adds a renamed app twice, and keeps reminders with the right Sonarr, Radarr or Lidarr. Two
  shared dashboard layouts with the same name both arrive.
- "Download my data" includes the time format, date format and calendar choice.
- Unsaved low-space alerts ask before you leave. Return saves a Twitch tool version, and a
  refused one doesn't stay in the field.
- Pick-one lists in Add Torrent, Import Settings, Prowlarr and the YouTube download sheet
  work with the arrow keys.

### Security

- **Hidden libraries stay hidden.** A member without View series or View movies still saw
  that library's titles in Activity, the Calendar and its feeds, the status API, the random
  pick, Recommendations, search, release alerts, manual downloads and watchlist links.
  Searching, grabbing and renaming in Sonarr or Radarr need that permission now too, besides
  Manage queue. Members have both unless you turned one off. Discover, Anime and requests
  still say whether a title is in the library.
- **A member who may add titles could place one outside the root folders**, in any folder
  Sonarr, Radarr or Lidarr can write to; deleting it with its files then removed that
  folder. Only admins can send a folder of their own now.
- A member who can only view the library could reset admin-only settings of a movie,
  series or artist (series type, season folders, minimum availability), unmonitor its
  seasons or point it at another title by leaving fields out of an edit request. A
  member's edit now changes only monitoring, tags and the folder, each with its own
  permission. An album edit changes only what is monitored.
- Members no longer receive the server's disk paths and bandwidth rules through the
  settings API, the apps' addresses in health errors, the Seerr admin's account and other
  people's requests in answers about requests, or lyrics from a Jellyfin library hidden
  from them.
- Alerts about an unreachable app or a failed cleanup no longer contain the app's address.
  The activity digest leaves out health warnings for people who don't get health alerts, and
  who requested a title.
- Members' request options are checked against what Seerr offers, also for those who may
  request without approval, and "New request to approve" takes the title from Seerr, not
  from the member's request.
- Stored passwords and keys shorter than 24 characters are fully masked in Settings; before,
  the first and last four characters showed.
- What one member's browser can write to the server's logs is limited.
- A sign-out made without a connection is completed when Helprr can be reached again.
- axios is updated to 1.23.0 (CVE-2026-139876) and es-toolkit, which the charts use, to
  1.54.0 (CVE-2026-144776).
- The arm64 image takes Alpine's fixed BusyBox too (1.37.0-r35 or newer, CVE-2026-38754
  and CVE-2026-124747), as amd64 did in 1.19.1.

#### For admins

- **Take this release's scripts before you update**, as the
  [Update guide](https://saibarathr.github.io/helprr/maintain/update/) shows. 1.19.1's
  `backup.sh` downloads the new image during the backup step. If it then says "the generated
  secrets could not be saved", that download usually failed (a wrong version, no network or a
  full disk): nothing was changed, so fix that and run it again. The new `backup.sh` doesn't
  download the image while Helprr is running, and shows the reason.
- **Have about 3 GB free** where Docker keeps its images, or 5 GB with the Twitch or YouTube
  worker.
- **Open your seeding rules once** (Cleanup → Download) if you ever cleared **Max ratio** or
  **Max seed time** there, and look at the numbers: 0 removes torrents at once, `-1` turns
  the check off. The update does not change numbers that are already saved.
- **Keep a copy of `.env` with your backups.** Without the `JWT_SECRET` in it, a restore
  signs everyone out and loses stored sign-ins. The
  [backup guide](https://saibarathr.github.io/helprr/maintain/backup/) says what to keep. If
  Helprr can't start because of its database, its log now links to what to do, also when
  `.env` still has the example passwords of an early release. Helprr also warns, in the log
  and on **Settings → Service status**, when `JWT_SECRET` is not the one its stored sign-ins
  were saved with.
- **The database changes add four columns** and take a moment. Going back to 1.19.1 means
  restoring the backup made before the update. From this version on, the log says so when a
  newer version has already changed the database. If the update is cut off and Helprr keeps
  restarting, its log links to
  [what to do](https://saibarathr.github.io/helprr/maintain/update/#if-an-update-is-cut-off).
- **The Compose file gives the database and Redis up to three minutes to start.** On a slow
  disk, such as an SD card, `docker compose up -d` could give up with "helprr-db is unhealthy"
  and never start Helprr. Nothing else in it changed, and your old file still works. With the
  new one, the next `docker compose up -d` makes those two containers again; their data
  stays. The environment variables are unchanged.
- [Start here](https://saibarathr.github.io/helprr/start-here/) says how small a machine can
  be: 2 processor cores and 2 GB of memory are enough for Helprr, its database and Redis.
- **A page left open during this update may show saved data for a minute**, on Calendar until
  you touch it. Reload it.
- **You may see more "Download Failed" alerts than before**, because they now arrive. Each
  person can turn them off for each device or channel in **Settings → Notifications**.
- Helprr needs about 30 MB more memory, to stay fast while the name service is down.
- If your spare YouTube account was wrongly marked "Needs signing in again", add its
  `cookies.txt` once more to clear that.
- If Seerr has never answered since you connected it, up to 50 older requests may be
  announced once.
- The worker moves an older yt-dlp up to 2026.12.12 when it starts. A version you pinned for
  Twitch stays; YouTube has its own yt-dlp, which moves up either way.
- The images use Node.js 24.24.0. In-app backups keep the PostgreSQL 16 client, which
  matches the bundled database.

## [1.19.1] - 2026-12-18

A patch release: "Request Available" is no longer repeated for old requests, Health
Restored follows Health Warning, and two security updates. There is no database change
and no change to the Compose file or environment variables.

### Changed

- **Health Restored reaches only devices and channels that also have Health Warning
  on.** A device that turned Health Warning off was still told a problem had cleared,
  one it was never warned about.

### Fixed

- **"Request Available" is sent once per request.** Seerr's nightly Sonarr Scan briefly
  marks a show with an announced, unaired season as not fully available, and Helprr
  announced every old request for that show again when it came back.

### Security

- DOMPurify, which cleans HTML from the connected apps before Helprr shows it, is
  updated to 3.5.1 for a high-severity cross-site scripting fix (CVE-2026-144292).
- The amd64 image takes Alpine's fixed BusyBox (1.37.0-r35 or newer, CVE-2026-38754
  and CVE-2026-124747). Alpine has not built those fixes for arm64 yet, so the arm64
  image keeps 1.37.0-r32 until it does; there, BusyBox's shell runs only the image's
  own start scripts, and its wget only the health checks inside the container.

## [1.19.0] - 2026-12-02

A large release that closes most of the gaps between Helprr and the Sonarr, Radarr,
Lidarr, Prowlarr and qBittorrent web interfaces, adds more than one qBittorrent, and
fixes two older leaks of private data. Four database migrations (48–51) run on start;
back up first, as for any upgrade.

### Security

- **Private-tracker passkeys no longer reach users who aren't admins.** A torrent's
  details listed each tracker's full announce URL, and every torrent list refresh carried
  the torrent's magnet link and current tracker URL. A private tracker's announce URL
  carries your passkey, so any user allowed to view torrents could read it and use your
  tracker account. Now only admins see full tracker URLs. Everyone else sees each tracker's
  address without its path or query, its status, tier, seed and leecher counts, and its
  message with links and the tracker's key taken out. Torrent lists no longer carry the
  magnet or the tracker URL at all. Copy Magnet URI still works for everyone: admins get
  the full magnet, everyone else gets one without trackers (the torrent's hash and name).
  If people other than admins could view torrents, renew your private trackers' passkeys
  (usually on the tracker's profile or security page), then update the trackers in
  qBittorrent.
- **Your public IP address no longer reaches the browser.** qBittorrent reports the
  external IPv4 and IPv6 address it last saw, and every refresh of the torrents list,
  the torrents widget and qBittorrent's Settings page passed it on, so any user allowed to
  view torrents could read your home connection's address. Helprr now sends only the
  speeds, totals, limits, DHT nodes and connection status those screens show, to admins
  too, since no screen shows the address.
- **Turning on a Radarr collection's monitoring needs the Add movies permission too.**
  Radarr adds a monitored collection's missing movies (and may search for them) on its
  next refresh, so a member who could only change monitoring could add movies.
- **Prowlarr's stats no longer show members the addresses that queried Prowlarr** (the
  apps' local or public IP addresses). Admins still see them.
- **Recent searches no longer carry over to the next account on a shared device.** They
  are kept on the device, so after an admin searched Torrents for a magnet a member
  signing in on the same phone was offered it, trackers included. Every sign-in now
  starts with an empty search history.
- The image takes Alpine's fixed OpenSSL (3.5.10) and BusyBox (1.37.0-r32).

### Added

**Sonarr, Radarr and Lidarr**

- Health on Settings → Service status for every instance, with a **Health Restored** push
  when the problems clear (it follows each device's Health Warning choice).
- **Library filters** by tag, quality profile, root folder, genre and Cutoff Unmet, with
  saved filters; a read-only **quality profile** sheet.
- A title's **history**, where you can mark a grab as failed and blocklist it; alternative
  titles, extra files and a movie file's edition; custom format chips on releases.
- **Edit** really moves files when the folder or root folder changes (after a
  confirmation), and you can edit the folder name; Sonarr monitoring through the season
  pass; Search for cutoff unmet on add; per-collection options.
- **Delete** can add an import-list exclusion.
- **Activity:** show unmonitored Wanted items, and grab several pending releases at once.
- **Admins:** RSS Sync, Refresh all and Refresh collections; on Service status each app's
  version and update, its scheduled tasks with Run now, recent warnings and errors, and
  **Restart, Shut down and Backups** (download, restore and delete, each asking for your
  password).

**Prowlarr**

- Search by type and ID, pick indexers and categories, richer result rows, and choose the
  download client for a grab; members can be given search only.
- **Send to Sonarr or Radarr:** send a search result to a title, checked first, so the
  app tracks, imports and cleans it up.
- Indexers: search, sort, filter, select several, proxies and Re-check health; History by
  indexer with Auth/Info filters; stats filters; app sync level and tags, and add a Helprr
  Sonarr/Radarr/Lidarr connection as a Prowlarr app.

**qBittorrent**

- **Add, edit and remove a torrent's trackers.** Manage Trackers, next to the Trackers
  heading in a torrent's details, lists its trackers with Edit and Remove in each row's
  menu (or a long press) and takes new ones, one announce URL per line. It needs the
  Manage torrents permission. Users who aren't admins still never see a tracker's full URL:
  to change one they type the whole new URL. A private torrent's trackers are an admin's
  to change, since a public tracker added to it can get the account banned.
- **Add torrents from .torrent links, and several at once.** Torrents → Add takes magnet
  links and http(s) links to .torrent files, one per line, or several .torrent files, up
  to 20 at a time, and says how each one went: added, already in qBittorrent, or not
  added and why. The ones not added stay in the form to fix or try again. Helprr
  downloads a link itself, only from addresses on the internet (never from your own
  network), so it can check the torrent and offer Choose Files for a single link.
- **Pick a folder instead of typing it.** The folder button beside Add Torrent's Save at,
  a torrent's Save Path (Location) and a category's Save Path opens a sheet that lists the
  folders inside qBittorrent's download folders; tap into one and choose Use This Folder.
  It lists only inside the download folders (for a category, only inside qBittorrent's
  default save path) and needs the same permission as the field it fills. Typing a path
  still works.
- **Rename files and folders inside a torrent.** On Manage Files, each row's menu (or a
  long press) has Rename. It needs the Manage torrents permission and changes the name
  only, never the folder. When Sonarr, Radarr or Lidarr downloads into the torrent's
  category, Helprr asks first: a renamed file can stop the app importing it.
- **Share magnets and .torrent files to Helprr on Android.** Sharing a magnet link, a
  link to a .torrent file, or a .torrent file to the installed app opens Torrents → Add
  with it filled in, for users who may add torrents.
- **More than one qBittorrent:** add a second one under Settings → Instances, pick it on
  Torrents, and pushes and links name it; totals add up and the cleaners work per
  instance.
- Share limits per torrent and in bulk; free disk space and all-time stats; filters by
  category, tag, tracker and more states; bulk recheck, reannounce and category.
- Categories (create, edit, remove) and tags, with tag chips, optional table columns and a
  Tags screen.
- A peers page (list and add; banning for admins) and more torrent details.
- **Errored and Stalled torrent** pushes (stall time under the switch), qBittorrent's log,
  and queueing and seeding limits.
- Export a torrent's .torrent file (admins); admins may add .torrent links from addresses
  on your own network.
- Torrents refresh with qBittorrent's incremental sync instead of the whole list.

**Notifications and Calendar**

- New pushes, all off until you turn them on: **Upgraded** (separate from Imported; your
  Imported choice is copied to it), Title Added, Title Deleted, File Deleted, Files
  Renamed, App Update (admins), Torrent Errored and Torrent Stalled.
- Settings → Appearance → Calendar → **Monitored only** sets where the Calendar page
  starts on all your devices, and each iCal link's own Monitored only switch now works.
- Each bandwidth schedule rule chooses whether it sets the global limits or whichever
  limits are active.

### Changed

- **The Calendar page now shows unmonitored items too by default.** Before, it only ever
  showed monitored ones. Turn Settings → Appearance → Calendar → Monitored only on to go
  back to that. Your existing iCal links keep serving monitored items only.
- On phones, typing in a page's field hides the bottom tab bar and keeps the field and its
  Save button above the keyboard; the keyboard's Go saves an Edit page (a file move still
  asks first). Tag pickers open as a bottom sheet on phones.
- Turning on Torrent Stalled can send one grouped push for torrents that have already
  been stalled longer than the stall time.

### Fixed

- Editing a category's folder says what qBittorrent will do with its torrents as it is
  set: move the automatically managed ones, or switch them to manual management and leave
  them where they are.
- On Add Torrent, the empty Save at field shows the folder the torrent will really go to.
  With automatic management off (or off by default in qBittorrent) that is the default
  save path, not the category's folder, unless qBittorrent uses category paths in manual
  mode.
- Torrents: a refused category shows its reason under the field instead of a toast over
  it; toasts no longer cover the selection bar on a phone; at 389 px Location, Tags & Queue
  is no longer both in the bar and in its ⋯ menu; Set Category shows each category's name
  in full, and after New category it comes back with the same torrents selected; the bulk
  limits page names the global limit as a torrent's page does ("Global (Unlimited)");
  removing a public torrent's tracker no longer warns about passkeys; Escape closes a
  tracker's edit; the alternative speed button tells screen readers whether it is on;
  users who can't act on several torrents at once no longer get checkboxes.
- Helprr no longer signs in to qBittorrent every few seconds (its log filled with "WebAPI
  login success"); each instance keeps one session.
- No early "Download Started" for a release a delay profile holds; readable time left on
  pending releases.
- A new instance's first grab or import is pushed.
- Saving a .torrent, a backup or a log to Files on an iPhone saves one file, not two.
- A Prowlarr download link is fetched at Prowlarr's configured address, so Send to
  Sonarr/Radarr works behind a proxy that changes the host or scheme Prowlarr reports.
- Speed limits of 1–1023 B/s are refused instead of becoming unlimited.
- Lidarr's "Monitor New Albums" shows its "Newly released only" choice instead of an
  empty field.
- Many smaller fixes from testing on phones, tablets and the iOS Simulator.

## [1.18.1] - 2026-11-24

Follow-ups to the 1.18.0 security review: indexer page links without keys, grabs that
always reach the instance searched, a checked Lidarr grab, and a memory limit for Redis.
There is no database change; to get the Redis limit, take this release's Compose file
(see **For admins**).

### Security

- Indexer page links in interactive search and history (the release's details and
  comments pages) no longer carry a query parameter named like a key or passkey, or a
  user name and password; a link that isn't http(s) is dropped.
- Lidarr's grab checks the release and download client as Sonarr's and Radarr's do.
- When Redis refuses writes (for example at its new memory limit), signing in, confirming
  a password and the trusted-header sign-in answer "Login service unavailable" before
  checking the password or secret, so guesses can't go on without being counted.
- Two-step sign-in reserves the sign-in before using a code, and no longer fails after the
  code is used, so a recovery code is never used up by a sign-in that then fails.

### Fixed

- A release found on the default Sonarr, Radarr or Lidarr no longer shows "This result has
  expired" when grabbed with that instance named, and after you change the default
  instance a grab from an earlier search can no longer go to the new default.

#### For admins

- **No database change.** Going back to 1.18.0 needs only the version.
- **The Compose file limits Redis to 256 MB** (Helprr uses tens of MB). Past the limit
  Redis refuses writes instead of dropping keys, so the sign-in and two-step limits it
  holds stay in force. Download the release's `docker-compose.yml` (CasaOS and TrueNAS:
  import it again). `./scripts/update.sh` leaves Redis running, so then apply it once
  with `docker compose up -d --no-deps helprr-redis`: Redis restarts in a moment and
  keeps its data. Helprr works with your old file, without the limit.

## [1.18.0] - 2026-11-23

Manual grab in interactive search, indexer keys kept off the browser, YouTube captions that
no longer go missing, and fixes from testing 1.17.0 on iPhone. There is no database change,
but admins who use Prowlarr should reset its API key after updating (see **Security**).

### Security

- **Indexer keys no longer reach the browser.** Interactive search results and Sonarr,
  Radarr and Lidarr history included each release's download link. For an indexer added
  through Prowlarr, that link carries Prowlarr's API key; an indexer's own link or a
  private tracker's release id can carry its key or passkey. Any user allowed to search,
  read history or see a movie's history could read them. Helprr now drops those links as
  they arrive (it never used them), and search results carry a short-lived token in place
  of each release's id. The download-client list a search offers no longer includes each
  client's host and user name either. After updating, reset Prowlarr's API key (Settings
  → General → Security), put the new key in Helprr's Prowlarr connection and let Prowlarr
  sync its apps; if you use private trackers or indexers added straight to Sonarr, Radarr
  or Lidarr, renew their passkeys or API keys too.

### Added

- **Manual grab in interactive search** (Sonarr and Radarr): the Override button on a
  release now opens a sheet, as in Sonarr's and Radarr's own search, to choose the series,
  season and episodes (or the movie), the quality, the languages and, when there is more
  than one for that kind of release, the download client. For a release they couldn't
  match, it starts from what you searched for.

### Fixed

- **A release Sonarr or Radarr couldn't match** ("Unknown Series", "Unknown Movie") no
  longer fails with "Not found" in interactive search. Grab now asks first, as their own
  search does, then grabs it for the episode, season or movie you searched for, or lets
  you choose in Manual grab.
- Grab errors say what happened: results that have expired (with **Search again**), or a
  release that couldn't be fetched or that the download client refused. Each row shows
  when its release was added, or that its grab failed.
- **YouTube captions**: some downloads saved no captions when YouTube refused its
  machine-translated English track, which stopped yt-dlp before YouTube's own English one.
  Helprr now asks for one track (a person's English first, the translated one last), keeps a
  caption file that was already written, and the download's note shows yt-dlp's real error.
- **Dashboard widgets** whose data can't be loaded now say **Couldn't load its data.** with
  **Retry**, instead of showing their empty state or raw error text.
- **Player on iPhone**: **Playback did not start** and **Retry** no longer sit over the Play
  and ±10 s buttons. In the Home Screen app, the player's, Queue's and the audio player's top
  rows sit below iOS's blurred strip, so they're sharp.
- On an iPhone SE in a Safari tab, a sheet with the keyboard up now reaches almost to the
  keyboard instead of leaving a gap about the height of Safari's toolbar.
- Toolbars at the top of pages are centred in their bar instead of sitting low on tablets and
  desktop.

#### For admins

- **No database change**, and the Compose file and environment variables are unchanged.
- After updating, reset Prowlarr's API key and renew private-tracker passkeys, as described
  under **Security**.
- The Twitch API no longer sends the pre-1.13 field names `twitchVideoId`, `twitchCreatedAt`
  and `streamer`; use `externalId`, `sourceCreatedAt` and `creator`.
- The image's Node.js is 24.22.3, and the `effect` library is pinned to 3.22.4 for
  GHSA-7589-6fvf-x4pw.

## [1.17.0] - 2026-11-18

Quieter outage alerts, a Dashboard that works offline, and fixes from a full test of
1.16.0 on iPhone, Android and desktop. The update makes one small database change, so back
up first (see **For admins** below).

### Added

- **Wait before a service-down alert**: Settings → Notifications → Service outages →
  **Alert after** (2 minutes by default; Immediately, or up to 30 minutes). A short blip,
  such as the internet dropping for a few seconds, no longer sends an "is unreachable" and
  "is back online" pair; "is back online" now follows only an "is unreachable".

### Changed

- **Continue Watching** on the Dashboard shows its list where a cell is too short for its
  posters (the member default on phones, tablets and desktop), as Today does, instead of
  cutting the posters and titles off.

### Fixed

- **Dashboard offline**: widgets you hadn't scrolled to before losing the connection showed
  **Widget … failed to load**. While online, Helprr now fetches the code of the Dashboard's
  widgets ahead, and a widget that still can't load shows its name with **You're offline**
  or **Can't reach Helprr**, and tries again when the connection returns.
- **Retry** on a widget, and **Try again** on an error page, no longer drop the pages saved
  for offline use when Helprr can't be reached (for example on Wi-Fi without internet).
- **Player on iPhone**: changing the audio or subtitles while paused keeps the picture until
  you press **Play**, and never starts playback by itself. A stream that never loads after
  **Play** now stops after 45 seconds with **Retry**, instead of spinning.
- On an iPhone in a Safari tab, the **More** sheet's list fills the sheet again instead of
  showing about four rows.
- Tab icons no longer show darker or lighter spots where their lines cross.

#### For admins

- **The update applies 1 database change** (the Alert after setting). **Back up first.** The
  Compose file is unchanged.
- Next.js is updated to 16.4.6 (two moderate advisories in 16.4.2; Helprr didn't use the
  affected feature).

## [1.16.0] - 2026-11-15

A polish release: a full pass over the app on iPhone, Android and desktop, a choice of
how user accounts are imported, a smarter Automatic quality in the player, and tighter
permissions. The update makes two small database changes, so back up first (see **For
admins** below).

### Added

- **Choose how user accounts are imported**: importing a backup with **Users & accounts**
  now asks how to treat this install's first admin. The options are **Keep this install's
  first admin** (the default), **Match by username**, or **Restore** the file's first
  admin. Helprr warns before an import that would rename you, change your password or
  sign you out.
- **Settings changes in the security log**: every save of server-wide settings is
  recorded, with who saved and which settings changed (never the values).
- **Automatic quality works like Jellyfin's own web app**: a quick speed test sets the
  starting quality. It now raises the quality on a fast network (up to 120 Mbps at home)
  as well as lowering it on a slow one, and tests again after a network change or when you
  come back after 10 minutes.
- **Jellyfin's Internet streaming limits now apply through Helprr**: people watching away
  from home are capped at the bitrate limit set in Jellyfin (theirs, or the server's).
  Helprr can only tell home from away behind a trusted reverse proxy; see **For admins**.
- Members given **Logging settings**, **Storage / cache** or **Download settings** can save
  those pages. Settings → Preferences → Region has a search box. A cancelled scheduled
  alert can be deleted.

### Changed

- **Deleting your own account** asks for a code from your authenticator app (or a recovery
  code) when two-step sign-in is on.
- **Logging settings** now lets a member delete all log files, and **Storage / cache** lets
  them clear cleanup history. Logging failed request and response bodies is admin-only.
- **Dashboard on phones**: Recently Added, For You, Upcoming and Random Pick show one whole
  title in small cells instead of cut-off rows. Labels and charts fit narrow cells. Offline,
  widgets keep their saved data with the amber notice, or say **You're offline** / **Can't
  reach Helprr right now** instead of zeros. Upcoming shows a film once when its digital and
  physical releases fall on the same day.
- **iPhone home-screen app**: with the tabs at the top, they sit a little lower, out of the
  strip iOS blurs (iPad mini too). On small phones, form sheets scroll with their buttons so
  the keyboard's ⌄ / ⌃ reach every field.
- **Player**:
  - Changing the audio or subtitles while paused keeps the picture until you press **Play**.
  - **Back** closes the queue and the player panels before it minimizes the player.
  - The Audio and Subtitles lists work with the arrow keys.
  - A title that can't play says so in plain words.
  - When Jellyfin rejects Helprr's key, the player says so and shows admins how to fix it.
- **Back on Android** closes menus, pop-ups and long-press menus first. **Discard** on a
  page with unsaved changes leaves in one step.
- Film and album **before it airs** notifications now count to midnight in your own time
  zone.
- The Insights tabs look like the other pages' tabs, and the long-press menu no longer has a
  Forward button.
- The app no longer repeats a request the server refused, so refused pages load faster.

#### For admins

- **The update applies 2 database changes. Back up first.** The Compose file is unchanged.
- **Jellyfin devices**: each Jellyfin-linked person gets a new device row in Jellyfin's
  Dashboard → Devices, one per Helprr install. Two installs (for example a test copy) no
  longer sign each other out. Delete the old `helprr-user-…` rows only after signing in
  again on each install, because deleting a device signs it out.
- **Internet streaming limits**: Helprr sees a viewer's address only behind a trusted
  reverse proxy, with `TRUST_FORWARDED_PROTO=true`. Bind the app port to the proxy only,
  for example `HELPRR_PORT=127.0.0.1:3050`. Without that, once you set an Internet
  bitrate limit in Jellyfin, every viewer counts as remote, at home too. With no limit set,
  nothing changes. The HTTPS guide has the setup for Tailscale Serve, Caddy and Cloudflare
  Tunnel.
- If you chose your own `JWT_SECRET`, make sure it is long and random; generated secrets
  are. Helprr now derives its Jellyfin device names from it.

### Security

- Disabled and pending accounts no longer receive push notifications.
- Deleting your own account needs your two-step code when two-step sign-in is on.
- Only admins can turn on logging of failed request and response bodies.
- Deleting log files or cleanup history is recorded in the security log: who did it, which
  records and how many.

### Fixed

- **Calendar**:
  - West of UTC, film and album days were shown a day early.
  - East of UTC+9, a reminder and its film showed as two rows.
  - A reminder you add now shows **Scheduled** at once.
  - Toasts no longer cover the Calendar's toolbar.
- **Discover** shows **Open in library** or **Add** at once after you add or delete a title,
  and names a section that failed to load, with **Retry**.
- A download where you chose some of the files shows the chosen files' size.
- Opening and closing a sheet on a phone no longer leaves hidden work running in the
  background.
- Notifications says **You're offline** instead of **No notifications yet** when it can't
  load.
- A broken saved setting (a view, sort or Liquid Glass mode) no longer stops a page from
  opening; it goes back to the default.
- The long-press menu's **Reload** works on a real tap, and its buttons are easier to hit.
- Many layout fixes for phones (down to 320 px), tablets and desktop: whole labels, no
  clipped badges or chips, table columns that fit the screen, and keyboard-safe dialogs.

## [1.15.0] - 2026-11-14

A big release: two-step sign-in, invite links, database backups from inside Helprr,
notifications beyond push, a calendar you can subscribe to, and library cleanup. The
update changes the database and adds a backup volume to the Compose file, so back up
first (see **For admins** below).

### Added

#### Sign-in and accounts

- **Two-step sign-in**: Settings → Account → Two-step sign-in adds a code from an
  authenticator app after your password, with ten one-time recovery codes. It applies to
  **Sign in with Jellyfin** too. If you lose your phone, an admin can turn it off for you
  in Settings → Users, or send you a password-reset link.
- **Invite links**: Settings → Users → **Add** makes an invite link by default. The person
  opens it and picks their own password. Admins can also make a one-time password-reset
  link for anyone. Invite links last 7 days and reset links 24 hours.
- **Change your own password** in Settings → Account. Your other devices are signed out,
  and this one stays signed in. The sign-in page has a **Forgot your password?** note that
  says how to get back in.
- **Your data**: Settings → Account → **Download my data** gives you one file with your
  profile, settings, watchlist, alerts and history. It never includes passwords or
  tokens. **Delete my account** is on the same page.
- **Sign in once, at the proxy**: behind Authelia, Authentik or another proxy that asks for
  its own sign-in, Helprr can sign in the matching existing account from a header the proxy
  sends, proven by a shared secret (`HELPRR_TRUSTED_AUTH_HEADER`,
  `HELPRR_TRUSTED_AUTH_SECRET`). It stays off unless both are set; see the HTTPS guide.
  When you sign out of Helprr, it shows **Signed out** and waits for you to tap **Sign
  in**, so it doesn't sign you straight back in.
- **Personal API tokens** and a read-only status API (`/api/v1/summary`, `/api/v1/queue`)
  for iOS Shortcuts, Homepage and other dashboards: Settings → Sessions → API tokens.
  Admins can make them. Members can only when an admin turns on **Make personal API
  tokens** for them, and their tokens stop working while it is off. Admins see each
  person's tokens in Settings → Users and can turn any of them off.
- **Security log** (admins): Settings → Operation audit → Security lists sign-ins, failed
  sign-ins, and changes to users, permissions, sessions, links and connections. Each
  record is kept for a year.

#### Notifications

- **Other channels**: notifications can also go to ntfy, Gotify, Apprise, a webhook (for
  example Home Assistant) or email. Set them up in Settings → Notifications → Other
  channels. Each person adds their own channels (up to 10) and picks which events go to
  each.
- **Now in your library**: get a notification when a movie or series on your watchlist
  arrives. On Android and desktop it has a **Remove from watchlist** button. On iPhone, tap
  the notification to do the same.
- **New episode**: get a notification when a new episode arrives for a show you played in
  Jellyfin recently. Settings → Notifications → Watchlist sets how recently (7 to 90 days,
  14 by default). You need your own Jellyfin account linked in Account.
- **Alerts for admins**: a new Helprr version is out; a security alert (an admin signed in
  from a new browser, many failed sign-ins, or two-step sign-in turned off for an
  account); a scheduled backup failed or the last backup is old.
- **Music reminders**: **Schedule alert…** on an album page reminds you before its release.
  **Alert on next album…** on an artist page tells you when Lidarr learns of a new album.

#### Activity and the media apps

- **Blocklist**: Activity → Blocklist lists what Sonarr, Radarr and Lidarr have blocked.
  You can remove one entry, or select several and remove them together.
- **Fix a bad download from Activity**: a failed download's sheet says why it failed and
  offers **Search again** and **Interactive search**. **Mark as failed** works on a grab or
  an import, **Grab now** starts a delayed download, and **Select** on the Queue removes
  several downloads at once.
- **Needs import** (was Failed) also lists the last 7 days of failed downloads. Lidarr
  downloads get the same manual **Import** as Sonarr and Radarr.
- **Missing and Cutoff Unmet** say what each date is (Aired, Released, Digital release…).
  Films that aren't out yet fold under **Not released yet**. **Select** and **Search all**
  search many items at once, and Search all skips films that aren't out yet.
- **Edit many titles at once**: on Series, Movies and Music, **Select → More** changes the
  quality profile, the root folder (moving the files if you choose), and more for every
  selected title, or organizes (renames) their files.
- **Torrents**: move a torrent's files, add or remove tags, and change its queue position,
  for one torrent or a selection. UDP trackers now show up, with each tracker's status.
- **Monitor New Seasons** can be set on Add Series and Edit Series.
- **Add pages remember** the last quality profile, folder and monitor choice for each
  instance, separately for anime. With nothing remembered, they start from Seerr's
  default.
- **Queue Cleaner works with Lidarr**, and Cleanup → Queue → General has an on/off switch
  for each app.
- Music shows in **Recently Added** and in **Library completeness**.

#### Calendar

- **Subscribe in Calendar**: in the Calendar toolbar (the ⋯ menu on smaller screens),
  this makes a private feed link for Apple
  Calendar, Google Calendar and other calendar apps. You can have up to 10 named links,
  each with its own filters, and turn any of them off. Film and album releases are all-day
  events in your time zone.

#### Library cleanup and backups

- **Leaving soon** (admins): in Cleanup → Library, set rules for movies and series nobody
  has watched, preview what they match, and mark titles as leaving after a countdown.
  Leaving titles show on the Dashboard, Movies and Series, where anyone can tap **Keep**.
  **Delete now** works only once the countdown is over, and only after a fresh check.
  Helprr never deletes on its own. It needs a Jellyfin connection with admin access.
- **Back up the database from Helprr** (admins): Settings → Backup & Restore has **Back up
  now** and a daily or weekly schedule that keeps the newest copies (7 by default).
  Backups are saved on the server, never downloaded through the browser. The page shows
  when the last backup ran, including `backup.sh` runs.

#### For You and Random

- **Tonight pick**: in For You → Random, **Pick together** (in the ⋯ menu on smaller
  screens) invites
  others in your household. Everyone swipes, and the first title everyone says yes to wins.
  Invite notifications are off by default.
- Random has genre and movie-length filters, and **Unwatched only** has moved into
  Filters.

#### Settings and the app

- **What's new** (this window) shows once after each update. **Settings → About** shows the
  version, licence and credits.
- **Settings search**, with the settings sorted into groups.
- **Date and time format** and **your own time zone**: Settings → Preferences → Date &
  Time.
- **Settings → Tips & gestures** lists press-and-hold, swipe, pull to refresh and the
  search shortcuts.
- **Pull to refresh** also works on Dashboard, Calendar, Discover, Anime, Cleanup,
  Insights, Library Gaps and Logs.
- **Back closes the open sheet first**: Android Back and the browser's Back close an open
  sheet, menu, list or dialog instead of leaving the page.
- After library matches, global search offers TMDB and AniList, and TMDB results show
  **Requested**.
- Unmonitoring a movie or series shows **Undo**.
- On movie and series pages, the watchlist bookmark shows when a title is already saved.
- A **Skip to content** link for keyboard users.

### Changed

- **New phone layout for new users**: the tabs are Dashboard, Movies, Series and Activity,
  at the bottom of the screen, with a round Search button beside them. Existing users keep
  their own tabs and position. **More** shows a count and opens as a sheet, and the sheet
  ends with **Customize tabs**.
- Desktop sidebar: Notifications and Settings stay pinned at the bottom, and a single
  divider follows your phone tabs.
- On phones, sort, filter, view and ⋯ menus open as bottom sheets on every page. Every
  toolbar fits on one row, even on a 320 px phone.
- The Dashboard **Edit** button sits above the widgets instead of floating over them, and
  only people who can customize the dashboard see it.
- **Recommendations is now For You.** Buttons say **Add to library** and **Open in
  library** instead of naming Sonarr or Radarr.
- Monitoring uses the eye icon everywhere. The bookmark now means only the watchlist.
- On phones, a movie or series page shows **Play** and the search buttons right under the
  poster.
- Easier to read: Liquid Glass light mode has stronger text and colours, and its bars are
  more solid. On light palettes such as Cream, accent and category colours are darkened
  until they are readable.
- **Sign-ins end after 14 days without use** (still 30 days at most). Settings → Sessions
  groups sign-ins by person.
- "Is watching" notifications come once per person and title per 45 minutes, and music
  says "is listening to".
- **Release reminders** can't be set for something that is already out. Film reminders go
  off at 9:00 in your time zone. Titles that aren't out yet show **Not released yet** or
  **Not aired yet** instead of a red Missing.
- Unfollowing a YouTube or Twitch channel tells you if someone else still follows it,
  because new videos can still download. People who manage downloads get a **Turn off
  auto-download** button.
- Settings export now includes YouTube settings, rules and follows. Older files still
  import.
- A test push comes through during quiet hours, and **Check push setup** shows when quiet
  hours are on.
- On phones, toast messages appear at the top of the screen, so they don't cover a sheet's
  buttons.
- Faster: replies are compressed, Jellyfin artwork is smaller and is reused instead of
  downloaded again, the AniList list is about four times smaller, and pages load fewer
  files. More of the app stays saved for offline use.
- Helprr checks less often on a Sonarr, Radarr or Lidarr that keeps failing (from 30 seconds up to 5 minutes).
  A passing **Test connection** ends the wait.

#### For admins

- **The update applies 21 database changes. Back up first.**
- **The Compose file has a new `helprr-backups` volume**, for backups made in Helprr.
  Download the release's `docker-compose.yml` (CasaOS and TrueNAS: import it again).
  Helprr works with your old file, but Back up now then says **Backup folder not
  mounted**. In-app backups use PostgreSQL 16 tools, like the bundled database, so they
  refuse a newer PostgreSQL server.
- New optional settings: `HELPRR_TRUSTED_AUTH_HEADER`, `HELPRR_TRUSTED_AUTH_SECRET` and
  `HELPRR_TRUSTED_AUTH_SECRET_HEADER` (sign-in at the proxy), and `BACKUP_DIR` (only when
  running outside Docker).
- Helprr checks GitHub for a new version every 6 hours and tells admins. To turn this
  off, use Settings → Service status → **Check for updates**.
- Admins get a reminder when the last database backup is older than **Alert when older
  than** (7 days by default; **Never** turns it off). An install with no backup recorded
  gets one reminder.
- **Settings → Preferences**: Polling, the refresh intervals, Region and Server time zone
  are now shown only to admins. Only admins could save them before, too.
- Renaming and Organize need the title's **Manage files** permission. Music has a new
  **Manage music files** permission, which the update gives to everyone who had **Delete
  music**.
- New notifications (Now in your library, New episode, the admin alerts) are on by
  default. Each device can turn them off in Settings → Notifications.
- The first Lidarr check after the update sends one notification for each Lidarr
  download already waiting for a manual import.
- Everyone sees these notes once after the update.

### Security

- **Confirming it's you**: you now need your password (and a code, if your two-step sign-in
  is on) to give someone admin, apply the Admin template to a member, turn a disabled admin
  back on, change another admin's password, Jellyfin link or username, turn off another
  admin's two-step sign-in, import a backup that contains user accounts, or add Jellyfin
  or change its address or key.
- **Disabling an account signs it out everywhere**, so turning the account back on doesn't
  bring its old sessions back. A new Jellyfin address signs out the accounts linked to
  Jellyfin.
- **Jellyfin is admin-only**: its address, key, external URL, default user and custom
  headers, and deleting it. Members see the connection read-only.
- **Devices are your own**: Settings → Notifications → Devices and **Revoke all** cover only
  your own devices, for admins too. Before, an admin's Revoke all turned off push for
  everyone.
- The image's PostgreSQL tools (used for backups from Helprr) include November's
  PostgreSQL security fixes.
- **Music needs the Music permission**: people without it don't see Lidarr downloads,
  history, badges, calendar entries, notifications or digest lines, and API tokens don't
  show them either.

### Fixed

- **Offline**: pages you have opened now open offline, even when the app starts with no
  connection. Pages say **You're offline** instead of telling you to check Settings, and
  widgets say **Can't reach Helprr right now**. The offline page retries by itself. The
  app no longer reloads over and over when opened offline. Calendar now shows the
  saved-data notice too.
- Behind a sign-in proxy that guards every page, the app's install file now loads.
- After an update, an open app reloads instead of getting stuck on a page that no longer
  exists.
- **Back** on a page opened from a notification now goes to that page's section, instead
  of doing nothing.
- **iPhone**: sheets stay above the keyboard, and lists open once the keyboard closes. In
  landscape, the notch no longer covers the sidebar or buttons. Taps in the More sheet
  work after scrolling. Long-pressing a poster no longer opens Safari's link preview.
- On Missing, Radarr films came back in reverse title order, and some films that aren't
  out yet showed in the main list.
- The Prowlarr indexer sheet showed other indexers' history.
- YouTube and Twitch: watched videos that finished downloading while Jellyfin was
  unreachable are now cleaned up. A followed playlist no longer announces a channel's old
  videos, and the Queue says **Cancel re-encode** for a re-encode.
- Lidarr: downloads you added by hand now reach Needs import, event names are readable,
  and album covers show in the Calendar.
- On a setup with several instances, monitoring a title no longer flips a different title
  that has the same number on another instance.
- A Queue Cleaner **Change category** rule could delete a torrent no app had queued. It is
  now skipped.
- Changing audio, subtitles or quality in the middle of a run of skips no longer loses
  the skip.
- Editing a season or episode alert no longer turns it into a series alert.
- Many layout fixes for phones (down to 320 px), tablets and desktop: 44 px tap targets,
  readable widths on desktop, no jump when a page's backdrop loads, swipes no longer stuck
  inside lists on Activity, and the setup checklist's count now matches its ticks.

## [1.14.0] - 2026-11-06

### Added

- **Phone controls in the Jellyfin player**: large back, play and forward buttons in the
  middle of the video; double-tap the left or right side to skip, and keep tapping to
  skip further; a screen lock; fullscreen turns a wide video to landscape (Android); a
  taller seek bar for fingers. A tap on the video shows or hides the controls instead of
  pausing it.
- **Skip lengths**: skip back and skip forward can be set separately (5 to 60 seconds,
  10 by default) in the player's settings or in Settings → Preferences → Player. They
  are saved with your preferences and included in settings export and import.
- The player has a Next episode button whenever there is a next item, a Fill option, and
  one Audio & subtitles panel.
- **YouTube downloads waiting to start** show when they will start, on the Queue and on
  the video page, and you can start one now from Download.

### Fixed

- A re-encode showed 0% for its whole run. The Queue and the file page now show its real
  progress and the time left.
- Video pages called any job "Downloading"; they now use the Queue's words (Waiting,
  Queued, Downloading, Retrying soon, Disk full).
- Quick repeated skips while a video is transcoding add up instead of losing a step.
- Double tap works on iPhone, and a tap that brings up the controls no longer presses
  the button under your finger.
- On a Discover page for a title already in your library, the buttons at the top right
  no longer run over the title on a phone.

## [1.13.1] - 2026-11-06

### Changed

- **Creator feeds look like YouTube's**: on YouTube and Twitch, the grid fits the screen,
  one video across on a phone and three or more on a laptop (was six), with larger titles,
  channel avatars and view counts, and sharper thumbnails.
- The installer and `setup-env.sh` work properly on a Mac: the installer prints the
  Mac's address on your network (Wi-Fi when a VPN is on), and both notice a port that is
  already taken, such as AirPlay's port 5000. Their Docker messages name Docker Desktop
  and OrbStack.

### Fixed

- YouTube channel art was missing in Watch (the item page, the cinematic view, and the
  Continue Watching, Next Up and Latest in YouTube rows): the files are PNG with a
  `.jpg` name, which the image proxy refused. It now goes by the image itself, and still
  refuses anything that is not an image.
- A series with no backdrop of its own uses its parent's, or its poster, instead of a
  broken image.

### Documentation

- New guides for Windows (Docker Desktop) and Mac (OrbStack or Docker Desktop).
- Troubleshooting: Docker running out of network addresses.
- Backup: database users you added yourself, and their permissions, are not in the
  backup.

## [1.13.0] - 2026-11-06

Setting Helprr up for the first time is now much easier. Existing installs need no
changes: every value already in your `.env` keeps working and always wins.

### Added

- **Create the first admin in the browser.** A new install opens a setup screen, like
  Jellyfin's, when opened at a home-network or local address. Whoever opens it first
  creates the admin, so do it before Helprr is reachable from the internet.
  `APP_PASSWORD` is now optional; set it and the screen is skipped as before.
- **No `.env` needed.** A new `helprr-init` service makes the session secret, the push
  keys and the database and Redis passwords on first start, on the new `helprr-secrets`
  volume, and never overwrites them. `docker compose up -d` with only the Compose file
  runs Helprr. **Settings → Status** says which secrets Helprr made for itself.
- **One-line installer** (`install.sh`, a release asset): downloads the release files,
  writes `.env`, starts Helprr and prints the address to open. `setup-env.sh` now fills
  in the timezone and the worker's user too.
- **Proxmox VE script** (`proxmox-lxc.sh`, a release asset): makes an unprivileged
  Debian 13 container and installs Helprr in it.
- **Setup checklist** on the admin's dashboard: connect a service, add people, turn on
  push, install on your phone, export a backup. Hide it any time.
- **Find apps on this network**, in **Settings → Instances**: finds Sonarr, Radarr,
  Lidarr, Prowlarr, qBittorrent, Jellyfin and Seerr on your network. You can also
  import your apps from Seerr or Prowlarr.
- **Push check page** (**Settings → Notifications → Check**) names every reason push
  can be off on this device, and what to do.
- **Open on your phone**: a QR code with Helprr's address, in **Settings → Appearance**.
- **A local demo** (`docker-compose.demo.yml`) with invented apps and library, to try
  Helprr without connecting anything.
- **Guides site** at https://saibarathr.github.io/helprr/ with install guides for
  Docker, Portainer, CasaOS, Runtipi, TrueNAS and Proxmox, an install configurator,
  HTTPS recipes, backup and restore, and troubleshooting. The README is now an
  overview.
- **Runtipi app store** at https://github.com/SaiBarathR/helprr-runtipi. CasaOS and
  TrueNAS files are made on the guides site from each release's Compose file.
- New optional Compose settings: `HELPRR_PORT` (default 3050), `TRUSTED_PROXY_HOPS`
  (default 1), `host.docker.internal` for apps on the same machine, and an optional GPU
  for the worker.

### Changed

- A failed connection test says why in plain words (wrong address, wrong key, not
  reachable, and more), with a link to the fix. The connection form says
  which address to use and where to find the key.
- Empty dashboard widgets link to the connection they need. The push section says why
  push is off.
- The startup log says how to open Helprr and sign in.
- Behind a proxy, the visitor's address is the `X-Forwarded-For` entry
  `TRUSTED_PROXY_HOPS` from the end (default 1, the nearest proxy's), and `X-Real-IP` is
  no longer read. Sign-in limits and **Settings → Sessions** use it.
- Redis now runs as its own user instead of root. It takes effect when Redis is next
  recreated from the new Compose file; the Redis image then hands its data folder to
  that user, and nothing is lost.

### Fixed

- A Sonarr or Radarr address with a page path, such as `/settings/general`, passed the
  connection test with any key.
- Connection test failures reached the form as a generic error behind Cloudflare
  Tunnel.
- The dashboard no longer refreshes endlessly when Helprr is opened over plain http.
- The worker image takes Debian's security fixes.

### Upgrade notes

- Update as usual: fetch the new release files and run `./scripts/update.sh` (see
  **Update** in the guides). It backs up, then replaces only the app container. One new
  migration runs on start. Your `.env` keeps working unchanged, and its values always
  win over generated ones.
- Optional, once: recreate Redis so it runs as its own user,
  `docker compose up -d --no-deps helprr-redis`. Its data is kept.
- The release Compose file adds the one-shot `helprr-init` service and the
  `helprr-secrets`, `helprr-db-auth` and `helprr-redis-auth` volumes. They are created
  the next time you run `docker compose up -d`; with a complete `.env`, init makes
  nothing new.
- A new install whose secrets Helprr made keeps them on `helprr-secrets`: back that
  volume up with the database (`backup.sh` does both). Without it, stored tokens and
  sessions are lost.

## [1.12.1] - 2026-11-03

1.12.0 was tagged but stopped before release, when its production check found the first
problem below. This release contains everything listed under 1.12.0.

### Fixed

- A YouTube caption track that kept failing could hold a download for many minutes, and the
  worker runs one download at a time, so Twitch waited too. Captions now give up after 2
  minutes and the video is kept without them. Reading a video gives up after 5 minutes and
  tries again later. A format check that long ends, and the download sheet says it could not
  check, so opening it again tries once more.
- Deleting a Twitch file no longer waits for its nightly re-encode. A re-encode that never
  started is cancelled; one that ever ran still finishes first.

## [1.12.0] - 2026-11-03

### Added

- **YouTube**: follow channels and playlists by `@handle`, link or name, see new videos
  in a feed, and save them to a Jellyfin library. Off until you set it up, with a
  checklist in **Settings → YouTube**.
- **Downloads that show what a video really has**: exact sizes, quality and codec
  choices, SponsorBlock chapters or removal, clean English captions, and a spare
  account for age-restricted videos.
- **Rules with presets**: Manual, Everything, Long videos and Live replays only, or
  your own rules using the Twitch editor. New videos download after a 3-hour wait.
- **Watch and clear**: videos can delete themselves a few days after you watch them.
  Off by default, it only ever uses the watched rule, and keep forever always wins.
- **Push alerts and an unseen count** for new videos.

### Changed

- **Feeds grouped by channel**: the Twitch and YouTube feeds now open with a row per
  channel, newest first, each showing its latest 10 videos and how many are new. Grid and
  List are still one tap away, and each section remembers its own choice.
- **Libraries grouped by channel**: each channel shows its video count and size, then its
  newest three files with their badges and swipe actions, and Show all opens the rest in
  place. The Library's sort also orders the channels. List is one tap away.
- The worker now serves Twitch and YouTube, starting on either Compose profile.
  `COMPOSE_PROFILES=twitch` keeps working as before.
- Each platform has its own tool pause, and YouTube has its own yt-dlp, so YouTube
  breaking leaves Twitch downloading.
- Keep forever now waits for any delete in progress, on both platforms.
- The Queue and a video's page show the exact copy being saved, such as 4K VP9, with one
  progress figure that only moves forward. The Library and file pages name a file by its
  real shape, so a 3840×1920 video reads 4K, not 1920p.

### Fixed

- The first download into a brand-new Jellyfin library now appears there. Jellyfin
  skips a folder that was empty when its library was made, so it needs a full scan.
- Notifications: an admin saw one copy of a new-video, expiring or download alert per
  follower of that channel. Admins now see only their own copy of these, and still see
  members' requests and system alerts.
- Feeds, libraries and video pages notice a download that a rule or another device
  started, without a reload.
- A failed download that a later download fixed no longer stays in the Queue, where its
  Retry could replace the good file with a worse one.
- Scrolling with the pointer over a row of cards scrolls the page, not the row.
- Movies and Series: tapping a card's checkbox in select mode selects it.
- A deleted original appears once on a file's timeline, not twice.

### Security

- The YouTube API client refuses redirects, so its key can never be sent to another host.
- Signed media links that yt-dlp prints are removed before a download's error, its
  events or the worker's log lines are stored.

### Upgrading

- The first start applies four new database migrations. Back up first, as usual. Update
  the app before the worker: the worker waits for the new migrations.
- To turn YouTube on, add `youtube` to `COMPOSE_PROFILES`, set
  `YOUTUBE_LIBRARY_HOST_PATH`, run `./update.sh`, then follow the checklist in
  **Settings → YouTube**. See the README's YouTube section.

## [1.11.0] - 2026-10-31

### Added

- **Twitch Library**: a new tab listing every saved video with its size, codec and
  resolution, whether it was re-encoded, how much space that saved, and whether the
  original is still kept and for how long. A summary shows space used, space saved
  and space held by originals, with filters, and sorting by most saved.
- **A detail page for each saved video**: original against current size, bitrate
  before and after, what your cleanup rules would do to it, whether it was watched,
  and a timeline of what happened to it.
- **Control over your files**: re-encode now or tonight, restore a kept original,
  delete a kept original early, and keep a video forever. Restoring puts the original
  back under the same name, so Jellyfin keeps your watched state.
- **A record of what was deleted**, when, by whom or which rule, and how much space
  it freed. It starts with this release.
- **Select several videos on the feed**, or start selecting with a long press.
- **Undo** after hiding a video.

### Changed

- **The Twitch pages were rebuilt to match the rest of Helprr** on phone, tablet and
  desktop: the same toolbars, lists, detail pages and grouped settings, with swipe
  and long press. Filters moved into the Filter menu.
- **Some Twitch controls moved.** Rules have their own pages, under ⋯ on a streamer
  and Settings → Twitch → Global rules. Adding a streamer and pasting a video link use
  the + button, and worker details open from Online in the queue.
- **Helprr no longer promises a re-encode saving.** Real results vary: some videos
  saved 27% or 46%, and others came out too large to keep. The Library shows what
  yours actually saved. Raising the quality number in Settings saves more space.
- The first start applies a new database migration. Back up first, as usual.

### Fixed

- **Some videos could never re-encode.** If a video's aspect ratio flag changed part
  way through, ffmpeg stopped and the job retried. These videos now decode in software
  and still encode on the GPU.
- Long press now works on Twitch streamers and queue rows.
- Streamer banners now load. Twitch labels its JPEGs as PNGs, so the image proxy
  refused them.
- Text fields in Twitch settings no longer make iOS zoom the page.
- Queue thumbnails load, and Twitch worker errors no longer reach the browser.

### Security

- Updated `follow-redirects` for GHSA-mrwp-f3q8-3g9p.
- The Twitch worker refuses links on the way to a file it changes, so something else
  that can write to the library cannot point a delete or a restore outside it.

## [1.10.1] - 2026-10-30

### Added

- **Delete Twitch files from more places**: the ⋯ menu on a video, a Downloaded
  filter, and multi-select on a streamer's page.

### Fixed

- **Deleting a Twitch video from Jellyfin no longer fails.** Library files are now
  writable by their group, and older ones are fixed when the worker starts.
  Jellyfin's user needs to be in the worker's group (`TWITCH_PGID`).
- **Files you delete in Jellyfin now leave Helprr too**, within a few minutes, with
  their chat and subtitle files.
- Twitch polling skips streamers nobody follows. Following one again does not push
  everything you missed.
- Free space in the queue reads in TB and says it is the library disk.

## [1.10.0] - 2026-10-30

### Added

- **Twitch archiver (optional)**: follow streamers, get a push when one publishes
  a new VOD, and save videos into a Jellyfin library with chapters, metadata and
  the chat as a scrolling subtitle track. It stays off until you add a Twitch
  connection, and it needs a separate worker container. See the README.
- **A feed for your streamers**: New and All views, filters, search, Live now and
  Expiring soon shelves, and a badge for unseen videos. Twitch deletes VODs after
  7 to 60 days, so videos about to expire are called out, and a push warns you.
- **Download from anywhere**: the feed, a push, a streamer page, multi-select, or
  a pasted link. A queue page shows live speed and time left, with cancel and retry.
- **Rules, off by default**: per streamer and per video type, with a preview
  before saving. Nothing downloads by itself until you turn on Auto-download.
- **Nightly re-encode**: on an Intel GPU, saved videos shrink by about 63–82%,
  never while Jellyfin is transcoding, and Jellyfin keeps your watched state.
- **Retention**: keep the latest few, delete after a number of days, or after
  watching. You see the list first, and keep-forever files are never deleted.
- **Import who you follow on Twitch**, using a one-time code. It reads only your
  follows, and only ever adds subscriptions.

### Changed

- The first start applies two new database migrations. Back up first, as usual.
- `client_secret` values and `auth-token` cookies are now redacted from logs.
- Settings export and import can carry Twitch settings, rules and subscriptions.

### Upgrading

Nothing changes unless you turn this on: without `COMPOSE_PROFILES=twitch` the
default services stay `helprr`, `helprr-db` and `helprr-redis`. Saving Twitch's
data needs the new `helprr-twitch-worker` image, and re-encoding needs `/dev/dri`.

## [1.9.0] - 2026-10-30

### Added

- **Search every indexer from Helprr**: a Search tab on the Prowlarr page, with
  category chips, sorting and cancel, and a Grab button that sends a release to
  Prowlarr's own download client after a confirmation. Needs Prowlarr manage
  access. Only the Search button searches, so tapping a category or coming back
  to the tab does not spend tracker quota. Sonarr and Radarr don't track what is
  grabbed here.
- **Indexer detail sheet**: tap an indexer for why it is blocked and until when,
  its numbers for the last 7 days, its recent activity and categories, and Test,
  on/off and Delete. A link can open it directly, and the back gesture closes it.
- **Quick edit in the sheet**: priority, app profile and tags, shown by name.
  Each change saves on its own. Without manage access they are shown as text.
- **Apps tab**: the apps Prowlarr syncs to, with Test and Test All, and a warning
  when an arr connected to Helprr may have no Prowlarr app.
- **Push notifications for Prowlarr's health**: subscribers to health warnings
  get these with no new setting, and the notification opens the Prowlarr page.
  In Settings the event is still listed under Sonarr/Radarr.

### Security

- The logger now hides `passkey`, `authkey`, `torrent_pass` and `rsskey` values,
  as it already did API keys. Search text is left out of request logs, because
  it can be a pasted link with a key in it.
- Release links can carry tracker passkeys, so they never reach the browser: a
  search returns a temporary token for each result, and the real reference stays
  on the server, readable only by the user who searched.

### Fixed

- Global search over Prowlarr history matched only on event type, because it read
  fields Prowlarr does not return. It now matches the search text and the indexer
  name, and lists indexers first, linking to their sheet.
- Changing an indexer that was deleted elsewhere now says so instead of showing a
  generic error.

## [1.8.0] - 2026-10-30

### Security

- **Prowlarr credentials no longer reach the browser.** Anyone with Prowlarr
  view access (not only admins) could read indexer credentials in two
  responses. The indexer list included each indexer's settings, and Prowlarr
  masks only the fields it marks as secret, so a definition keeping its API key
  in an ordinary field came back in clear. History records quoted the URLs
  Prowlarr called, with API keys and passkeys in them. The indexer list now
  sends only what the pages use. History, Test All results, health messages and
  logged Prowlarr errors keep only each URL's host and drop magnet links, so the
  URL in the History drawer now opens the indexer's site. Log lines written
  before this release are not changed.
- Removed the add-indexer API routes left over from an abandoned screen
  (`GET /api/prowlarr/schema`, `POST /api/prowlarr/indexers`). Nothing used them.

### Added

- **Turn an indexer on or off from Helprr**: a switch on each row of the
  Prowlarr page, and Enable/Disable in its long-press menu. Needs Prowlarr
  manage access. The row changes at once and goes back with a message if
  Prowlarr refuses.
- **Prowlarr health warnings** on the Prowlarr page: failing indexers, apps that
  fail to sync, a proxy that is down, errors first, with a Learn more link.
  Nothing is shown when all is well.
- **Host charts** on the Prowlarr Stats tab: queries and grabs per calling host.

### Fixed

- Every row in the Prowlarr Stats charts and the Insights top-indexers card now
  has its label; a chart with few rows could drop one.

### Changed

- The Docker image is built on Node 24.22.1, and the release workflows use the
  current versions of their GitHub Actions.

## [1.7.0] - 2026-10-30

### Security

- **Settings import no longer moves stored secrets to a new address.**
  Importing a settings file that named an existing connection with a different
  URL kept that connection's API key, custom headers and tokens, so an admin
  importing a tampered file would have sent them to the new address (editing a
  connection already refused this). A URL change now needs a fresh API key or
  password in the file; otherwise that connection is skipped with a warning
  naming it. Same-URL imports keep omitted secrets as before.
- Cancelling a manual download that Helprr had added to qBittorrent reported,
  and audited, its torrent as removed on qBittorrent's acknowledgement alone.
  It now checks the torrent is gone, as the torrent page does, and says so
  when it is not.
- A Jellyfin account with Live TV switched off, linked to a Helprr member,
  could still list Live TV channels in Helprr and play them: Jellyfin enforces
  that policy only on its own Live TV routes called with the user's own token,
  and Helprr listed channels with the admin API key. Helprr now reads each
  member's Jellyfin policy (administrator, or Live TV access allowed) and
  treats a failed read as no access. Without access, the Live TV page says Live
  TV is not enabled for the account, Jellyfin search leaves channels out, and
  the media and image proxies and playback refuse channels, programmes and
  recordings.
- A response fetched for a session that had just ended (a poster, a read-only
  API answer or a page refresh) could finish after sign-in had cleared the
  browser's per-user caches and write the old session's data back into them.
  The service worker now drops any such write, and the page waits briefly for
  the worker before it clears the caches itself.
- API responses that set no caching policy are now sent with
  `Cache-Control: private, no-store`, errors included. Nothing was cacheable in
  practice; this is a safe default.
- Every list route bounds its page, page size, offset and limit: a value that
  is not a number falls back to the route's default, and one out of range is
  clamped. Before, some values answered with a server error or were passed
  unbounded to Sonarr, Radarr, Lidarr, Prowlarr, Seerr, AniList or TMDB.
- `next` was updated to 16.4.2 for three advisories (an image-optimizer RCE
  through `sharp` on glibc Linux, a Server Actions denial of service, and an
  RCE in `use cache` functions). Helprr was not exposed: it already pins the
  fixed `sharp`, runs on Alpine (musl), and uses neither Server Actions nor
  `use cache`.
- `dompurify` was updated to 3.4.17 and `zod` pinned to 4.6.7 for new
  advisories. Helprr was not exposed: it calls DOMPurify with its default
  options only, and `zod` only validates the service worker's build settings.
- `follow-redirects` (used through `axios`) was updated to 1.16.1 for two
  advisories about credential headers kept across cross-origin redirects.

### Added

- **Send a torrent to Sonarr or Radarr.** Add Torrent can hand a magnet link or
  `.torrent` file to Sonarr or Radarr for one movie or series, instead of
  adding it to qBittorrent only:
  - Pick the movie or series (and the instance when there are several). A
    title that is not in the library yet is added with its searches off, using
    the quality profile, root folder and tags you choose.
  - **Check** shows how Sonarr/Radarr read the release (quality, year,
    episodes), what they will do, the download client, and any problem in
    their own words. **Send** is offered only for exactly what was checked.
    When the title is unmonitored, or several download clients could take the
    download, the form asks you to choose.
  - Sonarr/Radarr then own the download, the import and the rename. A
    `.torrent` file is fetched once by Sonarr/Radarr from a two-minute link,
    so Helprr needs an address they can reach (`ARR_CALLBACK_ORIGIN`, or
    `APP_ORIGIN`); magnet links need neither.
  - **Torrents → Linked downloads** follows each one through Sonarr/Radarr's
    queue until the import, with In progress, Needs attention and History
    tabs and a progress figure while it downloads. A download counts as
    imported only once the title has a file it did not have before. Each
    download's page shows where it stopped, what went wrong in
    Sonarr/Radarr's words, who sent it, and its history, with **Cancel
    download**, **Unlink**, **Send again** and **Open movie/series**.
  - Cancel removes the download from Sonarr/Radarr's queue and never starts a
    search for another release. It can also delete the torrent and its data,
    blocklist the release, and remove a title the download added while that
    title still has no files, each only with the matching permission.
  - **Choose files before download (advanced)** adds the torrent stopped so you
    can pick its files first. When they finish, Sonarr/Radarr say what each
    chosen file is; Helprr imports them on its own only when every chosen
    video maps cleanly, and otherwise **Map files** lets you decide per file
    (Import or Leave it, and which episodes), check the result with
    Sonarr/Radarr, and import. Only the chosen files are ever scanned or
    imported, and they are copied (hardlinked where possible) so the torrent
    keeps seeding.
  - Sending needs the add-torrent, manage-activity and add-movie or add-series
    permissions; choosing files also needs the manage and delete torrent
    permissions. Every title added, release sent and removal is recorded in
    the operation audit.
- A download whose added title is gone (removed by a cancel, by a failed
  send, or in Sonarr/Radarr) says so instead of "Added to the library by this
  download", and no longer links to it. On the manual import page, unticking a
  file explains that it stays in the download folder and can't be imported
  from Helprr later.
- **Rate titles.** The Watch overlay, its tiles' popover and a title's detail
  page have a Rate control: thumbs down, thumbs up, or "Love this!". The latest
  rating wins, choosing it again clears it, and nothing is written to
  Jellyfin. Ratings feed the recommendations: a like or love raises the
  title's genres (a love counts twice), and clearing a thumbs-down lets the
  title back in unless Not interested still hides it.
- **Recommendations learn from requests**, and from a newly linked account
  straight away. A Seerr request made through Helprr counts as interest in
  that title's genres, once per title. Linking a Jellyfin account, an admin
  changing a user's Jellyfin user, or a settings import that changes AniList
  links rebuilds that user's recommendations the next time they are read (or
  within 30 minutes) instead of up to six hours later.
- **Activity's Queue tab loads more.** It showed only the first 50 downloads
  of each instance. The list now says how many are loaded ("50 of 1,500 queue
  items loaded") with a **Load more** button, and the Failed tab checks every
  instance's whole queue for downloads waiting on an import.
- **Activity import** can import files whose names Sonarr/Radarr could not
  re-check against the chosen movie or series (Import used to stay disabled);
  each such file says it will be imported as scanned. Each file has a checkbox,
  so a sample, an extra or a file you want to keep seeding can be left in the
  download; the button counts the files it will import.
- **Subtitle appearance in Settings → Preferences.** Size, font, edge,
  background, colour and position can be set without a title open, with a
  preview that matches the player. They apply to text subtitles (SRT, WebVTT)
  on this device; ASS/SSA subtitles keep their own styling.
- When a stream cannot be reached, the player stops after the first attempt
  (about 40 seconds instead of about 80) with "The stream couldn't be reached"
  and a **Retry** button, which starts again from the same position with the
  same tracks and version. Other playback errors also offer Retry.
- Play all and Shuffle all say when they stop at their 500-title limit
  ("Queued 500 of 507 titles").
- Discover offers **Add to <instance>** (or **Add to another** with several)
  when another Radarr or Sonarr instance does not have the title yet.
- On the Requests page, "Open in Helprr" opens a title that is not in the
  library yet on its Discover page; Helprr's own pending-approval rows offer it
  in their long-press menu too.
- **Settings → Service status** shows administrators whether background polling
  is running, when its last cycle finished, and any job that is failing or has
  been running for more than five minutes.
- Cleanup History names who ran each cleanup: the signed-in user, or
  `system:cleanup-scheduler` for an automatic run. Every torrent deletion and
  queue removal a cleaner attempts is now recorded in the operation audit,
  marked successful only once the item is confirmed gone, and audit entries
  show the request id.
- Saving cleaner settings that turn on automatic deletion asks for confirmation
  first, says what the cleaner will delete and how often, and recommends a dry
  run when none is on record. A settings import that would turn on automatic
  deletion asks the same, once for each cleaner.
- When part of a settings import could not be put into effect (for example
  restarting polling or clearing the image cache), the Backup page now lists
  what failed with **Retry** and **Dismiss**, instead of only logging it.
- `scripts/update.sh` takes a validated backup, then pulls and restarts only the
  Helprr container, waits for it to become healthy and checks `/api/ready`. It
  stops before pulling anything if the backup fails. It ships as a release
  asset.
- `scripts/backup.sh --keep N` keeps the newest N of its own backups (default
  10; `0` keeps every backup). The README explains how to keep a copy off the
  host.
- The README has a Privacy section listing every outbound request Helprr makes
  (it has no telemetry), and a Requirements note: Docker Compose 2.18 or newer
  on a supported Docker Engine, and the latest two major iOS versions for the
  iPhone app.

### Changed

- **Interactive search opens its own page** instead of a bottom drawer, for
  movies, series seasons, episodes and music albums, so a swipe or a stray tap
  can no longer dismiss it. It searches as soon as it opens, has **Search
  again**, keeps its filters and sort pinned while the results scroll, and
  shows a failure on the page with **Try again**. Going back to the title and
  returning within five minutes shows the same results without asking every
  indexer again; a grab starts a fresh search next time.
- **Back returns to the page you came from** on series, season and episode
  pages, torrent files, Excluded titles and Scheduled alerts, instead of always
  opening the parent list. A page opened from a link with nothing before it
  still goes to its parent.
- **A fresh visit starts at the top.** Opening a page from the navigation no
  longer jumps to where an earlier visit was left; Back, Forward and reload
  still restore the position. Calendar opens on today on a fresh visit, and
  Back restores the picked day, period and scroll position.
- The bundled Redis moves from `redis:7-alpine` to `redis:8-alpine`, because
  the Redis 7 image is built on an Alpine release that reaches end of life on
  2026-11-01. Existing installs move it once by hand (see the README's
  Updating section).
- The Docker image is built on an exact Node 24 version pinned by digest, and
  the Prisma CLI no longer reports usage when the container starts.
- `/api/ready` answers `stopping` (HTTP 503) as soon as a graceful shutdown
  begins, instead of reporting ready while the app drains.
- `backup.sh` now deletes all but its newest 10 backups after each successful
  run unless given `--keep`.
- Jellyfin's own playback reports are now the only thing that saves a resume
  position, so Jellyfin's resume and played thresholds apply. Helprr used to
  save the position a second time with the admin key every 10 seconds.
- Select lists open below or above their field, fit the room there and scroll
  inside, instead of covering the screen. Menus, select lists and popovers in
  the installed iPhone app stay clear of the status bar and home indicator,
  and a long-press menu opened near the bottom edge moves up above it.
- The installed version on Settings → Status reads `1.7.0` rather than the
  Docker tag `v1.7.0`.

### Fixed

- **Push after a VAPID key rotation.** A device whose subscription used the
  old key kept showing as subscribed (and healthy on the Devices page) while
  nothing arrived. Opening Helprr on that device now replaces the subscription
  itself when notification permission is granted, keeping the device's
  per-event preferences and name, or asks you to turn notifications on again
  in one tap. The Devices page shows a device whose pushes fail, with what to
  do. An old-key subscription is no longer registered again, and a browser
  whose push support never answers no longer leaves the Enable button
  spinning.
- **Player:**
  - Keys pressed inside a dialog, or in a dialog's menu or select list, no
    longer also control playback.
  - A seek in a progressive (non-HLS) audio transcode no longer skips to the
    next track, the clock shows the real position after it, and a seek while
    paused stays paused.
  - After "Playback did not start", a late error or pause no longer replaces
    the message, and progress stops being reported for the released session.
  - Next and Previous tell Jellyfin the outgoing title stopped, at its
    position, so it no longer stays listed as playing and its played state is
    recorded. A Play whose queue cannot load stops the title it replaces.
  - Play all and Shuffle all queue at most 500 titles (a large set queued
    600), and on a library without a collection type queue each title once
    rather than folders and their contents.
  - A browser that refuses local storage (some private modes) gets its own
    Jellyfin playback device id instead of one shared by every such browser.
- **Installed app and offline:**
  - Coming back online, for example when Wi-Fi hands over to mobile data, no
    longer reloads the app, which closed the player and dropped unsaved forms.
  - After a deploy, a new version waited until the iPhone app (or a Safari tab)
    was force-quit, and every navigation became a full reload meanwhile. The
    service worker no longer uses navigation preload, so updates take over by
    themselves.
  - A cached page whose security nonce does not match its scripts, which left
    Safari stuck on "Loading...", is never served or cached.
- **Navigation and scroll:**
  - Discover: Back returns to a results grid opened by a pill (such as
    Trending) instead of the home carousels.
  - Calendar month view keeps the tapped day and its panel's position after
    opening a title and going Back.
  - Changing a filter in an Activity link view keeps the list where it is, and
    a link's tab (for example from a notification) no longer replaces the saved
    tab on a later plain visit.
  - After "View all" from the dashboard, Discover scrolls the selected sort
    chip into view.
- **Menus:** pressing inside a dialog no longer opens the long-press menu of
  the item behind it, and For You recommendation cards open their action menu
  again (Not interested was unreachable there).
- **Accessibility:**
  - Repeat buttons say their mode ("Repeat: off/all/one"), and the audio
    player's controls are named.
  - The scheduled-alert dialog announces which alert type and release types
    are chosen.
  - The dashboard has a page heading, the collapsed sidebar's links and
    buttons have names, and unknown addresses show Helprr's own 404 page.
  - Red warning and error text, the destructive badge and delete buttons in
    light glass reach AA contrast in every theme, and so does Jellyfin's
    "Restart needed" badge in the light theme.
  - The Random view has a single page heading.
- **Images:** Calendar and search-palette artwork goes through Helprr's image
  proxy, so it loads where the browser cannot reach Sonarr, Radarr or Lidarr.
  An image that fails to load shows a neutral tile or is hidden, never the
  browser's broken-image icon.
- **Cleanup:**
  - A torrent re-added with the same hash no longer inherits the old copy's
    strikes. Strikes counted before this update start again once.
  - A failed strike clear or prune after a removal no longer reports the
    removal as failed or skips its Cleanup History entry.
  - **Next** on the Cleanup dashboard pages through more than 30 active strikes
    instead of jumping back to page 1.
  - A torrent deleted from the list is audited as done only once qBittorrent
    no longer lists it; deleting one that is already gone answers "That
    torrent is no longer in qBittorrent." A failed delete in the operation
    audit reads "files/data were to be deleted".
- **Settings import:**
  - A large but valid backup could fail with a server error because the import
    ran past the database's five-second transaction limit. It now imports in
    batches within one transaction.
  - An import of UI preferences alone no longer sends notification device
    rules from a browser without a push subscription.
- **Library and instances:**
  - A newly added instance shows in the combined library at once.
  - One slow instance costs one timeout instead of two, and when every
    instance fails the list reports an error instead of an empty library.
  - Series, movie and music pages read Windows media paths (`C:\Media\…`)
    correctly, and saving without changing the root folder sends the stored
    path unchanged.
  - Specials (season 0) link to their episode from the Activity queue and
    from notifications, and an older notification opens its own instance.
  - On an artist's Files page, a file row's Interactive search looks for that
    row's album.
  - An AniList id AniList does not know answers "not found" rather than an
    error, and a missing rate-limit header no longer starts a false cooldown.
  - Anime Explore: a year range with Seasonal sort lists the current season's
    anime from those years, and a range given high to low means the same
    years.
- **Recommendations:** a title just hidden with Not interested or a dislike
  could come back for up to 15 minutes.
- **Pages a member cannot use:** Activity, Calendar, Insights and the
  operation audit show the not-found page instead of failing requests; the
  dashboard's Overview tiles link only to pages the user may open; the
  Jellyfin overview no longer polls sessions for members who cannot see them;
  and Requests shows its counts and Users tab only to approvers. The API
  already refused these requests.
- **Torrents:** a torrent still fetching its metadata shows its size as "—"
  instead of "NaN undefined" or "0 B".
- **Dashboard:** the Service Health widget added on a phone fills the width and
  shows every service.
- Sticky table headers on Movies, Series, Music and Torrents stick, below the
  real toolbar height.
- When refreshing a series' episodes fails, the last loaded list stays with a
  notice and Retry.
- The Seerr request dialog fills **Request As** when your Seerr account loads
  after the service data, and the Logs date picker opens on the applied range.
- Anime Relations cards no longer overlap their relation and format labels;
  the Recommendations feed's Not interested button clears the iPhone's home
  indicator; "No pending requests" says "in Seerr" under Helprr's own pending
  approvals.
- An interrupted page transition (a quick Back) is no longer logged as a
  server error, and Calendar no longer logs a ResizeObserver warning on every
  visit.

## [1.6.3] - 2026-10-17

### Security

- Several read routes needed only a signed-in session, so a member whose
  feature an admin had turned off could still read it by calling the route:
  Sonarr and Radarr credits, the Sonarr, Radarr and Lidarr lookups, quality
  definitions, languages, quality and metadata profiles, tag lists, dashboard
  layouts, and the Anime and Discover detail routes. Each now requires the
  feature's capability (or one of the capabilities of the pages that use it),
  the Anime and Discover pages check it too, and the For You and Anime carousel
  widgets declare the capability they need.
- Discover sections carry your library state but were marked publicly
  cacheable and kept in a shared server cache, so a browser cache shared by two
  accounts or a proxy could hand one account's response to another, and a newly
  added title kept showing as missing for up to five minutes. They are now
  private to the session, and only the TMDB catalog is cached.
- The Discover collection page fetched Helprr's own API at an address built
  from forwarded request headers, sending the visitor's session cookie with it,
  and the AniList sign-in built its redirects from the same headers. Both now
  use `APP_ORIGIN` or the server itself, never request headers.
- A saved API key or custom header value was reused whatever URL the
  connection was changed to, so managing instances was enough to send a key to
  another address. A saved secret is now used only with the URL it was saved
  for, and a `Host` custom header is not accepted. Service connections also no
  longer follow a redirect to another host with their API key, custom headers,
  or sign-in body.
- Push subscriptions are accepted only for the browsers' push services, checked
  when subscribing and again before every send.
- An import started from the Activity page could name any file the *arr could
  reach. It is now limited to the files of that download and recorded in the
  operation audit. Renaming files checks that every file belongs to the title.
- A single-torrent action accepted `all` or a list of hashes, which
  qBittorrent reads as many torrents, a delete included. It now takes exactly
  one torrent. The media proxy decodes a path once and checks it again after
  building the upstream address, and several routes validate ids before using
  them.
- Revoking this device's session from **Settings → Sessions** now clears this
  browser the way signing out does. When a session ends any other way (it
  expires, or is revoked from another device), the sign-in page clears what it
  left in the browser (page copies that include the account's name and role,
  saved lists, posters) as soon as it opens, rather than at the next sign-in.
- A local password hash made with an older cost setting is upgraded at the
  next successful sign-in. Startup now warns when the PostgreSQL or Redis
  password is shorter than 16 characters.

### Fixed

- After connecting an AniList account, the result (connected, or why it
  failed) was never shown: the sign-in returned to the Settings menu rather than
  to Settings → Instances, where the AniList card reports it.
- In Firefox, the second line of a two-line subtitle sat on the seek bar while
  the player controls showed.
- Player: "Add to queue" on a series, season, or album queues what it holds,
  and an item queued while a Play is still being expanded is kept. A seek or a
  media error while the next title is starting no longer disturbs that start,
  and a seek no longer moves the title being left. When the next title fails
  to start, Jellyfin is told the previous one stopped, at its real position,
  instead of showing it as still playing, and the play button shows Play rather
  than Pause. An expanded music player stays expanded from track to track.
- A cleanup removal whose Cleanup History entry could not be written was
  reported as failed although the download had been removed.
- A delete dialog that was closed after a failed delete kept "Also delete
  files" ticked for the next attempt. A restored search survives a reload.
- In Settings, a service rejecting a connection's key no longer sends you to
  the sign-in page as if your session had expired.
- Descriptions are sanitised in the browser only, so the server no longer
  loads a DOM library to do it.

### Changed

- Deleting a movie or series from its own page no longer always deletes its
  files. Like the library lists, the confirmation offers "Also delete all files
  from disk", off by default.
- Editing a saved connection's URL now says straight away that its API key (or
  password, or header values) has to be entered again.
- The cleanup permission is now labelled "Manage cleanup rules & run cleanups
  (deletes downloads and files)", which is what it already allowed.
- The release runbook makes a security review of each release's changes a
  required step.

## [1.6.2] - 2026-10-09

### Security

- Three Jellyfin routes put an id from the request into the path of a call
  Helprr makes to Jellyfin with its own API key, without checking the id's
  shape. A signed-in member could craft one that sent the call to a different
  Jellyfin endpoint: marking an item unwatched could become deleting a library
  item, and reading playback history could become reading other server data,
  Jellyfin's API keys included. Starting or stopping a scheduled task had the
  same flaw for accounts allowed to control the server. Each value is now
  checked before it is used, and Helprr refuses to send Jellyfin a request whose
  path could be read as another one. Update promptly if anyone you do not fully
  trust can sign in. Helprr has no dedicated record of this flaw being used.
  Retained request logs may show it but cannot rule it out; if you are unsure,
  replace the Jellyfin API key afterwards.
- The media proxy's path check missed an encoded `..`, so a member could request
  Jellyfin paths outside the playback allowlist. Those requests carry the
  member's own Jellyfin token, so they reached only what Jellyfin already lets
  that member read.
- A member could end another member's idle playback session by sending its
  device id. Only the session's owner can now.
- Starting playback returned Jellyfin's media source as received, which carried
  the member's own Jellyfin access token inside a URL and, for a remote source,
  its provider's address and request headers. The playback response now limits
  the negotiated media source to the fields the player uses, and it and the item
  detail response leave out item, stream, and chapter-image paths and a media
  source's address and request headers. The token was only ever sent to the
  member it belongs to.
- `next` was updated to 16.3.8 for a request-forgery advisory in image
  optimization (CVE-2026-94483). `npm audit --omit=dev` reports no known
  advisories at release.

### Fixed

- The "Search Discover" shortcut and the share screen's "Search Discover for …"
  link opened Discover with an empty search box. They now search for the text. A
  search link opens its own view like other Discover links, so nothing done
  there changes your saved Discover filters.
- Discover emptied its search box when you moved between a link's view and the
  plain page.
- A Live TV channel was shown with a seek bar, a position, and a time remaining
  that meant nothing. The player, the mini player, and the now-playing bar show
  a LIVE indicator instead, and the ten-second skip controls are not offered.
  Previous now goes from a live channel to the title queued before it.
- On iPhone and iPad, styled (ASS/SSA) subtitles were burned into the picture by
  a server transcode. They are drawn in the browser, as on desktop. In any
  browser, a stream that was slow to start could be switched to burned-in
  subtitles needlessly, and the browser's own subtitles could then be drawn on
  top of the burned-in ones.
- When a newly picked title failed to start, the previous title's position and
  length stayed on the player under the error, Play could resume the previous
  title, and closing the player could save its resume point in the wrong place.
- Pressing Previous straight after Next, before the next title had loaded,
  rewound the outgoing title and then switched anyway. It now goes back.
- On an install opened over plain `http://` rather than HTTPS or localhost, every
  browser shared one Jellyfin playback device, so two people watching at once
  shared a session, and Add rule on Settings → Downloads did nothing.
- A browser closing its connection in the middle of a response could stop the
  server process. It is now logged and ignored.

### Changed

- The README and the architecture, compatibility, and release notes were
  corrected where they had drifted from the code. Most visibly: deleting from a
  movie or series page always deletes its files (only the library lists and the
  artist and album pages offer the choice), and the 30-second shutdown drain is
  a wait, not a guarantee, for a cleanup cycle still running.

## [1.6.1] - 2026-10-08

### Fixed

- Chrome and other Chromium browsers, on desktop and Android, drew text
  subtitles (SRT, WebVTT) through the seek bar while the player controls were
  showing. The subtitle now sits just above the controls, or above an open
  panel, as it already did in Safari.
- A single tap on the player's seek bar in Safari on iPhone and iPad did not
  seek: the time preview stayed on screen and the next touch jumped to the
  earlier tap's position. A tap now seeks straight to where it lands.
- Skip Intro and Next episode covered the playback speed, quality, and subtitle
  delay controls of an open player panel. They hide while a panel is open.

## [1.6.0] - 2026-10-07

### Added

- Activity lists downloads that Sonarr or Radarr track but could not match to a
  series or movie, such as a torrent added by hand into the arr's category. Each
  shows the arr's reason and an Import button, counts in the Activity badge, and
  raises "Manual Import Required" when it is waiting on an import. The first poll
  after updating announces any such download already in the queue once.
- The Activity import page takes the series or movie from each scanned file when
  the download carries none, and offers "Choose series" or "Choose movie" when
  the arr cannot match the files either. Import stays disabled until every file
  has one.
- qBittorrent settings, a torrent's own settings, Rename, and bulk Set Speed
  Limits each open on a full page instead of a drawer, so the iPhone keyboard no
  longer pushes the form off screen. A torrent's limits and options show
  read-only in its detail drawer, and the bulk page shows the limit the selected
  torrents share, or "Mixed".
- The season page has per-episode Automatic and Interactive search.
- Every filtered list names its active filters as removable chips, with a dot on
  the filter button and Clear all. Instance menus say which app an instance
  belongs to.
- Recommendations shows how many titles are excluded and links to a new Excluded
  titles page, where a title hidden with Not interested or a dislike can be
  shown again.
- Discover and Anime Explore say what a sort preset leaves out: the vote floor
  behind Highly Rated and Most Loved, "not out yet" for Upcoming, and the season
  behind Seasonal.
- Torrents has a Layout setting: Automatic (a table on wide screens, cards on
  phones), Cards, or Table.

### Changed

- Import-confirmed removals in the Download Cleaner are stricter (see Fixed).
  A pack the arr never fully imports now stays in qBittorrent until it is
  imported or removed by hand. A download no arr grabbed is never removed by
  these rules. While one configured arr cannot be read, these removals pause and
  the affected torrents are reported as skipped. Plain ratio and seed-time rules
  are unchanged.
- Links into Discover, Anime Explore, Anime Library, and Activity (a studio
  chip, "View all", a notification) open a temporary view and no longer
  overwrite saved filters.
- Manually imported downloads leave the Activity queue on their own. Queue items
  that need an import say why and offer Import.
- Detail pages use the full width on desktop, and edit forms sit in a centred
  column. Small controls get a 44px tap area on phones without moving.
- Prowlarr's Delete indexer and Jellyfin's Restart and Shut down moved into
  menus, away from one-tap reach.

### Fixed

- The Download Cleaner removed a torrent, with its files, that Sonarr had only
  partly imported. A single import event for the torrent counted as imported, so
  a season pack with one episode imported and nine held for manual import was
  deleted. A torrent now counts as imported only when no arr queue still lists
  it, every arr that grabbed it has an import as the newest event for each
  episode or movie, and every configured arr's queue and history could be read
  to the end.
- A malformed arr queue response, or a page shorter than the arr's reported
  total, counts as an unreadable queue instead of an empty one. The queue
  cleaner already stops its cycle on an unreadable queue.
- Activity's Sources filter no longer sticks on the app named in a notification
  link.
- Automatic searches no longer report "started" when the arr rejected them.
- Manual imports from Activity carry the release group, indexer flags, and
  release type, so imported files keep their release group.
- After switching alternative speed limits, the torrent settings show the limits
  now in force.
- Long release names stay inside dialogs and drawers. Dialogs and sheets cap
  their height and scroll, and save bars, the bulk bar, and toasts sit above the
  tab bar and the home indicator.
- On small phones the Monitor drawer keeps Apply and Cancel visible, Calendar
  opens with today in view, the Activity queue detail drawer scrolls, and long
  text no longer squeezes or spills at 344px.
- The Recommendations Feed card no longer runs under the bottom tab bar or the
  now-playing bar, which hid Share and Not interested.
- The phone More menu no longer puts its first row under the status bar when the
  navigation is at the bottom, and fits sixteen entries on an 874pt-tall phone
  instead of hiding Settings behind a scroll.
- The dashboard Edit button no longer sits on top of the mini video player.
- Rails start at the page edge instead of flush against the screen, and text on
  tinted pills and banners is readable in the light theme.

### Security

- Production dependencies were updated to patched releases: `next` 16.3.6,
  `axios` 1.20.0, `undici` 7.29.1, `sharp` 0.35.5, `source-map-js` 1.2.2, and the
  pinned `brace-expansion` 1, 2, and 5 lines. `npm audit --omit=dev` reports no
  known advisories at release.

## [1.5.1] - 2026-09-17

### Fixed

- Paging one Watch carousel moved another. Each row's scroll offset was stored
  under its link or, for a row without one, its title, so two rows that resolved
  to the same key shared a single position.
- Cards stayed blank when paging a carousel past its first page. The rows mount
  only the cards near the viewport, and that decision read `scrollLeft`, which
  does not change when the arrows translate the track with a transform. Visibility
  is now measured against the viewport itself and keeps refreshing while the track
  is still moving.
- Episodes and seasons in the cinematic carousels showed their own still instead
  of the show's artwork, unlike Continue Watching and Next Up.
- Album and artist covers were missing from the phone detail screen. Music items
  were given the 16:9 backdrop frame used for video, which they have no image
  for; they now use a square frame that shows the whole cover, and the autoplay
  preview is left to video.

## [1.5.0] - 2026-09-13

### Added

- A new **Watch** section plays a Jellyfin library inside Helprr instead of
  handing off to another app. Movies, episodes, and music play in-app with direct
  play, remux, or server-side HLS transcode chosen from a real browser capability
  profile.
- The player carries the controls a long watch actually needs: audio and
  subtitle track selection before and during playback, ASS/SSA rendering through
  the same libass worker jellyfin-web uses, burned-in PGS bitmaps, trickplay
  thumbnail previews while scrubbing, chapter markers, playback rate, and resume
  from where the last device stopped.
- Watch home leads with a billboard and shaped rails: continue watching, next up,
  recently added, per-library rows, and Helprr recommendations. Hovering a card
  on a wide screen expands it in place with a muted preview.
- Watch also has New & Popular with a Coming Soon agenda drawn from the Sonarr,
  Radarr, and Lidarr calendars, a search wall across every item type, My List,
  Browse, a Live TV channel guide, collection hubs, and Top 10 rows.
- Detail pages show a multi-provider rating strip (IMDb, TMDb, Metacritic, Rotten
  Tomatoes, Trakt) sourced from the *arr instance that owns the title, the exact
  media file and its audio/subtitle streams, and whether the title is already
  downloading.
- Movie and series pages gain a **Play in Helprr** action when the title exists in
  the Jellyfin library.
- **Settings → Appearance → Watch** adds a Cinematic mode toggle for the
  streaming-service layout and an Autoplay previews toggle, since previews can
  make the server transcode.
- Minimizing the player keeps audio going in a now-playing bar, so browsing the
  library does not stop playback.
- Each member watches as themselves. Playback now runs on the member's own
  Jellyfin account, so Jellyfin's dashboard shows who is watching, the position
  bar tracks live, and Playback Reporting attributes the session. Signing in with
  Jellyfin connects the account automatically; **Settings → Account** adds a
  connect option for members who use a Helprr password.
- Trying to watch without a connected Jellyfin account shows a sign-in panel over
  the player rather than an error, and playback starts as soon as it succeeds.
- **Settings → Users** marks members who are linked to a Jellyfin account but
  have not connected it yet, so it is clear who still cannot watch.
- Live TV playback and chapter markers ship without feature-flow testing: the
  reference server has no tuner and no item reached during testing carried
  chapters. Both degrade to an absent control rather than an error.
- Helprr connects to Jellyfin 12. The client uses the documented `/UserViews`,
  `/Items`, `/Items/Latest`, and `/Items/{itemId}` routes with an explicit user
  id, and authenticates with the standard `Authorization: MediaBrowser` header,
  so it works on a server that has legacy authorization disabled. Jellyfin
  10.11 remains qualified.
- Detail pages describe what a title actually is — Dolby Vision, HDR, Atmos,
  resolution, and subtitle availability read from the real media file — instead
  of a fixed "HD CC" label.

### Changed

- Navigating inside the app replaces the page immediately with a loading view in
  the already-loaded shell, and the navigation controls stay usable while the
  route downloads. Same-page filter, query-string, and hash changes keep the
  current controls.
- Helprr asks for less mobile data. Recent dashboard data is reused for up to 30
  seconds, unobserved widget requests are cancelled on leaving a page, Watch
  genre rows wait until they approach the viewport, logs load 200 entries before
  the existing 1,000-entry expansion, and media download summaries poll every 60
  seconds when idle instead of continuously.
- The installed app precaches far less on first load. The optional libass
  subtitle engines (about 7.7 MB) are fetched on demand during playback rather
  than up front, which cut precached bytes by roughly 86%. The offline fallback
  and authenticated API cache rules are unchanged.
- Watch rails are windowed, player chrome loads lazily, artwork is requested at
  the size it is displayed at, and the torrents view reads incremental deltas, so
  navigation stays responsive on a phone.

### Fixed

- Watching in Helprr was attributed to nobody in Jellyfin. The session showed no
  user, its live position never advanced because Jellyfin rejected every progress
  report, and playback analytics had nothing to record against. Resume points and
  watched state were always correct; only attribution was missing.
- A Jellyfin token revoked while a transcode was playing left the player stalled
  on a frozen frame indefinitely, because HLS segment failures are handled inside
  hls.js and its retry for network errors is unbounded. Playback now stops and
  offers reconnection.
- Interactive search and grab wait up to 300 seconds for Radarr, Sonarr, and
  Lidarr indexer queries instead of aborting at the default 30-second HTTP
  timeout.
- Scroll position is restored across the whole application. Navigation used to
  hide the outgoing page, which collapsed its height and overwrote the saved
  position with zero, so returning to a long list started at the top. Scroll
  ownership now lives in one controller in the app shell, restores nested
  scrollers as content arrives, yields to a real scroll gesture, and rebuilds
  infinite-scroll depth after the payload cache expires.
- The anime library returned to the wrong tab, and its offset was lost because
  restoring the tab was treated as a view switch.
- An installed iOS app in standalone mode lost its scroll position on back,
  because it commits the destination route before delivering the popstate for
  it. Safari on the same device was unaffected.
- The PWA's offline page never worked. `/offline.html` was missing from the
  public route allowlist, so the service worker precached the login redirect
  under that key, and its Retry button was inert under the production CSP.
- The installed app could not rotate, and its icon was letterboxed on the home
  screen.
- Edge-anchored sheets, drawers, and the queue panel could sit under a phone's
  home indicator and notch.
- Sharing a link into Helprr from another app sent it to the host that was
  asked for rather than the container's bind address.

### Security

- The browser never receives a Jellyfin API key. Catalog reads, `PlaybackInfo`,
  and every stream, subtitle, attachment, and font byte pass through
  capability-checked Helprr routes.
- The media proxy forwards only allowlisted playback paths, resolves each request
  to an item and applies the same per-item access check as the image proxy,
  strips caller-supplied `api_key`/token query parameters, refuses upstream
  redirects, and rewrites HLS playlists onto Helprr URLs.
- Playback uses a per-browser device id so one Helprr user cannot take over
  another's Jellyfin session.
- Playback no longer runs on the Jellyfin admin API key. It uses the member's own
  access token, and refuses to play rather than quietly falling back to the admin
  key, so a session can never be more privileged than the member driving it. The
  media proxy is signed the same way, which means Jellyfin also enforces that
  member's own library permissions on the streamed bytes.
- Member Jellyfin access tokens are encrypted at rest (AES-256-GCM). A token that
  cannot be decrypted after a secret rotation is treated as absent and the member
  is asked to reconnect. Tokens are never included in any API response.
- Connecting a Jellyfin account only ever connects the account already linked to
  that profile; valid credentials for a different Jellyfin user are refused, so a
  member cannot watch or record history as somebody else. The connect endpoint
  shares the per-IP, per-username, and global backoff limits used by sign-in.
- A Jellyfin administrator revoking a device now takes effect in Helprr: the
  rejected request drops the stored token and the member is asked to reconnect,
  including mid-stream.
- The production Content-Security-Policy now allows `'wasm-unsafe-eval'`, blob
  workers and media, and data-URI fonts, which subtitle rendering and HLS
  playback require.
- `next` 16.2.11 -> 16.3.3 for a critical Image Optimization API RCE on AVIF
  input (GHSA-2xp9-vwfh-vxw4) and CVE-2026-75604, and `sharp` 0.35.4 for a high
  libheif advisory (GHSA-rgj7-g3m4-5g8c). The service worker caches
  `/_next/image`, so the image path was reachable in this deployment.
- The base image's OpenSSL is patched during the build so the release image
  passes the blocking vulnerability scan.

## [1.4.0] - 2026-08-26

### Added

- Movie and series detail pages show a live download card for that title, with
  per-release status, season or episode labeling, quality, progress, sizes,
  download client, and a humanized time remaining. The card starts collapsed so
  it does not dominate mobile space.
- Seerr request filters now include `completed` and `deleted`, matching the full
  upstream Jellyseerr status set.
- Detail pages show locale metadata: original language and production or origin
  country for movies, series, and anime.
- Unscoped search with no library matches offers scoped TMDB, AniList, and other
  fallbacks while preserving the typed query.
- Calendar agenda is window-virtualized so only nearby rows mount and artwork
  outside the viewport is not fetched.
- Settings → Storage reports image-cache health, queue and running work,
  hit/stale/miss counts, and a copy-safe diagnostic summary. The same bounded
  summary is included in administrator support bundles.

### Changed

- Dashboard widgets lazy-load, gate work by capability, configured service, and
  viewport proximity, and pause polling when offscreen.
- The authenticated shell fetches watch-status and pending-request data only
  while a consumer needs it. The command palette dialog loads on first open.
- Search reuses the cached Arr library instead of refetching it on every query.
- Activity history fetches a bounded upstream window for common filters and
  reports when a local-only scan was truncated.
- Image-cache bytes persist across app-container replacement on dedicated
  Compose volumes. Fresh and stale hits skip the processing queue; true misses
  use a fair queue, per-user and global running limits, and stale-while-revalidate.
- Logging persists in ordered batches, caps outstanding log memory, and
  coalesces retention scans.

### Fixed

- Android PWA pushes now send with high urgency and Doze-safe TTLs so FCM can
  deliver while the device is asleep.
- Lidarr artist and album covers load through Lidarr's authenticated media-cover
  API, including reverse-proxy bases and custom headers.
- Image caching works again after a Redis Lua empty-eviction encoding bug that
  discarded successful fills and left posters blank.
- Cold poster loading is retryable on the client, bounded on the server, and no
  longer returns 429 merely because the processing limiter is busy.
- Storage Usage widget rows scroll inside the dashboard card instead of being
  clipped.
- Anime Explore and credits pages distinguish failed requests from empty
  results, keep cached data after a background-refetch failure, and stop
  infinite-scroll auto-retry after a failed next page.
- Notification device lists stay in sync after register, reconcile, revoke,
  unsubscribe, and service-worker endpoint rotation, without exposing push key
  material in API DTOs.

### Security

- Authenticated GET routes enforce capabilities and filtered service reads
  before upstream work.
- Login, Jellyfin auth, and Web Share Target bodies are bounded. Usernames are
  limited to 64 Unicode characters and passwords to 1,024 UTF-8 bytes; the
  15-character local-password minimum is unchanged.
- The image proxy accepts only validated JPEG, PNG, and WebP within byte and
  pixel limits, with atomic quota and LRU accounting, generation-safe purge, and
  fail-soft Redis bypass.
- Cross-tab auth cache boundaries and sensitive request logging were tightened.
- Transitive production dependencies were pinned to patched `brace-expansion@5`,
  `deepmerge-ts`, `nanoid@3`, and `undici@7`.

## [1.3.0] - 2026-07-29

### Added

- A shared data-table experience for movies, series, music, and torrents with
  resizable columns, persisted widths and page sizes, sortable headers,
  pagination, and horizontal mobile scrolling.
- Branded loading, error, retry, and not-found states across primary routes, with
  clearer separation between an upstream failure and a genuinely empty result.
- Field-level connection validation and accessible page, tab, control, and touch
  semantics across administration and media-management surfaces.

### Changed

- Light mode now uses scheme-aware image scrims, hero blends, status colors, and
  custom-theme detection instead of washed-out overlays.
- Activity queue sorting now lives in the filter menu, preserves the selected
  field and direction, and reverses direction when the active sort is selected
  again.
- Settings with automatic or deferred saves now flush pending edits, expose
  unsaved state where appropriate, and guard navigation away from dirty forms.
- Media deletion prompts use a consistent dialog flow, segmented controls use
  proper tab semantics, and shared tables support opt-in sticky headers.
- Tablet navigation, mobile toolbar geometry, page spacing, image fallbacks, and
  responsive controls received a broad interaction and visual-polish pass.

### Fixed

- iOS Safari and installed PWAs no longer lift long-pressed poster cards above
  context menus, and TokenInput suggestions reliably select without accidental
  follow-up choices.
- Activity pull-to-refresh no longer captures normal downward scrolling when the
  document or nested content is away from the top.
- Failed storage, media-detail, episode, album, and torrent requests no longer
  render misleading zero, empty, or not-found states; affected views provide a
  truthful retry path.
- Torrent file navigation and zero-file messaging, calendar control sizing,
  no-backdrop header spacing, tablet sidebar defaults, and mobile media toolbars
  now behave consistently at their supported breakpoints.

### Security

- Next.js, Serwist, Sharp, PostCSS, and both supported `brace-expansion` lines
  were updated or pinned to patched versions, clearing the blocking
  high/critical release-image scan findings.

## [1.2.0] - 2026-07-17

### Added

- A learning recommendation engine with personalized rails, a dedicated feed,
  trailer-aware suggestions, event-driven taste profiles, and a refreshed random
  watch experience.
- Context actions across media, anime, watchlist, activity, and management surfaces,
  including quick add, request, watch-state, and destructive actions where permitted.
- Reusable multi-instance selectors on the Radarr, Sonarr, and Lidarr add pages that
  preserve the selected service instance while resetting instance-local choices.
- Cleanup scope discovery and clearer per-instance targeting for queue and download
  cleaner configuration and previews.
- CI: pull requests now build the amd64 image and run the same pinned,
  blocking Trivy scan as publishes, so vulnerabilities surface at review time.
- Branch protection on `main` (PR + passing `lint-and-build` and `image-scan`
  checks required, admins included) and on `development` (force pushes and
  deletion blocked).

### Changed

- Cleanup configuration now uses searchable token inputs, responsive field layouts,
  clearer run previews, and more truthful labels for destructive options.
- Sticky toolbars, horizontal media rails, logs, service instances, sessions, users,
  torrents, and library pages have improved mobile and desktop interaction polish.
- Maintainer documentation now records the protected-branch release flow, exact
  edge-to-stable qualification gates, and the application's architecture and context
  action conventions.

### Security

- Cleanup execution revalidates queue and download candidates immediately before
  deletion, binds previews more tightly to the selected scope, and preserves accurate
  per-item results when upstream state changes.

### Fixed

- Add pages preserve the selected instance.
- Comma-containing ignored-download entries remain intact when cleanup settings are
  edited or saved.
- Sticky page controls no longer interfere with media scrolling and mobile layout
  geometry across supported screen sizes.
- Re-running the publish workflow on an existing tag no longer fails the
  release-draft job; it skips creation when the release already exists.
- Uninstall docs referenced the `edge` image tag; the stable stack uses
  `stable` (or a pinned version).
- `.env.example` no longer suggests pointing the stable stack's
  `HELPRR_VERSION` at `edge`; development builds belong to the isolated dev
  stack.

## [1.1.0] - 2026-07-14

### Added

- An isolated development Docker stack with dedicated containers, database, Redis,
  volumes, network, secrets, and port `3051`, so `edge` and source builds can run
  beside stable without sharing production data.
- A separate unauthenticated `/api/ready` endpoint for bounded PostgreSQL, Redis, and
  exact migration-history readiness checks; `/api/health` remains liveness-only.
- Safe `scripts/setup-env.sh` and `scripts/backup.sh` helpers. The setup helper creates
  private, independent secrets without overwriting existing env files; the backup
  helper creates and validates private PostgreSQL custom-format snapshots without
  stopping containers.
- Admin update notices and downloadable, bounded support bundles with credential and
  token redaction.
- A maintained upstream compatibility baseline covering every supported service type
  and the exact versions exercised during release qualification.
- A complete no-clone release package: tagged releases now include Compose, the env
  template, setup helper, and backup helper from the exact tagged commit.

### Security

- Manual cleanup execution now requires a short-lived, single-use preview token bound
  to the authenticated user, cleanup type, configuration, and candidate snapshot.
  Queue/download candidates are revalidated immediately before deletion, and partial
  results are reconciled truthfully in cleanup history.
- Destructive media, album, torrent, and queue operations now share an operation-audit
  model that records actor, target, data/file disposition, and success or failure while
  preserving ownership validation for file-level actions.
- Startup rejects missing, malformed, placeholder, or shipped example credentials
  before polling, cleanup, logging timers, or other background services begin, with
  redacted variable-only errors.
- New local passwords require at least 15 Unicode characters across bootstrap, user
  creation, and resets. Password resets revoke the target user's active sessions, and
  role/capability changes take effect on the next request.
- Settings imports now have bounded hostile-input handling and stricter password-hash,
  prototype-shaped-key, member/global-scope, and auth-before-read coverage.
- Every mutating API handler is covered by a source-derived authorization-policy
  matrix, including dynamic, ownership-aware, self/session, admin, and public routes.
- Native amd64 and arm64 images are scanned with pinned Trivy before either digest can
  reach a release manifest. Fixable high/critical OS or library findings and EOL base
  images block publication; npm, npx, and Corepack are removed from the runtime image.

### Changed

- Expired sessions, operation audits, cleanup and settled-alert history, notification
  history, and orphaned image-cache generations now have bounded retention. Image
  cleanup fails closed when Redis state cannot be safely reconciled.
- CI now reconstructs the `1.0.0` database snapshot, seeds representative data, applies
  all current Prisma 6 migrations, and verifies preservation and the resulting schema.
- Stable and development Compose usage is documented as two standalone stacks; the
  development file must never be layered over the stable stack.
- No-clone install and update instructions use one latest or exact tagged asset set and
  take a validated backup before replacing deployment files or pulling an image.

### Fixed

- ARM64 Trivy scans now receive the native build-matrix platform instead of defaulting
  to amd64 when scanning an ARM64-only digest.
- Cleanup UI and history now preserve per-item partial failures instead of presenting a
  destructive run as wholly successful when upstream state changed or an item failed.

## [1.0.0] - 2026-07-13

### Added

- Lidarr album deletion (with an optional delete-files-from-disk checkbox) and
  per-track file deletion from the album page; track file deletion goes through
  the ownership-validated, audited endpoint.
- The installed version and commit are shown in Settings → Status.
- Test suite (`npm test`, vitest) covering capability resolution, file-ownership
  guards, cleanup queue pagination, and VAPID key resolution — runs in CI ahead
  of every image build.
- Version tags now draft a GitHub release with `docker-compose.yml` and
  `.env.example` attached, so installs can fetch the files matching their
  exact version.
- README operations guide: updating, backup (`pg_dump`) and restore
  (including fresh-host disaster recovery), uninstalling (with a
  `down -v` data-loss warning), and a plain-language list of every feature
  that can delete media files.
- GPL-3.0 license, security policy, changelog, and GitHub issue templates.
- iOS Shortcuts guide (`docs/ios-shortcuts.md`) covering the `/protocol`
  deep-link surface and share-sheet integration.
- CI workflow (lint + build on pushes and pull requests) and a Docker publish
  workflow: multi-arch (amd64/arm64) images on GHCR — `edge` from the
  development branch, semver + `stable` channel tags from release tags.

### Security

- Single episode/track file deletion now goes through the bulk routes, which
  validate that every file id belongs to the stated series/artist and write a
  file audit record; the unguarded `/api/sonarr/episodefile/[id]` and
  `/api/lidarr/trackfile/[id]` routes are removed. Lidarr file deletes are now
  audited (visible in Settings → File audit).
- Creating Sonarr/Radarr/Lidarr tags now requires the matching `*.editTags`
  capability; previously view-only users could create upstream tags.
- The cleanup queue cleaner now paginates past 1,000 items and skips an
  instance entirely (with a logged error) if its queue cannot be fetched
  completely — a truncated view silently exempted the tail from rules and
  strike handling.

### Fixed

- `.env.example` no longer sets `DATABASE_URL`/`REDIS_URL`: saved as `.env` for
  the Docker quick start, the old `localhost` values overrode compose's
  container wiring and made the app crash-loop with "Can't reach database
  server". Both are now commented out with Docker/local-dev guidance.
  (Caught by the fresh-install drill.)
- Interactive search, release grabs, download-client overrides, Add-page
  lookups, AniList mapping actions, and the Activity refresh now target the
  selected Sonarr/Radarr/Lidarr instance instead of always using the default.
- Graceful shutdown: the container previously ran node behind `sh -c`, so
  SIGTERM never reached the app and every update hard-killed it after
  Docker's grace period. The entrypoint now execs node as PID 1, and a
  shutdown coordinator stops polling/cleanup timers, drains in-flight cycles
  (bounded at 30s), flushes logs, and disconnects Prisma/Redis before exit.
  Compose sets `stop_grace_period: 45s`.

### Changed

- The VAPID public key is now runtime configuration served via an
  authenticated `GET /api/push/public-key` (canonical env name
  `VAPID_PUBLIC_KEY`; the old `NEXT_PUBLIC_VAPID_PUBLIC_KEY` is still
  accepted). Web Push now works with the prebuilt image, and rotating keys no
  longer requires a rebuild.
- `docker-compose.yml` now pulls the published `ghcr.io/saibarathr/helprr`
  image (`HELPRR_VERSION`, default `stable`) instead of building from source.
  Building from source moved to `docker-compose.dev.yml`.
- `allowedDevOrigins` in `next.config.ts` is now read from the optional
  `ALLOWED_DEV_ORIGINS` env var (comma-separated) instead of being hardcoded.

### Removed

- `npm run start` — unsupported with the standalone output the production
  image uses; deploy with Docker (`node server.js` inside the image).
