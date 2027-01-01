---
title: What can delete files
description: Every place Helprr can remove files from your disk.
---

For clarity, these are the places where Helprr can remove files from your
disk. Every action a person takes needs its own permission. Manual file/media/torrent/queue actions,
imports included, write success or failure to **Settings → Operation audit**,
and so does every torrent deletion and queue removal a cleaner attempts. Cleaner
runs also keep their reconciled per-item outcomes in **Cleanup → History**.
Both name who ran it: the signed-in user, or `system:cleanup-scheduler` for a
cleaner's automatic run. Operation-audit records are retained for 365 days and cleanup
history for 90 days:

- **Cleanup** (queue, download, and seeding rules) — can remove downloads from
  qBittorrent *including their files* when a rule says so. Disabled by
  default; supports dry-run previews, and automatic mode is opt-in per cleaner.
  Files that another torrent in the same qBittorrent also uses (a cross-seed)
  stay on disk: only the torrent goes, and the preview and history say so. A torrent
  whose files can't be compared is skipped.
  The Queue Cleaner gives no strikes and removes nothing while a qBittorrent says it has
  no network connection, for example when its VPN is down. When only the internet behind
  your router is down, qBittorrent doesn't say so, and strikes go on.
  The Queue Cleaner treats a torrent qBittorrent doesn't call public as private
  and leaves it in qBittorrent unless the rule allows deleting private torrents.
  A magnet still waiting for its metadata is one of these, because qBittorrent
  can't tell yet.
  **Cleanup → Queue → Also remove when it may be private** (off by default) lets
  the "Stuck on metadata" rule remove such a magnet, so a private one could be
  removed too. It changes no other rule, and a torrent known to be private stays.
  With auto-run on, magnets that already have enough strikes go on the next run.
- **Library cleanup** (Cleanup → Library, admins only) — deletes whole movies
  and series *with their files*, never on its own. An admin previews what a
  rule matches (not watched by anyone on Jellyfin in N days, added more than M
  days ago, optionally a minimum size or a rating cut-off), marks titles
  **Leaving soon** with a countdown (14 days by default), and only after the
  countdown presses **Delete now**. Titles on anyone's watchlist, with an open
  or recent request, tagged with the keep tag, still downloading, or watched in
  the last N days are always protected, and Delete now checks all of that again
  first, and skips anything someone is playing at that moment: if Jellyfin,
  Seerr or Sonarr/Radarr cannot be read, or anything changed since the
  preview, nothing is deleted. Without a Seerr connection Delete now still
  runs, but requests made in Seerr are not checked (requests made in Helprr
  still count): the confirmation and the result both say so. The Jellyfin
  connection must be an API key or an administrator account. Everyone who can see a library
  sees its Leaving soon shelf (Dashboard, Movies, Series) and can press
  **Keep**, which adds the keep tag in Sonarr/Radarr and is recorded in the
  operation audit. Each deleted title gets a Cleanup History row and an
  operation-audit row.
- **Delete movie / series / artist / album** — every confirmation, on the
  library lists (single item or bulk selection) and on the movie, series,
  artist and album pages, offers an optional "also delete files" choice (off by
  default). Left off, the item is removed from the service and its files stay
  on disk.
- **Delete episode file / track file / movie file** — deletes that file from
  disk; the media item stays in the library as missing.
- **Twitch and YouTube → Library** — deletes a saved video, or every video you
  select, with its subtitles, chat and any kept original. A video with a job on
  it is left out. Needs `twitch.manage` or `youtube.manage`.
- **YouTube: Clear watched videos** (**Settings → YouTube**) — off by default. Once on, it
  runs by itself every hour and deletes a video 3 days after the person you chose watched
  it; you can change the days globally or per channel. An unwatched video never clears.
  **Keep forever** always wins, and a video that has a job on it or that someone is
  playing is left alone. If Jellyfin can't be read, the viewer is gone or the connection
  changed, it deletes nothing. At most 20 files clear in a sweep and 50 in a day; going
  over pauses it and sends a notification. The operation audit names these as
  `Automatic cleanup`. See [Watch and clear](/helprr/youtube/#watch-and-clear).
- **Twitch: Retention** (**Settings → Twitch**) — never runs by itself. The limits in your
  rules (keep the latest, delete after some days, delete some days after you watched it)
  only choose the files: you press **Preview what would be deleted**, see the list, and
  confirm. Files set to **Keep forever** and videos with a job on them are left out. Needs
  `twitch.manage`.
- **Originals kept after a re-encode** — when a re-encode replaces a saved Twitch or
  YouTube video, the original stays for 3 days and is then deleted by itself; the
  re-encoded video stays. Change the days in **Settings → Twitch → Keep originals**, which
  counts for both. The operation audit names these as `system:twitch-worker`.
- **Activity queue removal** — optionally removes the download (and its data)
  from the download client, with the same warning about other torrents as
  **Torrent deletion** below. If you blocklist the release but keep the download,
  Sonarr, Radarr or Lidarr can still delete a torrent that has finished seeding, with its
  data: they do when **Remove Completed** and **Remove Failed** are both on for
  that download client. Helprr checks and warns first.
- **Torrent deletion** — optionally deletes the torrent's data from disk. When
  other torrents in the same qBittorrent use the same files (a cross-seed), the
  confirmation names them first: they lose the files too. Deleting stays your
  choice.
- **Manual import** — moves or copies files into your library folders.
- **Linked downloads** (sent to Sonarr/Radarr from Add Torrent) — cancelling
  one can remove it from Sonarr/Radarr's queue with the torrent and its data
  (`torrents.delete`), with the same warning about other torrents that use the
  files and about what Sonarr/Radarr delete after a blocklist, and remove the
  title it added (`movies.delete` /
  `series.delete`), only while that title has no files. Choosing files before
  download imports them by copying (hardlinks when possible), so the torrent
  keeps seeding, and Helprr submits only the chosen files. An import that
  upgrades a file the title already has replaces that file: Sonarr/Radarr
  delete it, or move it to their recycle bin. It stops before an
  import when Sonarr/Radarr's **Import Extra Files** would also pick up a file
  next to them that was not chosen. A Sonarr/Radarr download client with no
  category watches every torrent and may import this one on its own when it
  finishes; Helprr warns about that before starting.

If Sonarr/Radarr has a recycle bin configured, *arr file deletions go there
instead of being removed outright. For episode-file and movie-file deletions,
Helprr records whether one was configured in the operation-audit entry.
