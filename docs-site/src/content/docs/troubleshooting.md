---
title: Troubleshooting
description: What Helprr's messages mean, and what to do about each one.
---

## Starting Helprr

### all predefined address pools have been fully subnetted

`docker compose up` stops with this when Docker has no room for another network. Each
Compose app gets at least one network of its own, and Docker's default settings have
room for about 30, so a computer that already runs many apps runs out. Helprr has not
started; its volumes may already exist, which is fine. Fix it and run the same command
again.

- Remove networks you no longer need. This lists the ones no running container uses:

  ```bash
  docker network ls --filter dangling=true
  ```

  The list also has the networks of apps that are only stopped, and networks you made
  yourself with `docker network create` for several apps to share. Removing one of
  those can stop the apps that use it from starting again. Remove only the ones you are sure about,
  such as those of apps you deleted, one at a time:

  ```bash
  docker network rm NAME
  ```

  Avoid `docker network prune`: it removes the whole list at once.
- If every network is in use, give Docker more, smaller networks with the
  `default-address-pools` setting in Docker's `daemon.json` (in Docker Desktop:
  **Settings → Docker Engine**), as
  [Docker's documentation](https://docs.docker.com/reference/cli/dockerd/) describes.
  Choose addresses that neither your home network nor any existing Docker network uses:
  Docker does not split a network that already exists, and overlapping your home network
  leaves containers unable to reach your devices. This lists every network's addresses:

  ```bash
  docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'
  ```

  The setting applies to networks made after the change, and only once Docker restarts
  (Docker Desktop: **Apply & restart**). Restarting Docker stops every container; only
  those set to restart by themselves come back.

### Helprr restarts again and again after an update

If `docker compose logs helprr` shows `P3009` or "failed migrations in the target
database", the update was cut off while it changed the database:
[If an update is cut off](/helprr/maintain/update/#if-an-update-is-cut-off) says how to
go on.

If it shows `P1000` or "Authentication failed against database server", the
`POSTGRES_PASSWORD` in `.env` is not the one the database was made with; changing it
there does not change the database. This also happens when Helprr is installed again
after only its folder was deleted: Docker keeps the database. Put the old `.env` back,
or, if you started without a `.env` and added one later, take that line out. Then run
`docker compose up -d`.

If the log says that `DATABASE_URL` contains an example password, `.env` still has the
passwords of an early release's example file. The one to change is `POSTGRES_PASSWORD`: give
it a new value of letters and digits only, because it becomes part of an address. If `.env`
also sets `DATABASE_URL`, put the same password there. Give any other variable the log names a
new value too, then run the commands below.

If the old `.env` is gone, you can still keep your data. If the Helprr folder is gone too, do
steps 1 and 2 of [Step by step](/helprr/install/manual/) first, in a folder with the same
name as before. Docker Compose names the database's volume after the folder: under another
name Helprr starts with a new, empty database, and your data stays in the old volume.

In both cases, run this in the Helprr folder. It starts Helprr and gives the database the
password that is in `.env` now:

```bash
docker compose up -d
docker compose exec -T helprr-db sh -c 'psql -q -U postgres -v pw="${POSTGRES_PASSWORD:?is empty in .env}"' <<'SQL'
ALTER USER postgres PASSWORD :'pw';
SQL
docker compose restart helprr
```

Accounts, settings and history are kept. With a new `JWT_SECRET` everyone signs
in again, and stored sign-ins (Jellyfin and AniList links, notification channel secrets,
two-step sign-in) must be set up again. An account with two-step sign-in on needs one of
its [recovery codes](/helprr/people/#two-step-sign-in) to get in.

## Connecting an app

When **Test** fails, Helprr says why in plain words and links to the matching section
here with **How to fix this**. The address in each example is yours to change.

![A failed Test on a phone: the reason, and a How to fix this button](../../assets/screens/phone-test-failed.png)

### Not a valid address

Write the address as `http://` or `https://`, then a name or IP address, then the port:
`http://192.168.1.10:8989`.

### localhost does not reach your server

Inside Docker, `localhost` and `127.0.0.1` mean Helprr's own container, so nothing
answers there. Use the server's IP address, such as `http://192.168.1.10:8989`. When the
app runs on the same machine as Helprr, `http://host.docker.internal:8989` works too, if
the app listens on all addresses (`0.0.0.0`) and the host firewall allows Docker's
networks. See [Which address to use](/helprr/connect/#which-address-to-use).

### It answered, but not as that app

Something answered at that address, but not that app's API. Usually:

- the address has a page after the port, such as `/settings/general`: remove it;
- the app runs under a base path, such as `/sonarr`: add it;
- the port belongs to a different app. When that is Sonarr, Radarr, Lidarr or Prowlarr, the
  message names it: use the address and API key of the app you are connecting.

For TMDB the address is always `https://api.themoviedb.org/3`.

### Nothing is answering

Nothing listens at that address and port. Check the port number, that the app is
running, and that it listens on all addresses (`0.0.0.0`), not only `127.0.0.1`.

### The name is not found

Helprr cannot turn that name into an address. From inside Docker, only names your
network's DNS knows work (and the names of other services in the same Compose file).
Use the server's IP address instead.

### No answer in time

The address took too long to answer. A firewall may be dropping the connection (ufw on
the app's machine, for example), or the address may be wrong.

### The address cannot be reached

Helprr's machine has no route to that address. Check the IP address, and that both
machines are on the same network (or that the VPN between them is up).

### The connection was cut off

The app closed the connection. Usually the address starts with the wrong one of `http`
and `https`: if the app uses HTTPS, start the address with `https://`; if it does not,
use `http://`. Check the port too.

### That port speaks plain HTTP

The address starts with `https://`, but that port answers plain HTTP. Start it with
`http://` instead.

### The certificate was refused

The app's HTTPS certificate is self-signed, expired, or for another name, so Helprr does
not trust it. Use the app's plain `http://` address on your network, or give the app a
certificate from a trusted authority.

### The key was refused

The app answered and turned the key down. Copy it again from the app (see
[Connect your apps](/helprr/connect/) for where each one is), and check for spaces. For
Jellyfin, use an admin API key from **Dashboard → Advanced → API Keys**. For
qBittorrent, check the Web UI username and password, set in qBittorrent's **Tools →
Options → Web UI → Authentication**. qBittorrent also refuses an address whose port is
not its own Web UI port, as when Docker maps another port to it: use the same number on
both sides, or turn off **Enable Host header validation** on that page.

### qBittorrent blocks Helprr

qBittorrent, or a proxy in front of it, refused Helprr. After several wrong passwords
(five, by default) qBittorrent blocks the address they came from for a while (an hour,
by default): wait, then test again with the right password, or lower the ban time in
**Tools → Options → Web UI → Authentication**. If a proxy, firewall or sign-in service
sits in front of qBittorrent, let Helprr through, or use qBittorrent's own address.

### The address redirects

The address sends Helprr on to another address, which Helprr does not follow. Enter the
address the app itself answers on, usually its IP address and port rather than a
proxy's address.

## Signing in

While no one has signed in, the last lines Helprr logs as it starts
(`docker compose logs helprr`) say how to sign in. After a change in `.env`, run
`docker compose up -d --no-build --no-deps helprr`: `docker compose restart` does not read
`.env` again.

- **Open it and create your admin account**: there is no account yet, and no
  `APP_PASSWORD`. See [First run](/helprr/first-run/).
- **No admin can sign in yet: set APP_PASSWORD**: users exist but none is an admin. Set
  `APP_PASSWORD` in `.env` and run that command.
- **APP_PASSWORD did not create one**: the warning above it says why, usually a password
  under 15 characters (on a new install the sign-in page says it too). Fix it in `.env` and run that command.
- **Forgot the admin password**: set `APP_PASSWORD` to a new one (at least 15
  characters) and `HELPRR_ADMIN_PASSWORD_RESET=true`, run that command, sign in, then
  remove `HELPRR_ADMIN_PASSWORD_RESET` and run it again.

## Interactive search

### Grab release? Sonarr couldn't tell which series and episode

Sonarr (or Radarr) read the release's title and couldn't match it to anything in your
library; it lists it as **Unknown Series** or **Unknown Movie**. Helprr asks before
grabbing it, as their own search does:

- **Grab anyway** grabs it for the episode, season or movie you searched for. Sonarr may
  not import it by itself afterwards; if it doesn't, use **Activity → Manual import**.
- **Choose manually** opens **Manual grab**, where you choose the series, season and
  episodes (or the movie), the quality and the languages. It starts from what you
  searched for. The same sheet opens from the **Override** button on any release.

### This result has expired

Sonarr and Radarr keep a search's results for about 30 minutes. Search again, then grab.

## Push notifications

**Settings → Notifications → Check push setup** checks each thing push needs on that
device and says what to do. See [Phone and push](/helprr/phone-and-push/).

## YouTube

See [YouTube: when something goes wrong](/helprr/youtube/#when-something-goes-wrong).

## Asking for help

**Settings → Service status → Support bundle** downloads a diagnostic file, with
credentials removed. Read it before you share it: it still describes your setup. See
[Update notices and support bundles](/helprr/maintain/update/#update-notices-and-support-bundles).
