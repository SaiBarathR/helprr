---
title: Back up and restore
description: Back up Helprr, keep a copy elsewhere, restore it, or move it to a new machine.
---

To recover, Helprr needs three things:

- **its database**, in every backup;
- **its session secret**: `JWT_SECRET` in `.env` when the installer or `setup-env.sh`
  made that file, otherwise in the `helprr-secrets` volume. Without it, stored service
  sign-ins cannot be read and everyone must sign in again;
- **its push keys**, in the `helprr-secrets` volume unless you put your own in `.env`.
  Without them, every device must turn push on again.

`backup.sh` saves the database and the volume, but not `.env`: **keep a copy of `.env`
with your backups.** It does not change unless you change it. When `JWT_SECRET` is not the
one the stored sign-ins were saved with, for example after a restore on a new machine, Helprr
warns in its log and, for admins, on **Settings → Service status**. Put the old value back and
run `docker compose up -d` to undo it.
[Backups made in Helprr](#back-up-from-helprr) save the database only. Redis holds only
cache, rate-limit, and other short-lived state and never needs to be backed up. The
in-app settings export (**Settings → Backup & Restore**) is a *portable* subset —
connections, preferences, rules, watchlists — useful for moving settings
between installs, but it is **not** a disaster-recovery backup: it never
contains sessions, push subscriptions, or history, and it carries users'
password hashes only when both **Users & accounts** and **Include API keys /
tokens** are selected.

Importing **Users & accounts** asks how to match the file's accounts to this
install's. **Keep this install's first admin** (the default) matches by username
and never changes the account the install started with. **Match by username**
changes it only if the file has an account with its username. **Restore** lets
the file's first admin replace it, for a backup of this same install. An account
that gets another password from the file is signed out, yours included; the
import says so before it runs.

## Back up

Run it before every update and on a schedule:

```bash
./scripts/backup.sh
```

Each backup it makes is recorded in Helprr: **Settings → Backup & Restore** shows admins
when the last one was, in amber when there is none or it is more than a week old. Backups
made in Helprr are recorded there too; backups made any other way are not.

To run it on a schedule, add a line like this to the crontab of the user that runs
Docker (`crontab -e`), with your Helprr folder in place of the example; it backs up every
night at 03:00 (the `PATH` lets cron find `docker` on a Mac too):

```bash
0 3 * * * cd /path/to/helprr && PATH=/usr/local/bin:/usr/bin:/bin ./scripts/backup.sh >> backup.log 2>&1
```

The no-clone quick start installs this helper under `scripts/` with mode `0700`.
If it is missing (an install from only the Compose file, or an older one), download it:

```bash
mkdir -p scripts
curl -fsSL -o scripts/backup.sh https://github.com/SaiBarathR/helprr/releases/latest/download/backup.sh
chmod 700 scripts/backup.sh
```

Stable backups default to `backups/stable/`. Use
`./scripts/backup.sh --output-dir /path/to/protected/storage` for a different local or
mounted destination. Use `./scripts/backup.sh --dev` only for the standalone
development stack; it explicitly selects `.env.dev`, `docker-compose.dev.yml`, and
`helprr-dev-db` and defaults to `backups/development/`. The helper never stops,
restarts, updates, or migrates containers and never overwrites an existing dump.

After a new dump passes validation, the helper keeps the newest 10 of its own dumps
in that directory and deletes older ones. Use `--keep N` to keep a different number,
or `--keep 0` to keep every dump. Only files it names
`helprr-pre-upgrade-<timestamp>.dump` (`helprr-dev-pre-upgrade-` with `--dev`) are
counted or removed; other files in the directory are left alone, and only dumps older
than the one just written are removed. When the Compose file has `helprr-init`, each dump
gets a `<same name>.secrets.tar` beside it (0600), pruned with it; restore the two together.

:::caution
Dumps contain your service API keys and users' password hashes. Treat backup
files as secrets: restrict permissions and encrypt them wherever they are
stored. Archive validation catches malformed or truncated output at creation time,
but it is not a restore test. Periodically restore into an isolated environment and
retain an off-host copy according to your own recovery needs.
:::

## Back up from Helprr

Admins can also back up the database from **Settings → Backup & Restore**, without a
shell: **Back up now**, or a daily or weekly backup under **Scheduled backups**, at an
hour in the time zone set in Helprr's settings. Each one is a `pg_dump` custom-format
file, checked with `pg_restore --list` before it is kept, named
`helprr-backup-YYYYMMDD-HHMMSS.dump` (UTC) with mode `0600`. They go to the
`helprr-backups` volume (`/app/backups` in the container), which the page lists by name
and size. Helprr never offers them for download: copy them off the server as below.
**Keep** keeps the newest 7 of them (by default) and removes older ones after each new
backup; other files in the folder are left alone. Each backup, and each one that failed, is in **Settings →
Operation audit → Security**.

Admins get a push (the **Database Backup** event, under **Services** in each device's
notification settings) when a scheduled backup fails, and, with or without a schedule,
when the last backup, from Helprr or `backup.sh`, is older than **Alert when older
than** (7 days by default; at most one reminder a day; **Never** turns it off). An
install with no backup recorded at all gets one reminder, once its first account is
older than the alert, and no more until a backup is recorded.

A schedule turned on, or moved to an earlier hour, after that hour has passed today
starts at the next scheduled time, not at once. If the server was down at the hour, the
backup still runs once it is back, later that day.

:::note
A backup made in Helprr holds the database only. Keep a copy of `.env` too, and of the
secrets Helprr made itself: run `backup.sh` once, which saves them beside its dump as a
`.secrets.tar`. They are made once and never change, so that one copy stays good.
:::

The PostgreSQL client in Helprr's image is version 16, like the bundled database. With
your own PostgreSQL server of a newer major version (`DATABASE_URL`), backups from Helprr
fail: use that server's own backups.

To copy a backup out of the container, for example to keep it off the host (Helprr may
be running or stopped; the copy is yours, with mode `0600`):

```bash
docker compose cp helprr:/app/backups/helprr-backup-YYYYMMDD-HHMMSS.dump .
```

**Backup folder not mounted** on the page means the Compose file is older than backups
in Helprr. Without the folder Helprr makes no backup, since it would be lost with the
container on the next update. Take the release's `docker-compose.yml` as in
[Update](/helprr/maintain/update/), or add these lines yourself: the volume under
`helprr` and under `helprr-init` (which gives a new folder to the app's user), and its
name at the end:

```yaml
services:
  helprr-init:
    volumes:
      - helprr-backups:/app/backups
  helprr:
    volumes:
      - helprr-backups:/app/backups
volumes:
  helprr-backups:
    name: helprr-backups
```

To keep the backups in a folder on the host instead, such as a mounted share, put its
path in place of `helprr-backups` in both service lines. A folder that Docker has just
made is given to the app's user (`1001`) as Helprr starts; any other folder must be
writable by that user, or the page says **Backup folder not writable**. On a network
share the mount options, not Helprr, decide the files' mode.

## Keep a copy off the host

A dump that exists only on the Docker host is lost
with the host. Either write it straight to storage that lives elsewhere, or copy it
there after it is written:

- **Mounted storage.** Mount a share or disk that belongs to another machine (for
  example over NFS, or an external drive) and point the helper at it. The helper
  creates the directory if needed, restricts it to `0700` and each dump to `0600`,
  and refuses a symlinked path, so use a mount that keeps Unix permissions:

  ```bash
  ./scripts/backup.sh --output-dir /mnt/offsite/helprr
  ```

- **Copy after writing.** Keep the default `backups/stable/` and copy new dumps to
  another machine. Encrypt first, so the copy is protected wherever it lands, for
  example with [age](https://github.com/FiloSottile/age) and a recipient key kept
  off the host:

  ```bash
  dump=backups/stable/helprr-pre-upgrade-YYYYMMDD-HHMMSS.dump
  for file in "$dump" "${dump%.dump}.secrets.tar" .env; do
    age -r "$BACKUP_RECIPIENT" -o "$file.age" "$file" &&
      scp "$file.age" backup-host:/srv/backups/helprr/
  done
  ```

  The dump and its secrets keep their timestamped names, so a new one never replaces
  an older one; `.env.age` holds the latest `.env`. Each is copied only once encryption
  has succeeded.

The helper prunes only the directory it writes to, so prune copies made elsewhere
yourself. Before relying on an off-host copy, restore one into an isolated
environment as described above.

## Restore over an existing install

For example, to roll back after a bad change.
When rolling back an upgrade, first set `HELPRR_VERSION` in `.env` back to the
version that wrote the dump. For a backup made in Helprr, first copy it out of the
container (above) and use that copy as `dump` below; it has no `.secrets.tar`. Then check
that the backup reads in full, before anything changes:

```bash
dump=backups/stable/helprr-pre-upgrade-YYYYMMDD-HHMMSS.dump
docker compose exec -T helprr-db pg_restore --exit-on-error --file=/dev/null < "$dump" &&
  { [ ! -e "${dump%.dump}.secrets.tar" ] || tar -tf "${dump%.dump}.secrets.tar" >/dev/null; } &&
  echo "The backup reads in full"
```

If the `helprr-secrets` volume was lost or replaced and the dump has a `.secrets.tar`
beside it, put the secrets back first, with Helprr, the worker and Redis stopped (Redis
reads its password only as it starts), then refresh the copies (the `run` uses
`helprr-init`, which has the volume mounted and runs as root):

```bash
docker compose stop helprr helprr-twitch-worker helprr-redis &&
  docker compose run --rm --no-deps -T --entrypoint tar helprr-init -C /secrets -xf - < "${dump%.dump}.secrets.tar" &&
  docker compose run --rm --no-deps helprr-init &&
  docker compose up -d helprr-redis
```

If the volume was lost with no `.secrets.tar`, Helprr made its database password and
`.env` has no `POSTGRES_PASSWORD`, the database still expects the old password. Give it
the new one (sessions end and stored tokens must be entered again):

```bash
docker compose exec -T helprr-db psql -q -U postgres <<'SQL'
\set pw `cat /helprr-auth/postgres_password`
ALTER USER postgres PASSWORD :'pw';
SQL
```

Then restore the database. It is recreated before the restore:
`pg_restore --clean` drops only what is in the dump, so tables a newer release's
migrations added would stay behind and break the next upgrade. The whole dump
is read again and each step runs only if the one before it succeeded, so a
missing, damaged or truncated dump stops before anything is dropped. The last step
starts Helprr, then the worker if you use it:

```bash
docker compose exec -T helprr-db pg_restore --exit-on-error --file=/dev/null < "$dump" &&
  docker compose stop helprr helprr-twitch-worker &&
  docker compose exec -T helprr-db dropdb -U postgres --if-exists --force helprr &&
  docker compose exec -T helprr-db createdb -U postgres helprr &&
  docker compose exec -T helprr-db pg_restore -U postgres --exit-on-error -d helprr < "$dump" &&
  docker compose up -d --no-build --no-deps --wait helprr &&
  docker compose up -d --no-build
```

A database user you added yourself stays, but permissions you changed on Helprr's
database or tables, granted or revoked, are not in the dump: note them before you
restore, and set them again right after it, as in the example under
[Move to a new machine](#move-to-a-new-machine-or-recover-from-a-lost-one).

## Move to a new machine, or recover from a lost one

Restore onto a fresh host, before Helprr has started there: with
[the installer](/helprr/install/one-command/), add `--no-start`; with
[Step by step](/helprr/install/manual/), stop before **Start**. If it has started
already on this new machine, and holds nothing you need, delete what it made with
`docker compose down -v` first (it deletes Helprr's database, its secrets and the backups
made in Helprr; never run it on an install you want to keep): restored under a running Helprr, the database misses the newer version's changes,
and the new install's own passwords no longer match the restored ones.

```bash
# 1. Set up the deployment files and .env, as above. Then, in the new .env:
#    - JWT_SECRET: the value from the old install's .env. Only if the old install had
#      none there, leave it empty (setup-env.sh writes a new one: delete it); the
#      .secrets.tar then holds it. With any other value everyone is signed out and
#      stored sign-ins and tokens cannot be read.
#    - VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY: as in the old .env, empty if empty there.
#    - HELPRR_ADMIN_USERNAME: as in the old .env if it was set; at the start the first
#      admin is renamed to it.
#    - POSTGRES_PASSWORD and REDIS_PASSWORD: keep the new ones.
#    APP_PASSWORD never overwrites an existing password.
# 2. Put back the secrets Helprr made itself, if the dump has a .secrets.tar beside it:
docker compose run --rm --no-deps -T --entrypoint tar helprr-init -C /secrets -xf - < backups/stable/helprr-pre-upgrade-YYYYMMDD-HHMMSS.secrets.tar
docker compose run --rm --no-deps helprr-init
docker compose up -d --wait helprr-db
docker compose exec -T helprr-db pg_restore -U postgres --clean --if-exists -d helprr < backups/stable/helprr-pre-upgrade-YYYYMMDD-HHMMSS.dump
docker compose up -d
```

The restored database already contains the applied-migrations history, so the
app boots without re-running old migrations. Restore with the **same or newer**
Helprr version than the one that produced the dump.

The dump holds Helprr's database only. A database user you added yourself, such as one
a monitoring exporter signs in with, lives outside it, and so do permissions you changed
on Helprr's database or tables, granted or revoked. Create the user again on the new
install with the same name and password (the app that signs in still has them), and set
those permissions again. Run
`docker compose exec helprr-db psql -U postgres -d helprr`, then for example:

```sql
CREATE ROLE metrics_exporter LOGIN PASSWORD 'the same password';
GRANT pg_monitor TO metrics_exporter;
-- only if it could read every table before (Helprr's tables hold API keys and
-- password hashes); otherwise grant only the tables it had:
GRANT SELECT ON ALL TABLES IN SCHEMA public TO metrics_exporter;
-- and a revocation you had made, such as:
REVOKE CONNECT ON DATABASE helprr FROM PUBLIC;
```
