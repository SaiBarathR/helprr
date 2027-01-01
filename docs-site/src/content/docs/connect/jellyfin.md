---
title: Jellyfin
description: Connect Jellyfin to Helprr.
---

**Usual port:** 8096. **Key:** an **admin API key**, from Jellyfin's **Dashboard → Advanced → API Keys**.

**What it adds:** Libraries and watch status, watching in Helprr, active sessions and devices, playback statistics, and server tasks.

In **Settings → Instances**, open **Jellyfin** under **Services**. Enter the address
([which one?](/helprr/connect/#which-address-to-use)) and the key, then **Test**, and
**Save** once it works.

After **Test**, choose the **Primary Default User**: the Jellyfin user whose libraries
Helprr shows for admins.

Each person who watches in Helprr connects their own Jellyfin account, so what they
watch is saved to their account: signing in with **Sign in with Jellyfin** does it, and
anyone with a Helprr password can do it in **Settings → Account**, which asks for that
password as well as the Jellyfin one. See
[People and permissions](/helprr/people/).

Statistics need Jellyfin's **Playback Reporting** plugin. **History** and **Stats** on the
Jellyfin page show only to people with the **View playback analytics** permission; **Users**
needs **View active sessions** as well.
