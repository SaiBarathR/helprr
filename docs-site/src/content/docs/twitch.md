---
title: Twitch
description: Follow streamers, get a push for new VODs, and save them to Jellyfin.
---

Follow streamers, get a push for new VODs, and save them into a Jellyfin library
with chapters, chat and metadata. The feed groups VODs by streamer; Grid and List are
one tap away. Saved files are re-encoded to HEVC overnight on
an Intel GPU. It is off until you configure it, and needs a separate worker container.

1. Turn on two-factor authentication on your Twitch account, then register an
   application at [dev.twitch.tv/console](https://dev.twitch.tv/console/apps):
   redirect URL `http://localhost`, client type **Confidential**. Copy the client ID
   and create a new secret.
2. Enter both in **Settings → Instances → Twitch**.
3. In `.env`, set the worker's profile and library folder, then run `./scripts/update.sh`:

   ```sh
   COMPOSE_PROFILES=twitch
   TWITCH_LIBRARY_HOST_PATH=/path/to/twitch
   # The host's render group, for the re-encode: getent group render
   TWITCH_RENDER_GID=992
   ```

   The GPU is optional. On a host without `/dev/dri` the worker still runs, shows
   **No GPU**, and leaves files as they are. On an SELinux host, run
   `setsebool -P container_use_devices 1` if the worker reports no GPU.

   Create the library folder first, owned by the worker's user. Otherwise Docker
   creates it as root, and the worker cannot write to it:

   ```sh
   mkdir -p /path/to/twitch && sudo chown "$TWITCH_PUID:$TWITCH_PGID" /path/to/twitch
   ```

   On a new install, `setup-env.sh` already set `TWITCH_PUID`, `TWITCH_PGID` and
   `TWITCH_RENDER_GID`, and made the default `./twitch-library` folder.

   The worker writes files that its group can change, so add Jellyfin's user to the
   group in `TWITCH_PGID` if you want to delete from Jellyfin. Files you delete there
   drop out of Helprr within a few minutes.

4. In **Settings → Twitch**, create the library. The path is the folder as Jellyfin
   sees it. All internet metadata is off for it; exclude it from Intro Skipper.

Auto-download is **off** by default: nothing downloads until you pick a video or
turn on the switch and write rules. Sub-only VODs and 1440p need your browser's
`auth-token` cookie, which grants full access to your Twitch account; changing your
password or signing out everywhere revokes it, and logging out does not. When the token
stops working, people who can change the Twitch settings get a notification.

A streamer's rule belongs to the streamer, not to whoever set it: while anyone is still
subscribed, it keeps downloading. Unsubscribing tells you that someone else still is (an
admin sees how many), and offers an admin **Turn off auto-download**.

**Twitch → Library** lists every saved video with its size, codec and whether it was
re-encoded, how much space that saved, and whether the original is still kept. From there
you can re-encode now or tonight, restore or delete a kept original, keep a video forever,
and see what was deleted, when, and why.

To act on many videos at once, press **Select**, or long-press a video and choose
**Select**. By channel, you can also take a whole streamer. Then delete them, or mark them
watched or unwatched. Deleting asks first, with the total size and how many are set to Keep
forever, and leaves out any video a job is working on.

**Mark as watched** and **Mark as unwatched** are in the menu of every video that is in your
Jellyfin, and change it there too. Any other video has **Mark seen** and **Mark unseen**,
which only change Helprr. You get the same two if your account is not linked to Jellyfin, may
not change what is watched, or cannot open that Jellyfin library. Marking a video watched starts the days of the "after it is
watched" cleanup rule, from that moment. If that applies to your selection, Helprr says so
before it marks them.

Jellyfin counts a video under 5 minutes as watched after about 5% of it, so a short video you
only opened can also show up when you preview that rule under **Settings → Twitch →
Retention**. Set it to **Keep forever**, or mark it unwatched, to keep it.

If yt-dlp or TwitchDownloader cannot be installed, Twitch keeps using the version it has,
**Twitch → Queue** names the one that failed, and the worker tries again every half hour.
YouTube downloads go on either way. To stay on a version, or go back to one, type it under
**Settings → Twitch → Tool versions**; clear the field to follow updates again.

## What counts as new

The number on **Twitch** in the menu, the feed's **New** filter and the "N new" on each
streamer always agree. The number does not go into the badge on **More**. A video counts
when it came out in the last 90 days, arrived after you started following, and you have not
seen it.

- **The bell** on a streamer covers both notifications and the new count. With it off, its
  videos stay in the feed but do not count. Turn it back on, and the ones you have not seen
  count again.
- **Seen** means you opened it, marked it, or scrolled past it in the feed after it was on
  screen for about a second. A video also counts as seen once you watched it in Jellyfin
  with your linked account (checked every few minutes), once it is downloaded, and once its
  file was deleted.
- In the **New** filter, a video you scroll past stays where it is until you refresh.
- **Mark all as seen** is in the feed's toolbar for everything you follow, and in the menu
  at the top of a streamer's page for that streamer alone. It also covers videos that are
  not on screen.
- **Mark unseen** makes a video new again, and it stays new, also when it is downloaded or
  watched, until you open it, mark it seen or watch it in Jellyfin again. Scrolling past it
  changes nothing.
- The **Library** shows only what you opened or marked as seen, not every downloaded video.

Under **Settings → Appearance → New videos** you can turn the numbers off, or let downloaded
videos count until you see them. Both are saved to your account, and everything here is only
yours: nobody else's count changes.

## Terms

Downloading from Twitch is outside its terms unless through its own features. Keep
this for personal use.
