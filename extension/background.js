// ClipSnatcher background worker. No analytics, no remote servers: it only talks to the
// site that hosts the post you asked for, and to Chrome's own downloads system.
import { resolve, detectSite, canonicalUrl, ResolveError, hostOf, isHttp, isPlaylist, isSiteMediaUrl, SITE_LABEL, SITES_TEXT, isYouTube, YOUTUBE_MESSAGE } from './lib/resolve.js';
import { readXPostInPage } from './lib/xpage.js';
import { fromOwnPage as fromOwnPageOf, cleanHint, pageLimiter, copyLimiter, itemUrls, siteForSave, foreignUrl, redirectedAway, alreadySaved as alreadySavedIn, pageSaveResult, describeSave } from './lib/trust.js';
import { addProblem, badgeText } from './lib/problems.js';
import { cleanBatch, outcome, summary } from './lib/batch.js';
import { slots } from './lib/slots.js';
import { shrinkImage } from './lib/thumbs.js';
import { QUALITIES } from './lib/quality.js';
import { getSettings, getHistory, addEntry, updateEntry, updateByDownload, removeEntries, restoreEntries, clearHistory, failStaleMerges, isEntryDownload, failureReason, setThumb, migrateThumbs, pruneThumbs, cleanImportedEntry, validThumb, IMAGE_BUDGET_BYTES, MAX_HISTORY } from './lib/store.js';
import { buildFilename } from './lib/names.js';
import { chooseVariant } from './lib/quality.js';

const HELPER = 'com.clipsnatcher.helper';
const ME = chrome.runtime.id;
const EXT_ORIGIN = chrome.runtime.getURL('').replace(/\/$/, '');
const POST_PATTERNS = [
  '*://x.com/*/status/*', '*://twitter.com/*/status/*', '*://mobile.twitter.com/*/status/*',
  '*://*.reddit.com/*/comments/*', '*://redd.it/*', '*://v.redd.it/*', '*://*.reddit.com/r/*/s/*',
  '*://*.facebook.com/*/videos/*', '*://*.facebook.com/reel/*', '*://*.facebook.com/watch*', '*://*.facebook.com/share/*', '*://fb.watch/*',
  '*://*.instagram.com/p/*', '*://*.instagram.com/reel/*', '*://*.instagram.com/reels/*', '*://*.instagram.com/tv/*',
  '*://*.instagram.com/*/p/*', '*://*.instagram.com/*/reel/*',
  '*://bsky.app/profile/*/post/*',
];

// Pages that are themselves one post. Wider than POST_PATTERNS, which is for links:
// every page shape the page script and the resolver accept as a single post.
const POST_PAGE_PATTERNS = [
  ...POST_PATTERNS,
  '*://*.reddit.com/comments/*',
  '*://*.facebook.com/*/posts/*', '*://*.facebook.com/*/permalink/*',
  '*://*.facebook.com/permalink.php*', '*://*.facebook.com/story.php*', '*://*.facebook.com/video.php*',
];

// Limits on what one web page can ask for, so a misbehaving page can't flood the disk.
const PAGE_MAX_RUNNING = 3;        // saves in progress per tab
const PAGE_MAX_PER_MINUTE = 12;    // saves started per tab per minute
const NOTE_MAX = 500;              // characters in a note on a saved video
const MERGES_AT_ONCE = 2;          // Reddit merges held in memory at the same time
const MERGES_WAITING_MAX = 6;      // more than this queued and new Reddit merges are refused
// Each merge holds a whole video in memory, so only a few run at a time.
const merges = slots(MERGES_AT_ONCE);

// Web pages (through the content script) must not be able to read history or settings.
// Runs every time the worker starts; the empty onStartup listener makes sure that
// includes browser start-up, before any page script could ask.
function lockStorage() {
  chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    .catch((e) => console.error('ClipSnatcher: could not restrict storage access', e));
}
lockStorage();
// Housekeeping on browser start-up and after an install or update: move thumbnails out of
// history entries (versions before 1.3), then drop thumbnails of removed entries.
const housekeeping = (thorough) => migrateThumbs().then(() => pruneThumbs({ thorough })).catch((e) => console.warn('ClipSnatcher: housekeeping failed', e));
// After Clear history, thumbnails are kept until the browser next starts (for Undo), then
// deleted here even where that is the slow, thorough kind of tidy-up.
chrome.runtime.onStartup.addListener(async () => {
  const { pruneOnStart } = /** @type {any} */ (await chrome.storage.local.get('pruneOnStart').catch(() => ({})));
  await housekeeping(!!pruneOnStart);
  if (pruneOnStart) chrome.storage.local.remove('pruneOnStart').catch(() => {});
});

// A merge lives only as long as this worker. Any entry still marked "merging" when the
// worker starts was cut off, so it is marked as failed instead of spinning forever.
const mergesRunning = new Set();
failStaleMerges(mergesRunning).catch(() => {});

/* ------------------------------------------------- install and context menus */

chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'cs-video', title: 'Save video with ClipSnatcher', contexts: ['video'] });
    chrome.contextMenus.create({ id: 'cs-link', title: 'Save video from this link (ClipSnatcher)', contexts: ['link'], targetUrlPatterns: POST_PATTERNS });
    // Only offered on a post's own page, so it doesn't appear on every right-click in a feed.
    chrome.contextMenus.create({ id: 'cs-page', title: 'Save this post’s video (ClipSnatcher)', contexts: ['page', 'frame'], documentUrlPatterns: POST_PAGE_PATTERNS });
  });
  if (details.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  housekeeping(true);
  if (details.reason === 'install' || details.reason === 'update') reattachPages();
});

// Chrome only adds the page script to pages loaded after an install or update. Tabs that
// were already open (Facebook and X rarely reload) would keep a copy that can no longer
// reach the extension, so a fresh copy is added to them now; the old one steps aside.
async function reattachPages() {
  const scripts = chrome.runtime.getManifest().content_scripts || [];
  for (const cs of scripts) {
    let tabs = [];
    try { tabs = await chrome.tabs.query({ url: cs.matches }); } catch { continue; }
    for (const tab of tabs) {
      if (tab.discarded || tab.id == null) continue;
      chrome.scripting.executeScript({ target: { tabId: tab.id }, files: cs.js }).catch(() => {});
    }
  }
}

const STREAMED = 'This site streams its video in pieces, so there’s no single file to save. ClipSnatcher saves videos from ' + SITES_TEXT + ' posts, and from links straight to a video file.';

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const tabId = tab?.id ?? null;
  const pageUrl = info.pageUrl || tab?.url || '';
  const site = detectSite(pageUrl);
  let hint = cleanHint({}, pageUrl);
  let url;

  let expectSite = site || 'web';   // the save must end up on this site; elsewhere it can only be a plain file
  if (info.menuItemId === 'cs-link') {
    // The link decides everything. The page's title and whatever video sits under the
    // cursor belong to a different post.
    url = canonicalUrl(info.linkUrl) || '';
    expectSite = detectSite(url) || 'none';
  } else {
    hint.titleHint = String(tab?.title || '').slice(0, 300);
    let overUntiedVideo = false;
    // Our page script only sees the top document, so only ask it about clicks made there.
    if (tabId != null && site && !info.frameId) {
      try {
        const reply = await chrome.tabs.sendMessage(tabId, { type: 'clipsnatcher:context' }, { frameId: 0 });
        const cleaned = cleanHint(reply, pageUrl);
        hint = { ...cleaned, titleHint: cleaned.titleHint || hint.titleHint };
        overUntiedVideo = reply?.overVideo === true && !cleaned.postUrl;
      } catch { /* no content script here */ }
    }
    // The address Chrome reports for the clicked <video> is the real one.
    const src = canonicalUrl(info.srcUrl);
    if (!hint.videoSrc && src && !isPlaylist(src) && (!site || isSiteMediaUrl(site, src))) hint.videoSrc = src;
    // A video the page script couldn't tie to a post (an ad, a recommendation) is never
    // swapped for the page's own post. The same goes for a click inside an embedded
    // frame, which our script can't see into.
    const untied = overUntiedVideo || !!info.frameId;
    url = hint.postUrl || (site ? (untied ? hint.videoSrc || '' : pageUrl) : hint.videoSrc);
  }

  tellTab(tabId, site, { pending: true });      // instant feedback while the video is looked up
  // Off the three sites only a plain video file can be saved. Most players there stream
  // (a blob: or playlist address), which has no one file behind it to save.
  const streamed = !site && !url && info.menuItemId === 'cs-video';
  const result = streamed ? { ok: false, error: isYouTube(pageUrl) ? YOUTUBE_MESSAGE : STREAMED }
    : pageSaveResult(await startDownload(url, hint, { tabId, fromPage: true, expectSite }));
  report(result);
  // A post on another site may be private to the user: don't put its title or details
  // into this page.
  const crossSite = info.menuItemId === 'cs-link' && detectSite(url || '') !== site;
  tellTab(tabId, site, !crossSite ? result
    : result.ok ? { ok: true, title: 'video from that link' }
      : { ok: false, error: 'Couldn’t save that link. Open ClipSnatcher from the toolbar for details.' });
});

// Shows a notice inside a tab, but only if the tab is still on the site the save was
// made from (it may have moved on while the video was being found).
async function tellTab(tabId, site, result) {
  if (tabId == null || !site) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const shown = result.pending ? result : { ok: !!result.ok, message: describeSave(result) };   // the page gets the words, nothing more
  if (tab && detectSite(tab.url || '') === site) chrome.tabs.sendMessage(tabId, { type: 'clipsnatcher:toast', result: shown }, { frameId: 0 }).catch(() => {});
}

/* ------------------------------------------------------- telling the user */

// The badge shows how many problems are waiting to be seen (in red), and flashes a tick or
// an exclamation mark for four seconds after a save started from outside the popup.
// One timer, so a later flash always gets its full four seconds.
let badgeTimer = 0;
async function showProblemCount() {
  const { problems } = /** @type {any} */ (await chrome.storage.session.get('problems').catch(() => ({})));
  chrome.action.setBadgeBackgroundColor({ color: '#cf222e' });
  chrome.action.setBadgeText({ text: badgeText(problems?.list?.length || 0) });
}
function flashBadge(ok) {
  chrome.action.setBadgeBackgroundColor({ color: ok ? '#1a7f37' : '#cf222e' });
  chrome.action.setBadgeText({ text: ok ? '✓' : '!' });
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(showProblemCount, 4000);
}

// Pages without our script can't show a notice, so the popup shows the last result
// when it is opened soon afterwards.
function rememberResult(result) {
  const text = describeSave(result);
  chrome.storage.session.set({ lastResult: { text, ok: !!result.ok, at: Date.now() } }).catch(() => {});
}

// How a save or copy started outside the popup went. A failure (other than "saved
// before") also waits on the badge until the popup or history page is opened.
function report(result) {
  rememberResult(result);
  if (result.ok || result.duplicate) return flashBadge(!!result.ok);
  return noteProblem(describeSave(result));
}

async function noteProblem(text) {
  clearTimeout(badgeTimer);
  await sessionMap('problems', (m) => { m.list = addProblem(m.list, text, Date.now()); }).catch(() => {});
  await showProblemCount();
  notify(text);
}

// Shown and cleared by the popup and history page.
async function takeProblems(clear) {
  const list = (await sessionMap('problems', (m) => { const l = m.list || []; if (clear) m.list = []; return l; }).catch(() => [])) || [];
  if (clear) { clearTimeout(badgeTimer); await showProblemCount(); }
  return { ok: true, list };
}

// Optional system notifications for problems, switched on in Settings. Chrome asks for
// the permission then; without it, or with the setting off, nothing is shown.
/** @type {chrome.permissions.Permissions} */
const NOTIFY = { permissions: ['notifications'] };
let notificationsHooked = false;
function hookNotifications() {
  if (notificationsHooked || !chrome.notifications?.onClicked) return;
  notificationsHooked = true;
  chrome.notifications.onClicked.addListener((nid) => {
    chrome.notifications.clear(nid);
    chrome.tabs.create({ url: chrome.runtime.getURL('history.html') });
  });
}
hookNotifications();
async function notify(text) {
  try {
    if (!(await getSettings()).notifyProblems || !(await chrome.permissions.contains(NOTIFY)) || !chrome.notifications) return;
    hookNotifications();
    await chrome.notifications.create({ type: 'basic', iconUrl: chrome.runtime.getURL('icons/128.png'), title: 'ClipSnatcher', message: text, priority: 0 });
  } catch (e) { console.warn('ClipSnatcher: could not show a notification', e); }
}

/* ------------------------------------------------------------------ messages */

const fromOwnPage = (sender) => fromOwnPageOf(sender, ME, EXT_ORIGIN);
const admit = pageLimiter({ maxRunning: PAGE_MAX_RUNNING, perMinute: PAGE_MAX_PER_MINUTE });

const PAGE_HANDLERS = {
  'clipsnatcher:download': async (msg, sender) => {
    const pageUrl = sender.url || '';            // the document that sent this, not whatever the tab shows now
    if (!detectSite(pageUrl)) return { ok: false, error: 'ClipSnatcher doesn’t save from this page.' };
    const release = admit(sender.tab?.id ?? -1);
    if (!release) return { ok: false, error: 'Too many saves at once from this page. Wait a moment and try again.' };
    try {
      const hint = cleanHint(msg.hint, pageUrl);
      const res = await startDownload(hint.postUrl || hint.videoSrc || '', hint, { tabId: sender.tab?.id ?? null, fromPage: true, expectSite: detectSite(pageUrl) });
      // A web page learns only that the video was saved before, not when or what it was called.
      if (res.duplicate) return { ok: false, duplicate: true, busy: !!res.busy, error: res.busy ? 'Already being saved.' : 'Saved before.' };
      if (!res.needsConfirm) return { ...res, message: describeSave(res) };
      // The yes/no has to happen somewhere a web page can't reach: the popup.
      return { ok: false, error: `This video is hosted on ${res.host}, not on ${SITE_LABEL[detectSite(pageUrl)]}. To save it anyway, paste the post link into ClipSnatcher (toolbar icon) and confirm there.` };
    } finally {
      release();
    }
  },
  'clipsnatcher:settings': async () => ({ hoverButton: (await getSettings()).hoverButton !== false }),
};

// A one-off quality for this save (the popup's "Under N MB" button), instead of the setting.
const qualityFrom = (msg) => (QUALITIES.includes(msg.quality) ? msg.quality : '');
const allowHostFrom = (msg) => (typeof msg.allowHost === 'string' ? msg.allowHost.slice(0, 255).toLowerCase() : '');

const OWN_HANDLERS = {
  'clipsnatcher:download': (msg) => startDownload(String(msg.url || ''), { allowHost: allowHostFrom(msg), force: msg.force === true }, { pasted: true, quality: qualityFrom(msg) }),
  'clipsnatcher:redownload': (msg) => redownload(msg.id, allowHostFrom(msg)),
  'clipsnatcher:copyFile': (msg) => copyFile(msg.id),
  'clipsnatcher:reveal': (msg) => revealViaHelper(msg.id),
  'clipsnatcher:helperStatus': () => helperStatus(),
  'clipsnatcher:remove': (msg) => removeEntries(Array.isArray(msg.ids) ? msg.ids : []).then(() => ({ ok: true })),
  'clipsnatcher:restore': (msg) => restore(msg.entries),
  'clipsnatcher:deleteFile': (msg) => deleteFile(msg.id),
  'clipsnatcher:findMissing': () => findMissing(),
  'clipsnatcher:import': (msg) => importEntries(msg.entries, msg.thumbs),
  'clipsnatcher:setFav': (msg) => updateEntry(String(msg.id), { fav: msg.fav === true }).then((e) => ({ ok: !!e })),
  'clipsnatcher:setNote': (msg) => updateEntry(String(msg.id), { note: String(msg.note ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, NOTE_MAX) }).then((e) => ({ ok: !!e })),
  'clipsnatcher:clear': () => clearAll(),
  'clipsnatcher:undoClear': () => undoClear(),
  'clipsnatcher:problems': (msg) => takeProblems(msg.clear === true),
  'clipsnatcher:batch': (msg) => startBatch(msg.urls, qualityFrom(msg)),
  'clipsnatcher:batchSeen': () => batchSeen(),
  // Sent by the hidden merge page. Also keeps this worker awake during long merges.
  'clipsnatcher:progress': async (msg) => {
    if (typeof msg.jobId === 'string' && mergesRunning.has(msg.jobId) && Number.isFinite(msg.pct)) {
      await sessionMap('progress', (m) => { m[msg.jobId] = Math.max(0, Math.min(100, Math.round(msg.pct))); });
    }
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || msg.target === 'offscreen') return;
  const handler = fromOwnPage(sender) ? OWN_HANDLERS[msg.type] : (sender?.id === ME ? PAGE_HANDLERS[msg.type] : null);
  if (!handler) return;
  Promise.resolve().then(() => handler(msg, sender)).then(sendResponse, (e) => sendResponse({ ok: false, error: e?.message || String(e) }));
  return true;
});

/* ----------------------------------------------------------------- downloads */

const NO_SOUND = 'It will have no sound: Reddit’s audio couldn’t be found or merged in.';

/**
 * What a save reports back. `ok` with title, count and entries (and maybe warning, detail);
 * or not `ok` with an error, plus one of: needsConfirm and host (another host needs a yes),
 * duplicate, busy and entryId (saved before), or failed (rows for downloads that died).
 * @typedef {{ ok: boolean, error?: string, message?: string, title?: string, count?: number,
 *   entries?: string[], warning?: string, detail?: string, failed?: string[],
 *   needsConfirm?: boolean, host?: string, duplicate?: boolean, busy?: boolean, entryId?: string }} SaveResult
 */

/**
 * Find the video for `url` and start saving it.
 * @returns {Promise<SaveResult>}
 */
async function startDownload(url, hint = {}, ctx = {}) {
  if (!url) return { ok: false, error: ctx.fromPage ? 'Couldn’t tell which post this video belongs to. Open the post itself, then save from there.' : 'Paste a link to a post first.' };
  let r;
  try {
    r = await resolve(url, hint, { pasted: !!ctx.pasted, readXPost: (id) => readXPost(id, ctx.tabId) });
  } catch (e) {
    if (e instanceof ResolveError) return { ok: false, error: e.message };
    console.error('ClipSnatcher: unexpected error while resolving', e);
    return { ok: false, error: 'Something went wrong while finding the video. Try again.' };
  }

  // A save that started from a page or post link of one site must end on that site.
  const site = siteForSave(r, ctx.expectSite);
  if (!site) return { ok: false, error: 'That link doesn’t lead to a post ClipSnatcher can save from. Open the post itself, then save from there.' };
  r.site = site;

  // Videos already saved (and whose file is still there) aren't saved twice unless asked.
  // Checked first, so nothing is looked up or asked about for a post already saved.
  let warning = '';
  if (!hint.force) {
    const history = await getHistory();
    const dups = new Map();
    const deps = { isMerging: (id) => mergesRunning.has(id), lookup: downloadItemFor };
    for (const item of r.items) { const d = await alreadySavedIn(history, r, item, deps); if (d) dups.set(item, d); }
    if (dups.size && dups.size === r.items.length) {
      const first = [...dups.values()][0];
      return {
        ok: false, duplicate: true, busy: first.busy, entryId: first.entry.id, title: r.title,
        error: first.busy ? `Already being saved: ${r.title}` : `Already saved ${whenText(first.entry.createdAt)}: ${r.title}`,
      };
    }
    if (dups.size) {
      r.items = r.items.filter((i) => !dups.has(i));
      warning = `${dups.size} of ${dups.size + r.items.length} videos in this post were already saved, so only the others are being saved.`;
    }
  }

  // Pick the version of each video the quality setting asks for. Sizes are looked up only
  // on the site's own media host, so no other host is contacted before the user agrees.
  const settings = { ...(await getSettings()), ...(ctx.quality ? { quality: ctx.quality } : {}) };
  const notes = [];
  let overLimit = '';
  r.items = await Promise.all(r.items.map(async (item) => {
    const choice = await chooseVariant(item, settings, (v) => sizeOnSite(r.site, v));
    if (choice.over) overLimit = choice.note; else if (choice.note) notes.push(choice.note);
    return choice.item;
  }));

  // A site's own videos come from its own media host. Every other address needs a yes
  // from the user, given in the popup or history page (hint.allowHost is never taken from a web page).
  const urls = r.items.flatMap(itemUrls);
  if (urls.some((u) => !isHttp(u))) return { ok: false, error: 'That post’s video address isn’t a web link, so it can’t be saved.' };
  const foreign = foreignUrl(r.site, urls, hint.allowHost);
  if (foreign) {
    const host = hostOf(foreign);
    const plain = /^http:/i.test(foreign) ? ' over an unencrypted connection' : '';
    return { ok: false, needsConfirm: true, host, title: r.title, error: `This video is hosted on ${host}, not on ${SITE_LABEL[r.site]}. Saving it will download from ${host}${plain}.` };
  }
  if (!isHttp(r.sourceUrl)) r.sourceUrl = url;

  // Thumbnails come only from the site's own media host, and never hold up the download.
  const thumbs = new Map();
  const thumbFor = (address) => {
    if (!thumbs.has(address)) thumbs.set(address, (SITE_LABEL[r.site] && isSiteMediaUrl(r.site, address) ? makeThumb(r.site, address) : Promise.resolve(null)).catch(() => null));
    return thumbs.get(address);
  };
  const saved = [];
  const failed = [];      // rows for downloads that died at once
  // "Copy when saved" is decided now, for the whole save, whenever it finishes.
  const copyWhenDone = !!settings.autoCopy && autoCopyAllowed(ctx);
  const problems = [];

  for (const item of r.items) {
    const filename = buildFilename(settings, r, item, r.items.length);
    const thumb = thumbFor(item.thumb || r.thumb);
    const mediaUrl = item.kind === 'direct' ? item.url : item.video;
    const entry = {
      id: crypto.randomUUID(),
      title: r.title, author: r.author, site: r.site, sourceUrl: r.sourceUrl,
      postId: String(r.id || ''), mediaUrl, mediaHost: hostOf(mediaUrl), index: item.index, noAudio: !!item.noAudio,
      height: Number.isInteger(item.height) && item.height > 0 ? item.height : 0,   // the quality saved, when the site says (720 for 720p)
      whole: item.kind === 'direct' && !item.noAudio,   // false when mediaUrl is only the picture track
      filename, path: null, downloadId: null, dlStart: null,
      state: 'in_progress', error: '', bytes: 0, createdAt: Date.now(),
    };
    try {
      if (item.kind === 'mux') {
        if (merges.load >= MERGES_AT_ONCE + MERGES_WAITING_MAX) {
          problems.push('Too many Reddit videos are being merged at once. Try again in a moment.');
          continue;
        }
        // Merging takes a while, so the row appears now (as "Merging") and the reply goes
        // out without waiting. The outcome is reported by a notice, like any later failure.
        entry.state = 'merging';
        await addEntry(entry);
        thumb.then((data) => data && setThumb(entry.id, data));
        finishMerge(entry, item, filename, ctx.tabId ?? null, copyWhenDone);
        saved.push(entry);
        continue;
      }
      const downloadId = await download(item.url, filename);
      const [dl] = await chrome.downloads.search({ id: downloadId });
      Object.assign(entry, { downloadId, dlStart: dl?.startTime || null });
      await addEntry(entry);
      if (ctx.tabId != null) await sessionMap('tabs', (m) => { m[downloadId] = ctx.tabId; });
      if (copyWhenDone) await sessionMap('autoCopy', (m) => { m[downloadId] = true; });
      thumb.then((data) => data && setThumb(entry.id, data));
      // The download may already have finished or failed before the entry existed.
      const now = await reconcile(downloadId, { quiet: true });
      if (now?.state === 'interrupted') {
        problems.push(`The download failed straight away (${failureReason(now.error)}).`);
        failed.push(entry.id);
        continue;                               // the failed row stays in history; this isn't a success
      }
      saved.push(entry);
      if (entry.noAudio) warning = NO_SOUND;
    } catch (e) {
      problems.push(`Chrome couldn’t start the download: ${e?.message || String(e)}`);
    }
  }
  if (!saved.length) return { ok: false, error: problems[0] || 'Download failed.', failed };
  if (!warning && problems.length) warning = `${problems.length} of ${r.items.length} videos couldn’t be started.`;
  if (!warning && overLimit) warning = overLimit + '.';
  return { ok: true, title: r.title, count: saved.length, entries: saved.map((e) => e.id), warning, detail: [...new Set(notes)].join('; ') };
}

function whenText(t) {
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return 'on ' + new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: days > 300 ? 'numeric' : undefined });
}

// The size of one version of a video, from the site's own media host (0 if unknown).
async function sizeOnSite(site, variant) {
  const urls = itemUrls(variant);
  if (!SITE_LABEL[site] || !urls.every((u) => isSiteMediaUrl(site, u))) return 0;
  const sizes = await Promise.all(urls.map(async (u) => {
    try {
      const res = await fetch(u, { method: 'HEAD', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
      return res.ok && isSiteMediaUrl(site, res.url || u) ? Number(res.headers.get('content-length')) || 0 : 0;
    } catch { return 0; }
  }));
  return sizes.every((n) => n > 0) ? sizes.reduce((a, b) => a + b, 0) : 0;
}

async function download(url, filename) {
  try {
    return await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
  } catch (e) {
    // Some titles still trip Chrome's filename rules; fall back to a plain name.
    if (/filename/i.test(e.message || '')) {
      const parts = filename.split('/');
      parts[parts.length - 1] = `video-${Date.now()}.${filename.split('.').pop()}`;
      return chrome.downloads.download({ url, filename: parts.join('/'), conflictAction: 'uniquify', saveAs: false });
    }
    throw e;
  }
}

// Runs after the reply for a Reddit save has gone out: merges the two tracks, hands the
// result to Chrome, and ties the waiting history row to that download.
async function finishMerge(entry, item, filename, tabId, copyWhenDone) {
  mergesRunning.add(entry.id);
  const stillWanted = async () => (await getHistory()).some((e) => e.id === entry.id);
  try {
    let res;
    try { res = await mergeInOffscreen(item, entry.id); } catch (e) { res = { ok: false, error: e?.message || String(e) }; }
    // Removing the row (or clearing history) while it merges cancels the save: nothing
    // is written to disk and the merged data is let go.
    if (!(await stillWanted())) {
      if (res?.ok) revokeInOffscreen(res.url);
      return;
    }
    let downloadId;
    let noAudio = false;
    if (res?.ok) {
      try {
        downloadId = await download(res.url, filename);
        await sessionMap('blobs', (m) => { m[downloadId] = res.url; });
      } catch (e) {
        revokeInOffscreen(res.url);
        throw e;
      }
    } else {
      // Couldn't merge: still save the picture so the user gets something, and say so.
      console.warn('ClipSnatcher: merge failed', res?.error);
      downloadId = await download(item.video, filename.replace(/\.mp4$/, ' (no audio).mp4'));
      noAudio = true;
    }
    const [dl] = await chrome.downloads.search({ id: downloadId });
    await updateEntry(entry.id, { downloadId, dlStart: dl?.startTime || null, state: 'in_progress', noAudio });
    if (tabId != null) await sessionMap('tabs', (m) => { m[downloadId] = tabId; });
    if (copyWhenDone) await sessionMap('autoCopy', (m) => { m[downloadId] = true; });
    const now = await reconcile(downloadId);
    if (noAudio && now && now.state !== 'interrupted') {
      report({ ok: false, error: `${entry.title} is being saved without sound: Reddit's audio couldn't be merged in.` });
      tellTab(tabId, entry.site, { ok: false, error: 'A Reddit video is being saved without sound: its audio couldn\u2019t be merged in.' });
    }
  } catch (e) {
    console.warn('ClipSnatcher: could not save merged video', e);
    await updateEntry(entry.id, { state: 'interrupted', error: 'MERGE_FAILED' });
    report({ ok: false, error: `Couldn't save "${entry.title}": ${e?.message || 'the merge failed'}.` });
    tellTab(tabId, entry.site, { ok: false, error: 'A ClipSnatcher download failed. Open ClipSnatcher from the toolbar for details.' });
  } finally {
    mergesRunning.delete(entry.id);
    sessionMap('progress', (m) => { delete m[entry.id]; }).catch(() => {});
  }
}

// Undo for "Remove from history". What comes back is a snapshot from when the row was
// removed, so it is brought up to date with Chrome's record straight away.
async function restore(entries) {
  const back = (await restoreEntries(Array.isArray(entries) ? entries : [], mergesRunning)) || [];
  for (const e of back) if (e.downloadId != null) await reconcile(e.downloadId, { quiet: true }).catch(() => {});
  return { ok: true, restored: back.length };
}

// Clear history keeps what it removed until Chrome closes, so it can be undone. If that
// copy can't be kept (too large for this session's storage), there is no undo and the
// thumbnails go at once.
async function clearAll() {
  const removed = await clearHistory({ keepThumbs: true });
  let undo = false;
  if (removed.length) {
    try { await chrome.storage.session.set({ cleared: removed }); undo = true; } catch { /* no room: no undo */ }
  }
  if (undo) await chrome.storage.local.set({ pruneOnStart: true });
  else await pruneThumbs();
  return { ok: true, count: removed.length, undo };
}

async function undoClear() {
  const { cleared } = await chrome.storage.session.get('cleared');
  if (!Array.isArray(cleared)) return { ok: false, error: 'There’s nothing to put back: it was already put back, or Chrome was closed since.' };
  await chrome.storage.session.remove('cleared');
  return restore(cleared);
}

/* ----------------------------------------------------- several pasted links */

// The links are saved one after another from here, not from the popup, so closing the
// popup doesn't stop them. Progress and the summary live in session storage, where the
// popup reads them, and a batch cut off by the worker stopping carries on when it starts.
let batchRunning = false;
async function startBatch(urls, quality = '') {
  const list = cleanBatch(urls);
  if (list.length < 2) return { ok: false, error: 'Paste two or more links to save them together.' };
  const { batch } = /** @type {any} */ (await chrome.storage.session.get('batch'));
  if (batch?.running) return { ok: false, error: 'Another set of links is still being saved. Wait for it to finish, then try again.' };
  await chrome.storage.session.set({ batch: { urls: list, quality, results: [], running: true, at: Date.now() } });
  runBatch();
  return { ok: true, total: list.length };
}

async function runBatch() {
  if (batchRunning) return;
  batchRunning = true;
  try {
    for (;;) {
      const { batch } = /** @type {any} */ (await chrome.storage.session.get('batch'));
      if (!batch?.running) return;
      if (batch.results.length >= batch.urls.length) {
        batch.running = false;
        batch.summary = summary(batch.results, batch.urls.length);
        await chrome.storage.session.set({ batch });
        if (batch.summary.ok) { rememberResult({ ok: true, message: batch.summary.text }); flashBadge(true); }
        else await noteProblem(batch.summary.text);
        return;
      }
      const url = batch.urls[batch.results.length];
      // A link that was being saved when the worker stopped is tried again; if it had got
      // far enough, it now counts as "already saved".
      const r = await startDownload(url, {}, { pasted: true, quality: batch.quality || '' }).catch((e) => ({ ok: false, error: e?.message || String(e) }));
      batch.results.push(outcome(url, r));
      await chrome.storage.session.set({ batch });
    }
  } finally {
    batchRunning = false;
  }
}
chrome.storage.session.get('batch').then((/** @type {any} */ { batch }) => { if (batch?.running) runBatch(); }).catch(() => {});

// The popup has shown a finished batch's summary.
async function batchSeen() {
  const { batch } = /** @type {any} */ (await chrome.storage.session.get('batch'));
  if (batch && !batch.running) await chrome.storage.session.remove('batch');
  return { ok: true };
}

/* ------------------------------------------------------- hidden merge page */

const pause = (ms) => new Promise((r) => setTimeout(r, ms));


// The hidden page closes itself when it has no jobs and no files in hand, so a
// message can arrive just as it goes away. A short wait and a retry cover that.
function mergeInOffscreen(item, jobId) {
  return merges.run(async () => {
    let lastError = 'The merge page didn’t answer.';
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await pause(400);
      try {
        await ensureOffscreen();
        const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'mux', jobId, video: item.video, audio: item.audio });
        if (res) return res;
      } catch (e) {
        lastError = e?.message || String(e);
      }
    }
    return { ok: false, error: lastError };
  });
}

let creatingOffscreen = null;
async function ensureOffscreen() {
  const has = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (has.length) return;
  creatingOffscreen ||= chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['BLOBS'],
    justification: 'Merge Reddit video and audio tracks locally before saving.',
  }).finally(() => { creatingOffscreen = null; });
  await creatingOffscreen;
}

function revokeInOffscreen(url) {
  chrome.runtime.sendMessage({ target: 'offscreen', type: 'revoke', url }).catch(() => {});
}

// Small maps that must survive this worker being restarted: which merged file belongs
// to which download, which tab asked for it, and how far each merge has got.
let sessionQueue = Promise.resolve();
function sessionMap(key, fn) {
  const run = sessionQueue.then(async () => {
    const map = (await chrome.storage.session.get(key))[key] || {};
    const out = await fn(map);
    await chrome.storage.session.set({ [key]: map });
    return out;
  });
  sessionQueue = run.catch(() => {});
  return run;
}
const takeFromSession = (key, id) => sessionMap(key, (m) => { const v = m[id]; delete m[id]; return v; });

/* ------------------------------------------------- following our downloads */

chrome.downloads.onChanged.addListener((d) => {
  if (d.state || d.filename || d.error || d.finalUrl) reconcile(d.id);
});

// Bring the history entry for one of our downloads in line with what Chrome reports.
// Safe to call any number of times. Resolves to the entry (or undefined if there is none
// yet). With `quiet`, a failure is left for the caller to report.
async function reconcile(downloadId, { quiet = false } = {}) {
  const [item] = await chrome.downloads.search({ id: downloadId });
  if (!item || item.byExtensionId !== ME) return;        // someone else's download: not our business

  const changed = await updateByDownload(item, ME, (e) => {
    // Once we have stopped a download for redirecting, that verdict stands: Chrome's own
    // record now says "cancelled" or "complete", which would hide the reason.
    if (e.error === 'REDIRECTED') return { state: 'interrupted' };
    const patch = { state: item.state };
    // The file's path is recorded once the download is over: while it runs, history shows
    // Chrome's live record, and writing the path early would cost a full history write.
    if (item.filename && item.state !== 'in_progress') patch.path = item.filename;
    if (item.error) patch.error = item.error;
    if (item.state === 'complete') { patch.bytes = item.fileSize || item.totalBytes || 0; patch.error = ''; }
    return patch;
  });
  if (!changed) {
    // No entry: either not written yet (the caller reconciles again) or removed while it
    // downloaded. In the second case a "copy when saved" mark must not fire later.
    if (item.state !== 'in_progress') takeFromSession('autoCopy', downloadId).catch(() => {});
    return;
  }
  const { entry, was } = changed;

  // A download that was redirected to a host nobody agreed to is stopped and removed.
  if (redirectedAway(entry, item)) {
    if (item.state === 'in_progress') await chrome.downloads.cancel(downloadId).catch(() => {});
    else if (item.state === 'complete') await chrome.downloads.removeFile(downloadId).catch(() => {});
    await updateEntry(entry.id, { state: 'interrupted', error: 'REDIRECTED' });
    entry.state = 'interrupted'; entry.error = 'REDIRECTED';
  }

  if (entry.state === 'in_progress') return entry;
  const blobUrl = await takeFromSession('blobs', downloadId);
  if (blobUrl) revokeInOffscreen(blobUrl);
  const tabId = await takeFromSession('tabs', downloadId);
  // "Copy when saved": only for saves started with that setting on, once each.
  if (await takeFromSession('autoCopy', downloadId) && entry.state === 'complete') copyAfterSave(entry, tabId);
  if (quiet || entry.state !== 'interrupted' || was === 'interrupted' || entry.error === 'USER_CANCELED') return entry;

  report({ ok: false, error: `Download failed (${failureReason(entry.error)}): ${entry.title}` });
  // Only tell the page that asked, and only if it is still on that site.
  tellTab(tabId, entry.site, { ok: false, error: `A ClipSnatcher download failed (${failureReason(entry.error)}). Open ClipSnatcher from the toolbar for details.` });
  return entry;
}

// Adds entries from a backup file. Entries already in history (same id) are left as they are.
async function importEntries(entries, thumbs) {
  const given = Array.isArray(entries) ? entries.slice(0, MAX_HISTORY) : [];
  const clean = given.map(cleanImportedEntry).filter(Boolean);
  const back = (await restoreEntries(clean, mergesRunning, { keepExisting: true })) || [];
  let images = 0, imagesSkipped = 0;
  // Pictures are optional: past the storage budget they are left out, never the entries.
  let used = await chrome.storage.local.getBytesInUse(null).catch(() => 0);
  for (const { id } of back) {
    const t = thumbs && typeof thumbs === 'object' ? thumbs[id] : null;
    if (!validThumb(t)) continue;
    if (used + t.length > IMAGE_BUDGET_BYTES) { imagesSkipped++; continue; }
    await setThumb(id, t);
    used += t.length;
    images++;
  }
  return { ok: true, added: back.length, existing: back.existing || 0, full: back.full || 0, invalid: given.length - clean.length, images, imagesSkipped };
}

// Saves asked for by a web page (the hover button) copy at most once every 10 seconds
// per tab, so a misbehaving page can't keep replacing what's on the clipboard.
const autoCopyAllowed = copyLimiter({ gapMs: 10000 });

async function copyAfterSave(entry, tabId) {
  const r = await copyFile(entry.id).catch((e) => ({ ok: false, error: e?.message }));
  const message = r.ok ? `Saved and copied: ${entry.title}. Paste it into Discord, Messages and so on.` : `Saved, but not copied: ${r.error || 'the copy helper didn\u2019t answer'}`;
  report({ ok: r.ok, error: message, message });
  tellTab(tabId, entry.site, { ok: r.ok, message: r.ok ? 'Saved and copied to the clipboard.' : 'Saved, but couldn\u2019t copy it to the clipboard. Open ClipSnatcher for details.' });
}

/* ----------------------------------------------------------- keyboard commands */

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === 'save-video') {
    const pageUrl = tab?.url || '';
    const site = detectSite(pageUrl);
    if (!isHttp(pageUrl)) return report({ ok: false, error: 'ClipSnatcher can\u2019t save from this tab. Open a post on X, Reddit, Facebook, Instagram or Bluesky (or a video file) and try again.' });
    tellTab(tab.id, site, { pending: true });
    const result = pageSaveResult(await startDownload(pageUrl, cleanHint({ titleHint: tab.title }, pageUrl), { tabId: tab.id, fromPage: true, expectSite: site || 'web' }));
    report(result);
    tellTab(tab.id, site, result);
  }
  if (command === 'copy-last') {
    const last = await lastSavedFile();
    if (!last) return report({ ok: false, error: 'Nothing saved yet to copy.' });
    const r = await copyFile(last.id).catch((e) => ({ ok: false, error: e?.message }));
    const message = r.ok ? `Copied: ${last.title}` : `Couldn't copy "${last.title}": ${r.error || 'the copy helper didn\u2019t answer'}`;
    report({ ok: r.ok, error: message, message });
    tellTab(tab?.id ?? null, detectSite(tab?.url || ''), { ok: r.ok, message: r.ok ? 'Last saved video copied to the clipboard.' : 'Couldn\u2019t copy the last saved video. Open ClipSnatcher for details.' });
  }
});

// The newest saved video whose file is still there. Files Chrome says were deleted are
// skipped; if every recent one is gone, the newest is returned so the reason is shown.
async function lastSavedFile() {
  const done = (await getHistory()).filter((e) => e.state === 'complete' && !e.imported).slice(0, 25);
  for (const e of done) {
    const item = await downloadItemFor(e).catch(() => null);
    if (!item || item.exists !== false) return e;
  }
  return done[0] || null;
}

async function findEntry(id) {
  const e = (await getHistory()).find((x) => x.id === id);
  if (!e) throw new Error('This entry was already removed.');
  return e;
}

async function downloadItemFor(entry) {
  if (entry.downloadId == null) return null;
  const [item] = await chrome.downloads.search({ id: entry.downloadId });
  return isEntryDownload(entry, item, ME) ? item : null;
}

async function redownload(id, allowHost = '') {
  const e = await findEntry(id);
  const item = await downloadItemFor(e);
  // The host this entry was saved from was already agreed to once.
  // An entry restored from a backup pre-approves nothing.
  const hint = { titleHint: e.title, index: e.index || 0, pageUrl: e.sourceUrl, allowHost: allowHost || e.mediaHost || (e.imported ? '' : hostOf(e.mediaUrl || '')) };
  // If the post can't be looked up again, fall back to the file's own address, but only
  // where that address is the whole video and stays valid: files on other websites, and
  // X's video files. Reddit's is often just the picture track, and Facebook's expire, so
  // for those the real reason the post couldn't be found is shown instead.
  const stable = e.site === 'web' || (e.site === 'x' && e.whole !== false && isSiteMediaUrl('x', e.mediaUrl));
  if (stable && canonicalUrl(e.mediaUrl) && !isPlaylist(e.mediaUrl)) hint.videoSrc = e.mediaUrl;
  hint.force = true;   // asking for it again is the point
  const res = await startDownload(e.sourceUrl, hint, { expectSite: SITE_LABEL[e.site] ? e.site : null });
  // Replace the old row only when it was broken. A healthy one keeps its place and date.
  const broken = e.state === 'interrupted' || item?.state === 'interrupted' || item?.exists === false;
  if (res.ok && broken) await removeEntries([id]);
  // A retry that failed at once shouldn't pile up more failed rows next to the original.
  if (!res.ok && res.failed?.length) await removeEntries(res.failed);
  return res;
}

// Deletes the saved file (through Chrome) and then the history entry.
async function deleteFile(id) {
  const e = await findEntry(id);
  const item = await downloadItemFor(e);
  if (!item) return { ok: false, error: 'Chrome no longer lists this file, so it can’t delete it for you. Delete it in your file manager, then remove the entry.' };
  if (item.state === 'in_progress') await chrome.downloads.cancel(item.id).catch(() => {});
  else if (item.exists !== false && item.state === 'complete') await chrome.downloads.removeFile(item.id);
  await removeEntries([id]);
  return { ok: true };
}

// The entries whose file Chrome says is gone. Entries Chrome no longer lists are left
// alone: their file may well still be there.
// Chrome only re-checks whether files exist when a download is looked up, does so at
// most once every 10 seconds, and reports the answer on a later lookup. So: look
// everything up, wait out that limit, look everything up again (this one is honoured),
// give the check a moment, then read the answers. Takes about 11 seconds.
async function findMissing() {
  const list = await getHistory();
  const sweep = async (onItem) => {
    for (let i = 0; i < list.length; i += 25) {
      await Promise.all(list.slice(i, i + 25).map(async (e) => onItem(e, await downloadItemFor(e).catch(() => null))));
    }
  };
  await sweep(() => {});
  await pause(10500);
  await sweep(() => {});
  await pause(700);
  const missing = [];
  await sweep((e, item) => { if (item && item.state === 'complete' && item.exists === false) missing.push(e.id); });
  return { ok: true, ids: missing };
}

/* ------------------------------------------------------ copy-to-clipboard helper */

async function finishedPath(id) {
  const e = await findEntry(id);
  const item = await downloadItemFor(e);
  if (item) {
    if (item.state === 'in_progress') throw new Error('Still downloading. Try again when it finishes.');
    if (item.state !== 'complete') throw new Error('That download didn’t finish. Use Download again.');
    if (item.exists === false) throw new Error('The file was moved or deleted. Use Download again.');
    return item.filename;
  }
  if (e.state !== 'complete' || !e.path) throw new Error('That download didn’t finish. Use Download again.');
  if (e.imported) throw new Error('This entry came from a backup, so ClipSnatcher can’t vouch for where its file is. Use Copy path, or Download again.');
  return e.path;   // Chrome no longer lists it; the helper checks the file is still there
}

const hasHelperPermission = () => chrome.permissions.contains({ permissions: ['nativeMessaging'] });

async function askHelper(message) {
  if (!(await hasHelperPermission())) return { ok: false, needsHelper: true, error: 'The copy helper isn’t switched on. Set it up in Settings.' };
  if (!chrome.runtime.sendNativeMessage) return { ok: false, needsHelper: true, restart: true, error: 'The copy helper was just switched on. Reload ClipSnatcher (or restart Chrome) to finish.' };
  try {
    return await chrome.runtime.sendNativeMessage(HELPER, message);
  } catch (e) {
    // Chrome could not start or reach the helper at all.
    return { ok: false, needsHelper: true, error: 'The copy helper isn’t installed or didn’t respond. Set it up in Settings.', detail: e?.message || String(e) };
  }
}

async function copyFile(id) {
  const path = await finishedPath(id);
  const res = await askHelper({ action: 'copyFile', path });
  if (res?.ok) return { ok: true };
  return { ok: false, needsHelper: !!res?.needsHelper, error: res?.error || 'The copy helper couldn’t copy that file.' };
}

async function revealViaHelper(id) {
  const path = await finishedPath(id);
  const res = await askHelper({ action: 'reveal', path });
  return res?.ok ? { ok: true } : { ok: false, needsHelper: !!res?.needsHelper, error: res?.error || 'Couldn’t show that file.' };
}

async function helperStatus() {
  if (!(await hasHelperPermission())) return { ok: false, permission: false };
  const res = await askHelper({ action: 'ping' });
  return { ok: !!res?.ok, permission: true, restart: !!res?.restart, version: res?.version, detail: res?.detail };
}

/* ------------------------------------------------------------- X posts in tabs */

const X_TABS_TRIED = 8;

// Finds an X post in the user's open x.com tabs (the tab the save came from first).
// See lib/xpage.js for why. Resolves to the page's raw answer, or null.
async function readXPost(id, preferTabId) {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] }); } catch { return null; }
  tabs = tabs.filter((t) => t.id != null && !t.discarded)
    .sort((a, b) => Number(b.id === preferTabId) - Number(a.id === preferTabId) || Number(!!b.active) - Number(!!a.active))
    .slice(0, X_TABS_TRIED);
  for (const tab of tabs) {
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: readXPostInPage, args: [String(id)] });
      if (res?.result) return res.result;
    } catch { /* tab closed, or showing an error page */ }
  }
  return null;
}

/* --------------------------------------------------------------- thumbnails */

// Fetch the post thumbnail once, shrink it, and keep it inline so the history
// page never has to load anything from the internet.
async function makeThumb(site, url) {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!res.ok || !isSiteMediaUrl(site, res.url || url)) return null;   // also refuses a redirect off the site's media host
  return shrinkImage(await res.blob());
}
