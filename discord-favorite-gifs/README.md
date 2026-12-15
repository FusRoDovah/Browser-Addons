# Discord Favorite GIFs Downloader

A Brave/Chrome/Edge extension (Manifest V3) that reads the GIFs in your Discord **Favorites** tab from the logged-in Discord web client and downloads them all into one folder.

## Install in Brave

1. Open `brave://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder (`discord-favorite-gifs`).
4. Pin the extension (puzzle icon in the toolbar, then the pin next to "Discord Favorite GIFs Downloader").

## Use

1. Open https://discord.com/app in a tab and make sure you're logged in.
2. Click the extension icon, then **Open GIF extractor**.
3. Click **Load my favorites**. All your favorites show up as a grid, newest first.
4. Click cards to deselect any you don't want, then **Download all**.
5. By default you get **one ZIP file**, `Downloads/Discord Favorite GIFs.zip`, with every GIF numbered in favorites order. That's a single download, so at most one save prompt.
   Switch "Save as" to **Separate files** to get loose files in `Downloads/Discord Favorite GIFs/` instead.
   Big collections are split into parts of up to 2.5 GB each (`Discord Favorite GIFs - part 1.zip`, `part 2`, ...), since a ZIP can't be larger than 4 GB.
   Any GIF that couldn't be fetched is listed in `_failed.txt` (inside the ZIP, or in the folder).

Other buttons: **Export list (JSON)** saves every favorite's link and size, **Copy URLs** copies the media links.

## Notes

- **Tenor GIFs:** Discord saves Tenor favorites as MP4 videos. With "Save Tenor GIFs as .gif" on, the extension gets Tenor's real .gif for each one. It converts the link directly when it can (new and old Tenor link styles, media/media1/c.tenor.com), and otherwise reads the GIF's tenor.com page to find the .gif. Only if every .gif link fails does it save the .mp4. Each card shows which format it saved. GIFs are much bigger than MP4s: untick this option if the download is too large.
- **Old uploaded GIFs:** Discord attachment links expire. With "Refresh expired Discord attachment links" on, the extension asks Discord for fresh links before downloading. Links to sites that have deleted the GIF will still fail; those cards show "failed".
- **Save prompts:** ZIP mode gives one prompt per ZIP part. To get none at all, turn off Brave's "Ask where to save each file before downloading" (brave://settings/downloads). Only "Separate files" mode would prompt per file if Brave's "Ask where to save each file" setting is on.
- **Extra permission:** the extension reads the GIF files directly. Discord, Tenor and Giphy are allowed already; if a favorite comes from another site, Brave asks once for permission to read it.
- **Keep the extractor tab open** until the status line says everything is saved: big ZIP parts take a while to write.
- **Privacy:** the extension uses your Discord login only inside the discord.com tab to call Discord's own API (the same request the Discord app makes to load favorites). The token is never stored, never shown to the extension page, and never sent anywhere else.
- This relies on Discord's internal web API, so a Discord update could break it. If "Load my favorites" stops working, reload the Discord tab first.
