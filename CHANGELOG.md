# Changelog

All notable changes to ClipSnatcher. Versions match `extension/manifest.json`.

## 1.8.0 (2026-12-20)

- **X saves work again.** X now refuses the embed request ClipSnatcher used (every save failed with "X returned an error (403)"). ClipSnatcher now reads the post from your open x.com tab, where X has already loaded it. A pasted X link works when that post is open in a tab; otherwise the message says to open it on x.com first.
- **Instagram.** Save reels and video posts, including each video of a carousel, with the hover button, the right-click menu or a pasted link. Uses your Instagram login in this browser, so you must be logged in.
- **Bluesky.** Save the video of a Bluesky post (or of the post it quotes). The file saved is the one the author uploaded, with sound.
- **Saves go straight into Downloads by default.** New installs no longer use a `ClipSnatcher/X`, `ClipSnatcher/Reddit` folder layout. Settings → Folder and "Separate subfolder per site" bring it back. Settings you already saved are kept.
- **US spelling in the interface.** History, Settings and the star button say "favorites", a canceled download reads "Canceled", and the sort menu says "Title A to Z".
- Chrome asks to approve the new site access (Instagram, Bluesky) when this version installs.

## 1.7.1 (2026-11-29)

- **Error messages in the popup are shown in full.** Long ones, like the YouTube message, were cut off after three lines.

## 1.7.0 (2026-11-29)

- **Save small, just this once.** The popup has an **Under N MB** button next to Save: it saves that link (or links) at your size limit without changing the Quality setting.
- **History shows the quality saved**, next to the size: `720p · 8.0 MB`. For videos saved from now on.
- **Sort history** by newest, oldest, largest or title, and see how much disk space the listed files take.
- **Retry failed** in history tries every failed download again, one after another. Ones that now come from another site are left for you to confirm on their row.
- **File-name templates.** Settings → File name takes a template such as `{date} {author} - {title}`, with `{author}`, `{title}`, `{id}`, `{site}` and `{date}`. Empty keeps the usual name.
- **Portrait thumbnails** show the middle of the picture instead of the top.
- **Dark mode:** the X badge in history is readable again.
- **YouTube links get a clear answer.** Pasting a YouTube link, saving from a YouTube tab with the shortcut, or right-clicking a YouTube video now says ClipSnatcher doesn't save YouTube videos because the Chrome Web Store doesn't allow YouTube downloaders. Before, it said the site "isn't supported yet". Other unsupported sites no longer say "yet" either.
- **Faster saves with a long history.** Saving a video now writes history twice instead of three times, and updates that change nothing aren't written at all. With 5,000 videos in history, the reply to a save went from about 0.7 to 0.45 seconds on the test computer. The file's location is recorded when the download finishes.
- Thumbnails free their memory as soon as they are made.
- For developers: `node browser-tests/run.mjs perf` measures opening, searching and saving with 50 and 5,000 videos; the numbers and the decision to keep history in `chrome.storage.local` are in `docs/performance.md`.

## 1.6.0 (2026-11-25)

- **Problems don't go unseen.** If a save fails while you're looking elsewhere (a Reddit merge that fails after you closed the tab, a download that breaks half-way), the toolbar icon now shows a red count until you open ClipSnatcher or its history, which list what went wrong. Before, the badge flashed for four seconds and the popup only mentioned the last result for 90 seconds.
- **Optional system notifications** for those problems, switched on in Settings. Chrome asks for the new optional `notifications` permission only then. Clicking a notification opens history.
- **Pasted links keep saving when the popup closes.** Several links pasted at once are now saved by the background worker, so clicking outside the popup no longer stops the rest. The popup shows progress, and the summary when you next open it.
- **Copy helper without the project.** If you installed ClipSnatcher from the Chrome Web Store, Settings now links to a helper download for macOS or Windows on the project's GitHub releases and shows the one command to run, with your copy's ID already in it. Before, it assumed you had the project's source code on your computer.
- **Clear history can be undone** until Chrome closes. The confirmation also suggests a backup for a copy that lasts.

## 1.5.2 (2026-11-25)

- **One Save button per video, always.** A tab that was loading at the moment ClipSnatcher was installed or updated could end up with two copies of the page script, showing two Save buttons and every notice twice. A second copy now stays out while a working one is there.
- **"Copy when saved" works the same for Reddit videos.** Whether a save is copied is now decided when it starts, for every kind of video. Before, a Reddit video checked the setting only when its merge finished, and skipped the limit that stops a web page from replacing the clipboard more than once every 10 seconds.
- **Restoring a backup can't fill the disk.** Thumbnails in a backup are limited to the size ClipSnatcher itself makes (with room to spare), and restoring stops adding pictures once storage reaches 100 MB. The entries themselves are always restored.
- **Right-click on a streamed video elsewhere** now says the site streams its video, so there's no single file to save, instead of telling you to open "the post itself".
- **Facebook:** the Save button now works on `/video.php?v=` and `/watch/live/?v=` pages, which the right-click menu already handled.
- **Copy the last saved video** (the shortcut) skips videos whose file was deleted and copies the newest one still there.
- **Settings:** two changes made at nearly the same moment (a toggle clicked as the folder name saves) no longer drop one of them.
- **Toolbar badge:** a result shown right after another now stays up for its full four seconds.
- **Welcome page:** no longer asks you to reload tabs that were already open (unnecessary since 1.5.1), and describes what leaves your computer accurately.
- Notices shown inside X, Reddit and Facebook pages now receive only their text, not the rest of the save's details.
- The privacy policy now lists the `scripting` permission added in 1.5.1, and names every permission as Chrome does.
- For developers: the rules that decide what a web page may ask for, which hosts need a yes, and what counts as saved before now live in `extension/lib/trust.js` with their own tests. `npm run check` fails if a permission isn't explained in PRIVACY.md and the store listing, or if the development extension ID no longer matches the manifest key. `npm run typecheck` checks the JavaScript against its JSDoc types, and runs on every push. CI's actions are pinned to exact commits, with Dependabot proposing updates. The Reddit merge queue has its own module and tests (`lib/slots.js`), and every "Download started" message comes from one place.

## 1.5.1 (2026-11-19)

- **No more "Refresh this page" after an update.** When ClipSnatcher is updated or reloaded, tabs that were already open on X, Reddit or Facebook kept an old copy of the page script that could no longer reach the extension, so Save failed until the page was refreshed. ClipSnatcher now adds a fresh copy to those tabs, and the old one removes its button and steps aside. This needs Chrome's `scripting` permission, which adds no new warning: the sites it can touch are unchanged.
- If a save can't be started for any other reason, the button now shows that reason instead of always blaming an update.

## 1.5.0 (2026-11-18)

- **Copy on Windows:** the copy helper now has a Windows version, so **Copy**, "copy when saved" and the copy-last-video shortcut work there too. It puts the saved video on the clipboard the same way Ctrl+C in File Explorer does, ready to paste into Discord. Install it by double-clicking `native-helper\windows\install.cmd` (no admin rights needed); it works for Chrome, Edge and Brave. Settings shows the Windows instructions and the exact command on Windows.
- **Copy shortcut on Windows is Alt+Shift+D.** Chrome on Windows doesn't allow Alt+Shift+C, so until now the copy shortcut had no key there. macOS keeps Alt+Shift+C.
- The Windows helper only accepts video files that exist on one of the computer's drives (not network shares). Like the macOS helper, it follows links to the real file and checks that, so a link named `x.mp4` that points at a text file is refused. It also finds the file's real name before checking it. Its tests run on Windows on every push.

## 1.4.1 (2026-11-18)

Facebook fixes, from testing on the live site.

- **Feed videos:** Save now works on regular video posts in the Facebook home feed, which have no link around the player. ClipSnatcher uses the video's ID on the player instead. Ads still can't be saved: they carry neither.
- **Logged-in pages:** reads the video format Facebook serves to logged-in visitors, and asks for the page as a browser would; without that, Facebook left the video out.
- **Right video:** no longer picks up the next reel that Facebook preloads further down the same page.

## 1.4.0 (2026-11-18)

- **Video quality:** a new setting picks Best available, Smaller (720p or the next size down), or the best version under a size you choose, for chat apps with an upload limit. Sizes are checked with the site's own video host before saving; if nothing fits, the smallest is saved and you're told its size.
- **Already saved:** saving a post you already have says so, with Show in folder and Save again, instead of making a second copy. If the file was deleted, it is saved again without asking.
- **Copy when saved (macOS):** an optional setting copies each video to the clipboard as soon as it finishes, ready to paste into Discord. Needs the copy helper.
- **Keyboard shortcuts:** Alt+Shift+S saves the video in the current tab; Alt+Shift+C copies the last saved video. In history, "/" jumps to search and Escape clears it.
- **Favourites and notes:** star a video and add a short note; notes are searchable, and history has a Favourites filter.
- **Back up and restore:** one file with your whole history, notes, favourites and thumbnails. Restoring adds what's missing and never pushes out existing entries. Nothing in a backup file is trusted: it pre-approves no download host, is tied to no download on this computer, never counts as "already saved", and its file paths are not handed to the copy helper.
- **Paste several links** into the popup at once; they are saved one after another with a summary.

## 1.3.0 (2026-11-18)

Faster and easier to maintain. Nothing changes in how you use it.

- Thumbnails are stored apart from the history list, so saving or changing one video no longer rewrites every thumbnail. Existing thumbnails are moved over automatically.
- The history page asks Chrome about each download once and remembers the answer until Chrome reports a change, so searching and paging stay quick with long histories.
- Reddit: the post's data and page are fetched at the same time, saving a round trip. This means the post's page is now requested for every Reddit link, not only video posts; it is cancelled as soon as the data shows it isn't needed. No other sites are contacted.
- X thumbnails are downloaded at a small size instead of full size.
- Merging a Reddit video holds the file in memory once instead of twice when its size is known.
- Automated tests (114 tests covering link lookup, video merging, file naming and history storage) run on every push to GitHub, along with a consistency check and a test build of the store zip.

## 1.2.0 (2026-11-18)

- History rows: the thumbnail plays the video; main buttons depend on the file's state (Play, Show in folder and Copy when finished; Download again when failed or missing; Copy path when Chrome no longer lists the file); everything else is in a More menu.
- Remove offers Undo. Tidy up finds entries whose file is gone. Delete file removes the file itself.
- Live download progress. A Reddit save replies at once and shows "Merging" while it works; removing that row cancels the save.
- The Save button keeps one state per video, so a second save can start while the first runs. Right-click saves show an immediate notice.
- Welcome page on first install. Settings show the exact file name a video will get.
- Accessibility: buttons named after their video, keyboard focus kept across refreshes, visible focus rings, stronger contrast, reduced motion.

## 1.1.0 (2026-11-17)

Correctness and security fixes from a full audit.

- Never guesses which post a video belongs to; feeds and listing pages are refused with "open the post itself".
- Every address is parsed once, strictly, and checked and used in that same form.
- A site's video downloads automatically only from that site's own media host; any other host needs a yes in the popup. Downloads redirected to another host are stopped.
- Web pages can no longer read history or settings, and may only ask the extension to save a video.
- Each history entry is tied to its own Chrome download; failures are reported with a reason.
- Fewer permissions: the copy helper's permission is optional and incognito is off.

## 1.0.0 (2026-11-17)

First version: save videos from X, Reddit and Facebook posts by hover button, right-click or pasted link; Reddit video and sound merged locally; searchable local history; optional macOS helper that copies a saved video to the clipboard.
