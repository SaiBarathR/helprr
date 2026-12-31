---
title: YouTube
description: Follow channels and playlists, and save videos to a Jellyfin library.
---

Follow channels and playlists, see new videos in a feed grouped by channel, and save
them to a Jellyfin library with chapters and captions. Saved videos can clear themselves after you watch
them. It shares the Twitch worker, and is off until you set it up.

**Settings → YouTube** has a checklist that shows what is ready and what is left.

## Set it up

1. Get a free YouTube Data API key. In the
   [Google Cloud console](https://console.cloud.google.com/), create a project, enable
   **YouTube Data API v3**, then create an API key under **Credentials**. Restrict it to
   that one API. Paste it into **Settings → YouTube**.
2. In `.env`, turn on the worker and choose a folder, then run `./scripts/update.sh`:

   ```sh
   COMPOSE_PROFILES=youtube         # or twitch,youtube for both
   YOUTUBE_LIBRARY_HOST_PATH=/path/to/youtube
   ```

   Create the folder first, owned by the worker's user (`TWITCH_PUID:TWITCH_PGID`);
   otherwise Docker creates it as root and the worker cannot write to it:
   `mkdir -p /path/to/youtube && sudo chown "$TWITCH_PUID:$TWITCH_PGID" /path/to/youtube`.
   The worker also mounts the Twitch folder (`./twitch-library` unless set), which
   `setup-env.sh` makes on a new install.

   Without a folder YouTube stays not ready, and Twitch carries on as normal. Keep it
   separate from the Twitch folder. If you want to delete from Jellyfin, add Jellyfin's
   user to the group in `TWITCH_PGID`, which this worker shares.

3. In **Settings → YouTube**, create the Jellyfin library. The path is the folder as
   Jellyfin sees it. All internet metadata is off for it; exclude it from Intro Skipper.
4. Press **+** on **YouTube → Channels**, then paste an `@handle`, a channel link or a
   playlist link. A name works too, but Google allows only 100 searches a day, so a
   search runs only when you ask.

## Downloading

The download sheet first asks YouTube what this video really offers, which usually takes a
few seconds. It then lists only those qualities and codecs, each with the size YouTube
reports, and the worker fetches exactly the copy you chose. It starts from your rules, so
by default **1080p H.264**, which plays almost everywhere. If the check fails, the sheet
says so and shows no size, and the Queue shows what was saved.

**Quality comes first**: 4K always means 4K. YouTube has no H.264 above 1080p, so 4K
uses VP9 or AV1 and the sheet tells you which. A video's shape does not matter: MKBHD's
3840×1920 counts as 4K, and a Short's 1080×1920 as 1080p.

| Codec | Pick it when |
| --- | --- |
| H.264 | You want it to just play. YouTube stops at 1080p here. |
| VP9 | You want 4K or 1440p on a player that handles it. |
| AV1 | You want smaller files on a modern player. It is often, not always, the smallest. |
| HDR | Listed only when a video has it. Keep it for HDR screens. |

In rules, **Most compatible** means H.264 up to 1080p and VP9 above that, and **Best
available** means AV1, with HDR when the video has it.

4K is large: a real one-hour episode was 2 GB at 1080p H.264 and 9.3 GB in 4K AV1.
While a video downloads, its page and the Queue show its progress and the copy being
saved. The Library shows the real resolution of each file.

**SponsorBlock** marks sponsors as chapters by default, so the video stays whole and
you can skip them. **Remove** cuts them out instead. **Captions** are saved as English
SRT when YouTube has them. A brand-new video may not have them yet.

**Re-encode to H.265** is off by default. YouTube's files are already small, so re-encoding
usually makes them bigger. Choose it only if a player needs H.265.

## Rules

Auto-download is **off** until you turn on the switch in **Settings → YouTube**. Each
channel then picks a preset under ⋯ → **Download rules**:

| Preset | What it does | Good for |
| --- | --- | --- |
| Manual | Nothing downloads by itself | Channels you pick from |
| Everything | Videos and live replays, not Shorts | A podcast you never miss |
| Long videos | Over 20 minutes, not Shorts | Skipping clips |
| Live replays only | Only the replay after a stream | A weekly live show |

Anything further, such as title words or a different quality, shows as Custom and uses
the same editor as Twitch. **Try on recent videos** shows what would download, and why.
Rules wait 3 hours after a video is published, or after a stream ends, because higher
qualities and SponsorBlock segments take time to appear. Only newly found videos
download by themselves, so one you deleted never comes back.

A channel's rule belongs to the channel, not to whoever set it. While anyone still follows
the channel, it is checked and its rule keeps downloading. When you unfollow and others
still follow, Helprr says so. An admin sees how many and can **Turn off auto-download**
right there; for a playlist, the notice links to the download rules of its channels.
Admins see **Followed by N people** on a channel or playlist page.

## What counts as new

The number on **YouTube** in the menu, the feed's **New** filter and the "N new" on each
channel always agree. The number does not go into the badge on **More**. A video counts when
it came out in the last 90 days, arrived after you started following, and you have not seen
it.

- **The bell** on a channel or playlist covers both notifications and the new count. With it
  off, its videos stay in the feed but do not count. A video still counts if another channel
  or playlist you follow brings it in with its bell on. Turn it back on, and the ones you
  have not seen count again.
- **Seen** means you opened it, marked it, or scrolled past it in the feed after it was on
  screen for about a second. A video also counts as seen once you watched it in Jellyfin
  with your linked account (checked every few minutes), once it is downloaded, and once its
  file was deleted.
- In the **New** filter, a video you scroll past stays where it is until you refresh.
- **Mark all as seen** is in the feed's toolbar for everything you follow, and in the menu
  at the top of a channel's page for that channel alone. It also covers videos that are not
  on screen.
- **Mark unseen** makes a video new again, and it stays new, also when it is downloaded or
  watched, until you open it, mark it seen or watch it in Jellyfin again. Scrolling past it
  changes nothing.
- The **Library** shows only what you opened or marked as seen, not every downloaded video.

Under **Settings → Appearance → New videos** you can turn the numbers off, or let downloaded
videos count until you see them. Both are saved to your account, and everything here is only
yours: nobody else's count changes.

## Watch and clear

Off by default. In **Settings → YouTube**, choose whose watching counts and turn on
**Clear watched videos**. A video is then deleted 3 days after that person watches it.
You can change the days globally or per channel.

- Watching is the only thing that clears a video. An unwatched video never clears.
- **A video under 5 minutes counts as watched after about 5% of it**, because Jellyfin does it
  that way: a 2-minute video after about 6 seconds. So a short video you only opened can be
  deleted too. Set it to **Keep forever**, or mark it unwatched, to keep it.
- A video you download again stays until it is watched again, even if Jellyfin still shows it
  as watched.
- **Keep forever** always wins, and the Library shows **Clears 4 Nov** so it is never a
  surprise.
- Anything in doubt stops the sweep and shows why in Settings: Jellyfin down, the viewer
  gone, or the connection changed.
- At most 20 files clear in a sweep and 50 in a day. Going over pauses cleanup and sends
  a notification to people who can change the YouTube settings, so a bad rule cannot empty
  the library.
- Jellyfin's played flag is the only signal, so jumping to the end counts as watched. So does
  **Mark as watched** on the YouTube pages, and the days then start from that moment. Marking
  several videos tells you first if that lets this rule delete any of them. Videos marked
  together also fall due together, and more than 20 at once pauses cleanup as above.

Everything cleared appears in **YouTube → Library → History** with the rule that did it.

## Select, delete and mark many videos

In **YouTube → Library**, press **Select**, or long-press a video and choose **Select**. By
channel, you can also take a whole channel. Then delete the videos, or mark them watched or
unwatched. Deleting asks first, with the total size and how many are set to Keep forever, and
leaves out any video a job is working on.

**Mark as watched** and **Mark as unwatched** are in the menu of every video that is in your
Jellyfin, and change it there too. Any other video has **Mark seen** and **Mark unseen**,
which only change Helprr. You get the same two if your account is not linked to Jellyfin, may
not change what is watched, or cannot open that Jellyfin library.

## Age-restricted videos

These need a Google account. Use a **spare account**, never your main or Premium one.
YouTube can sign an account out, and using one with yt-dlp is against its terms.

1. Open a private window and sign in to YouTube with the spare account.
2. Export the cookies for youtube.com with an extension such as *Get cookies.txt LOCALLY*.
3. Close the private window without signing out.
4. Add the file under **Settings → YouTube → Age-restricted videos**.

Helprr keeps only YouTube and Google cookies, stores them encrypted and never shows them
again. They are used only for a video that needs them, and every other video runs
without them. If the account stops working, those downloads stop at once and people who can
change the YouTube settings are asked for a new export, because repeated failed logins could
harm it. **Not
confirmed yet** in Settings means the last video that needed the account failed for another
reason, so Helprr can't tell yet whether the account works.

## When something goes wrong

| You see | What it means | What to do |
| --- | --- | --- |
| Worker: Not ready | The worker is off, or has no YouTube folder | Check `COMPOSE_PROFILES` and `YOUTUBE_LIBRARY_HOST_PATH`, then run `./scripts/update.sh` |
| Not in Jellyfin | Jellyfin has not scanned the file yet | Wait a minute. A new library gets a full scan by itself |
| Age-restricted | The video needs the spare account | Add one, as above, then retry |
| Blocked, or too many requests | YouTube is limiting this server | Nothing. Downloads retry slowly, by the hour |
| YouTube downloads are paused | Several downloads failed the same way, so YouTube probably changed something | Helprr tries a new yt-dlp by itself, unless you pinned a version. Twitch is not affected |
| Quota is used up | The daily API limit was reached | It resets at midnight Pacific time. Polling slows at 80% and stops at 95% |
| Cleanup paused | Over the limit, or Jellyfin could not be read | Read the reason in Settings, check your rules, then turn it on again |

### Go back to an older yt-dlp

If downloads broke after a yt-dlp update, go to **Settings → YouTube → Tool version** and
type the version that worked, such as `2026.12.12`. Helprr installs it once no download is
running. If it cannot, it keeps the version it has, says so there and in
**YouTube → Queue**, and tries again every half hour.

A pinned version stays until you clear the field. Until then the **Update** button and
automatic updates do not change YouTube's yt-dlp. When you clear it, Helprr keeps the
version if it is newer than the one it was tested with, and moves to the tested one if it is
older. Twitch has its own yt-dlp and its own pin.

YouTube can change how downloads work at any time, and that can break them until yt-dlp
catches up. Downloading from YouTube is against its terms, and doing so is your choice.
Keep this for personal use.
