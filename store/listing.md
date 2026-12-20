# Chrome Web Store submission: what to paste where

Field names are from memory of the Developer Dashboard and may be worded slightly differently on screen.

## Before you upload

1. Build the zip (the store rejects the `key` line in the manifest, and this removes it):
   ```bash
   bash scripts/build-store-zip.sh
   ```
   Upload `dist/clipsnatcher-<version>.zip`.
2. Store users get the copy helper from the GitHub release (pushing the version tag publishes it with `clipsnatcher-helper-macos.zip` and `clipsnatcher-helper-windows.zip`), and the store copy's Settings page shows them the download and the command with its own ID. To use the helper with the store copy on your own computer from this project instead, install it for the store ID the dashboard shows (32 letters):
   ```bash
   bash native-helper/install.sh <store-extension-id>
   ```
   On Windows, in PowerShell:
   ```powershell
   powershell -ExecutionPolicy Bypass -File native-helper\windows\install.ps1 <store-extension-id>
   ```
   To keep using the unpacked copy as well, pass both IDs.
3. Images are in this folder: `screenshot-1-history.jpg`, `screenshot-2-filter.jpg`, `screenshot-3-popup.jpg` (1280×800) and `promo-small-440x280.jpg`. The sample entries in them are made up.

The title and summary are read from the manifest, so there is nothing to paste for those.

## Store listing tab

**Description** (for 1.8.0)

```
ClipSnatcher saves videos from X (Twitter), Reddit, Facebook, Instagram and Bluesky posts to your computer and keeps a searchable history of what you saved.

THREE WAYS TO SAVE
• Hover over a video and click the Save button that appears
• Right-click a video or a post link
• Open the extension and paste a post link, or up to 20 at once. They keep saving even if you close the popup. (X links save while the post is open in an x.com tab.)

SEARCHABLE HISTORY
Every saved video is listed with its post title, author, site and date. Search by title, author, site, link or your own notes, and star your favorites. Sort by newest, oldest, largest or title, and see how much disk space your videos take. Click a thumbnail to play the video, or show it in its folder, open the original post, download it again, or remove it with Undo. Rows show live download progress and say plainly when something failed, and Retry failed tries every failed download again.

SIZE THAT FITS
Choose the best quality, a smaller version, or the best version under a size you pick, so a clip fits your chat app's upload limit. Need one clip small just this once? The popup's size-limit button saves it under your limit without changing the setting. History shows the quality each video was saved at. Already saved a post? ClipSnatcher tells you instead of saving it twice.

EASY TO FIND
Videos are saved straight into your Downloads folder and named after the post. Prefer a ClipSnatcher folder with a subfolder per site? Turn it on in Settings. Or name files your way with a template such as {date} {author} - {title}.

REDDIT VIDEOS WITH SOUND
Reddit stores video and audio separately. ClipSnatcher joins them on your computer without re-encoding, so quality is unchanged.

NOTHING FAILS UNNOTICED
If a save fails while you're looking elsewhere, the toolbar icon shows a red count until you open ClipSnatcher, which says what went wrong. You can also turn on system notifications for this.

PRIVATE BY DESIGN
• No accounts, no analytics, no tracking
• No servers: the extension talks only to the site hosting the post you chose
• Instagram saves use your Instagram login in this browser; nothing is sent anywhere else
• Your history is stored only in your browser. Back it up to a file, restore it on another computer, or clear it (with Undo)

OPTIONAL: COPY A VIDEO TO THE CLIPBOARD (macOS and Windows)
A small optional helper lets you copy a saved video and paste it straight into Discord and other chat apps. ClipSnatcher's Settings page links to the download and shows the one command to install it.

Only save videos you have the right to download. ClipSnatcher does not work with YouTube.
```

| Field | Value |
|---|---|
| Category | Tools |
| Language | English |
| Store icon | `extension/icons/128.png` |
| Screenshots | the three `screenshot-*.jpg` files |
| Small promo tile | `promo-small-440x280.jpg` |
| Homepage URL | `https://github.com/AES256Afro/ClipSnatcher` |
| Support URL | `https://github.com/AES256Afro/ClipSnatcher/issues` |
| Mature content | No |

## Privacy practices tab

**Single purpose**

```
Save videos from social media posts (X, Reddit, Facebook, Instagram, Bluesky) to the user's computer and keep a local, searchable history of those downloads.
```

**Permission justifications** (one box each)

| Permission | Paste this |
|---|---|
| downloads | `Saves the video the user chose into their Downloads folder and tracks whether the download finished.` |
| downloads.open | `Lets the user play a saved video from the history list by clicking Play.` |
| storage | `Stores the user's settings and their download history locally in the browser.` |
| unlimitedStorage | `The local history includes a small thumbnail per saved video, which can exceed the default storage limit over time.` |
| contextMenus | `Adds "Save video" items to the right-click menu on videos and post links.` |
| offscreen | `Reddit serves video and audio as separate files. An offscreen page joins them locally into one MP4 and hands it to the downloads system.` |
| scripting | `When the extension is installed or updated, adds its Save-button script again to X, Reddit, Facebook, Instagram and Bluesky tabs that were already open, so Save keeps working without the user refreshing the page. When the user saves an X post, runs a packaged read-only function in an open x.com tab to read that post's video addresses from the page (X's embed endpoint no longer answers extensions). It only runs code packaged in the extension, only on those sites, and never runs remote or page-supplied code.` |
| activeTab | `When the user picks "Save video" from the right-click menu on another website, reads that page's title so the saved file gets a useful name.` |
| notifications (optional) | `Shows a system notification when a save the user started fails out of sight (for example a Reddit merge that fails after the tab was closed). It is an optional permission, requested only when the user switches notifications on in Settings.` |
| nativeMessaging (optional) | `Talks to an optional helper the user installs themselves, which copies a saved video file to the clipboard. It is an optional permission, requested only when the user switches the helper on in Settings.` |

**Host permission justification**

```
The extension needs access to x.com, twitter.com, reddit.com, facebook.com, instagram.com, bsky.app and their media hosts (twimg.com, redd.it, fbcdn.net, cdninstagram.com, video.bsky.app), plus Bluesky's public API (public.api.bsky.app) and account directory (plc.directory), to show a Save button on videos, look up the video file for the post the user chose, and download it. When the user opens the popup on one of these sites, it reads that tab's address to pre-fill the link field. If a post's video is hosted somewhere else, the extension asks the user before downloading from that host.
```

| Field | Value |
|---|---|
| Remote code | No, I am not using remote code |
| Data usage | Leave every box unchecked (history stays in the browser and is never transmitted) |
| Certifications | Tick all three |
| Privacy policy URL | `https://github.com/AES256Afro/ClipSnatcher/blob/main/PRIVACY.md` |

## Distribution tab

| Field | Value |
|---|---|
| Payments | Free of charge |
| Visibility | Public (or Unlisted to share by link only) |
| Regions | All regions |

## Test instructions tab

```
No login is needed for the basic test.
1. Click the ClipSnatcher toolbar icon.
2. Paste this Bluesky link and click Save: https://bsky.app/profile/bsky.app/post/3n4pwhcnzok2b
3. The video downloads to the Downloads folder, named after the post.
4. Click the clock icon in the popup to open the history page and search for "editing".
5. X: open https://x.com/elonmusk/status/1585341984679469056 in a tab, hover over the video and click the Save button that appears. X no longer gives its posts to extensions directly, so ClipSnatcher reads the post from that open x.com tab (with a packaged, read-only function); this is what the scripting permission is used for.
6. Optional permission: open Settings, and under "When something goes wrong" tick "Also show a system notification". Chrome asks for the notifications permission only then.
7. Size limit: paste the Bluesky link again and click "Under 10 MB" (it shows the limit set in Settings). It says the post was saved before; choose "Save again" to save the version under that size.
Instagram saves need an Instagram login and are not required for this test. The native messaging helper is optional and not required for any of the above.
```

## Account tab (once per developer account)

| Field | Value |
|---|---|
| Contact email | Your email, then click the verification link Google sends (publishing is blocked until it is verified) |
| Trader / non-trader declaration | Non-trader (free, no ads, no payments) |

## Things to know

- Approval is not guaranteed. The store explicitly bans YouTube downloaders, which this is not, but reviewers can still reject video downloaders, and broad site access slows review.
- The developer account has a one-time $5 fee.
