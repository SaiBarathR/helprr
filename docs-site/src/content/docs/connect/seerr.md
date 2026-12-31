---
title: Seerr
description: Connect Seerr to Helprr.
---

**Usual port:** 5055. **Key:** in Seerr (Overseerr or Jellyseerr), **Settings → General → API Key**.

**What it adds:** Requests: who asked for what, approving and declining, and asking for new titles.

In **Settings → Instances**, open **Seerr** under **Services**. Enter the address
([which one?](/helprr/connect/#which-address-to-use)) and the key, then **Test**, and
**Save** once it works.

A member's request waits in Helprr for approval, unless they have **Request without
approval**. A member can have 50 requests waiting, and can't ask twice for what already
waits. They can choose only a server, quality profile, folder and tags that Seerr offers. If
one of these is gone when you approve, the sheet marks it and asks for another, or for
Seerr's default.

Once Seerr is connected, **Settings → Instances** lists the Sonarr and Radarr it sends
requests to, ready to add.
