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
approval**. The number on **Requests** in the menu counts those together with the ones
waiting in Seerr, for people who may approve. A member can have 50 requests waiting, and can't ask twice for what already
waits. They can choose only a server, quality profile, folder and tags that Seerr offers. When
you approve, the sheet marks a choice that is gone: pick another profile or folder, or
Seerr's default, and remove the tag. A request for a server that is gone goes to the default
one. Approving also approves other members' waiting requests for the same title in the same
version, normal or 4K; for a series, only those whose seasons are all covered. Seerr keeps the
request under the first member, so only that member hears later that the title is available.

Once Seerr is connected, **Settings → Instances** lists the Sonarr and Radarr it sends
requests to, ready to add.
