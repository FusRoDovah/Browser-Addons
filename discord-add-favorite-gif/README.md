# Add to Discord Favorite GIFs

Brave / Chrome extension (Manifest V3). Right-click any GIF and add it straight to your Discord
favorite GIFs (the ⭐ tab in the GIF picker) without sending it anywhere.

## Install (Brave)

1. Open `brave://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick this `discord-add-favorite-gif` folder.
3. Be logged in to Discord at https://discord.com/app in a tab. If no Discord tab is open, the
   extension opens one in the background for a few seconds and closes it again.

## Use

- **Right-click** a GIF, a video, a link to a GIF, or anywhere on a Tenor/Giphy page, then pick
  **Add to Discord favorite GIFs**. A notification says whether it worked.
- Or click the extension icon and **paste a link**.

What it can add:

| You give it | Saved as |
|---|---|
| `tenor.com/view/...` page or link | Tenor favorite (MP4 + page link), same as Discord does it |
| `giphy.com/gifs/...` or a Giphy media link | the Giphy GIF |
| A GIF in a tweet on x.com / twitter.com (right-click the GIF) | the GIF's MP4 from `video.twimg.com` |
| A tweet link (`x.com/.../status/...`, also fxtwitter/vxtwitter) | that tweet's GIF, looked up through Twitter's public embed service |
| Any direct `.gif`, `.webp`, `.png`, `.mp4`, `.webm` link | that file |

Twitter only: after installing or updating, reload any open x.com tabs once so the addon can see
which GIF you right-click. Tweet videos (not GIFs) are refused on purpose.

The new GIF goes to the top of your favorites. If it's already a favorite, nothing changes.
The Discord app (desktop and phone) picks up the change through its normal settings sync. If it
doesn't show right away, reload Discord (Ctrl+R).

## How it works

Discord keeps favorite GIFs in your "frecency" user settings (`/api/v9/users/@me/settings-proto/2`,
a protobuf). The extension reads that blob in your Discord tab, adds one entry to the
`favorite_gifs` map, and saves it back. Every other setting is copied byte for byte. If the
settings change in between (for example you used an emoji), Discord says "out of date" and the
extension re-reads and merges again.

Your login token is only used inside the discord.com tab and is never stored or sent anywhere else.

## Safety / pacing

This writes to your account through Discord's private API, which Discord's rules count as
automation. To keep the risk low, the extension adds one GIF per click, waits at least 4 seconds
between saves, and refuses to queue more than 3 at a time. There is no bulk import on purpose.

## Troubleshooting

- **"Couldn't find your Discord login"**: open discord.com/app, log in, reload the tab, try again.
- **HTTP 400 / other errors**: the notification shows Discord's reply. For more detail open
  `brave://extensions` → this extension → **service worker** → Console.
- The size of the GIF is read from the page or the file. If it can't be read it falls back to
  498×280, which only affects how the tile is shaped in the picker.
