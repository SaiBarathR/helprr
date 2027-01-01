---
title: Uninstall
description: Remove Helprr, with or without its data.
---

```bash
docker compose down          # stops and removes containers; your data volumes remain
docker compose down -v       # ⚠ ALSO DELETES all data, and the backups made in Helprr
docker image rm ghcr.io/saibarathr/helprr:stable   # or your pinned :X.Y.Z tag
```

:::danger
`docker compose down -v` permanently deletes all application data: every user,
connection, watchlist and history row, the secrets Helprr made, and the backups made
in **Settings → Backup & Restore**. There is no undo. To keep a backup, copy it out of
Helprr first ([Back up from Helprr](/helprr/maintain/backup/#back-up-from-helprr)), or
run `./scripts/backup.sh`, which writes to the Helprr folder.
:::

If you keep the data, keep the Helprr folder too: its `.env` holds the passwords the
data was made with. To use Helprr again, run `docker compose up -d` in that folder.

The commands leave the Helprr folder itself (`.env`, `backups/`) and, if you used the
Twitch or YouTube worker, the downloaded videos and the worker's image. Delete those
yourself if you no longer want them.
