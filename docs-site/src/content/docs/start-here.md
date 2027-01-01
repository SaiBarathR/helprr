---
title: Start here
description: What you need before you install Helprr, and which way to install it.
---

Helprr runs in Docker on a computer at home, next to the apps it talks to. You open it
in a browser, or add it to your phone's home screen to get push notifications.

## What you need

- A computer that stays on, with Docker Engine and the Compose plugin: Docker Compose
  2.18 or newer (`docker compose version`; current releases are 5.x), on a Docker Engine
  release Docker still supports.
- For Helprr with its database and Redis: 2 processor cores and 2 GB of memory. With
  1 core and 1 GB, pages still open in a second or two with 3,000 films, 260 series and
  600 torrents, but there is no memory to spare: several large jobs at the same moment can
  use it up. 8 GB of disk space, so an update fits beside the version you run; more for
  backups.
- At least one of Sonarr, Radarr, Lidarr, qBittorrent, Prowlarr, Jellyfin or Seerr.
  Helprr finds them on your network, or you type their address and API key.
- For push notifications on an iPhone: iOS 16.4 or later (Helprr supports the latest
  two major versions, today iOS 26 and 27), and Helprr reached over HTTPS.

Podman and rootless Docker are not tested. Podman before 5.3 rejects the Compose file's
`host-gateway` entry.

## Choose how to install

| You want | Use |
| --- | --- |
| Your own files and steps, from three questions | [Your setup, step by step](/helprr/install/configurator/) |
| To look around first, with fake apps and nothing to set up | [Try the demo](/helprr/install/demo/) |
| The quickest install on Linux or a Mac | [One command](/helprr/install/one-command/) |
| To install from Portainer's web pages | [Portainer](/helprr/install/portainer/) |
| To install from CasaOS's dashboard | [CasaOS](/helprr/install/casaos/) |
| To install and update from Runtipi's app store | [Runtipi](/helprr/install/runtipi/) |
| To install on TrueNAS, with snapshots for backups | [TrueNAS](/helprr/install/truenas/) |
| To install on Proxmox VE, in a container of its own | [Proxmox VE](/helprr/install/proxmox/) |
| To install on a Windows PC, with Docker Desktop | [Windows](/helprr/install/windows/) |
| To install on a Mac, with OrbStack or Docker Desktop | [Mac](/helprr/install/macos/) |
| To paste a Compose file into another web form | [Only the Compose file](/helprr/install/compose-only/) |
| To see and choose every step | [Step by step](/helprr/install/manual/) |

Each one ends the same way: open Helprr, [create your admin](/helprr/first-run/), and
[connect your apps](/helprr/connect/).

:::caution[Built with AI]
Helprr was built with AI-assisted development, mainly Codex, Claude/Opus and Gemini.
Its features are tested in daily use on a real setup, but it is a personal self-hosted
project. It is not affiliated with, endorsed by, or a replacement for any
service it connects to.
:::
