// Turns a post URL (plus optional hints scraped from the page) into downloadable media.
// All requests go straight from your browser to the site that hosts the post.
//
// Result shape:
// { site, id, title, author, sourceUrl, thumb,
//   items: [ {kind:'direct', url, index, noAudio?, variants?} | {kind:'mux', video, audio, index, variants?} ] }
// `index` is the video's 1-based position in the post (used by "Download again").
// `variants`, when present, lists every quality on offer, best first, each shaped like
// an item (without index) plus what is known about it: height, bitrate (bits/second),
// estBytes. The item itself is always the first variant. The background picks one
// according to the quality setting.
//
// Rule of thumb for this file: never guess. If a link doesn't identify one post, or a
// page doesn't identify one video, throw a ResolveError that tells the user to open
// the post itself.

export class ResolveError extends Error {}

// Reddit and Facebook only show some posts to logged-in users, so those requests
// carry the browser's existing login for that site.
const WITH_LOGIN = { credentials: 'include', cache: 'no-store' };
const TIMEOUT_MS = 20000;

export const SITE_LABEL = { x: 'X', reddit: 'Reddit', facebook: 'Facebook', instagram: 'Instagram', bluesky: 'Bluesky' };

// The sites in words, for messages.
export const SITES_TEXT = 'X, Reddit, Facebook, Instagram and Bluesky';

// The only hosts a site's own videos (and thumbnails) are served from.
const MEDIA_HOSTS = {
  x: /(^|\.)twimg\.com$/,
  reddit: /(^|\.)redd\.it$/,
  facebook: /(^|\.)fbcdn\.net$/,
  instagram: /(^|\.)(cdninstagram\.com|fbcdn\.net)$/,
  // Bluesky's own servers, and the storage bucket their blob downloads redirect to.
  // Videos on a self-hosted server need a yes from the user, like any other host.
  bluesky: /(^|\.)(bsky\.network|bsky\.app)$|^[a-z0-9-]+-host-bsky-network-public\.[0-9a-f]+\.r2\.cloudflarestorage\.com$/,
};

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

export const isHttp = (url) => /^https?:\/\//i.test(url || '');
export const isPlaylist = (url) => /\.(m3u8|mpd)(\?|#|$)/i.test(url || '');

export function isSiteMediaUrl(site, url) {
  return /^https:\/\//i.test(url || '') && !!MEDIA_HOSTS[site]?.test(hostOf(url));
}

// YouTube is left out on purpose: the Chrome Web Store doesn't allow extensions that
// download from it. Its links get this answer, so nobody waits for support to arrive.
export const YOUTUBE_MESSAGE = 'ClipSnatcher doesn’t save YouTube videos: the Chrome Web Store doesn’t allow extensions that download from YouTube. It saves from ' + SITES_TEXT + ' posts, and from links straight to a video file.';
export const isYouTube = (url) => /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(hostOf(url));

export function detectSite(url) {
  const h = hostOf(url).replace(/^(www|m|mobile|web|old|np|new|sh)\./, '');
  if (h === 'x.com' || h === 'twitter.com') return 'x';
  if (h === 'reddit.com' || h === 'redd.it' || h === 'v.redd.it') return 'reddit';
  if (h === 'facebook.com' || h === 'fb.watch' || h === 'fb.com') return 'facebook';
  if (h === 'instagram.com' || h === 'instagr.am') return 'instagram';
  if (h === 'bsky.app') return 'bluesky';
  return null;
}

// True when an address is one post (or one video) on a supported site: the same rules
// the lookups below use. The popup uses it to decide whether to pre-fill the current tab.
export function isPostUrl(url) {
  const u = canonicalUrl(url);
  const site = u && detectSite(u);
  if (!site) return false;
  const { hostname, pathname } = new URL(u);
  if (site === 'x') return /\/status(?:es)?\/\d+/.test(pathname);
  if (site === 'facebook') return fbIsSinglePost(u);
  if (site === 'instagram') return !!igShortcode(u);
  if (site === 'bluesky') return !!bskyPost(u);
  return /\/comments\/[a-z0-9]+/i.test(pathname) || /^\/(r|u|user)\/[^/]+\/s\/[A-Za-z0-9]+/.test(pathname)
    || (hostname === 'redd.it' && /^\/[a-z0-9]+\/?$/i.test(pathname)) || (hostname === 'v.redd.it' && /^\/[A-Za-z0-9]+/.test(pathname));
}

export function looksLikeDirectVideo(url) {
  return /^https?:\/\/[^?#]+\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url || '');
}

const MAX_URL = 4096;

// Parses an address the strict way the browser does and returns its canonical form, or
// null if it isn't a plain http(s) link. Every address is passed through this once, and
// the canonical form is what gets checked AND used, so the two can never disagree.
// Links with a user name or password are refused: the part before "@" can be made to
// look like a different site.
export function canonicalUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL) return null;
  let u;
  try { u = new URL(value.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  return u.href;
}

// Pull a link out of text a person pasted: "look at this (https://x.com/...)." or
// "x.com/a/status/1". Only used for the popup's paste box, never for addresses from pages.
export function extractUrl(text) {
  const t = String(text || '').slice(0, 2 * MAX_URL).trim();
  const trim = (u) => { let end = u.length; while (end > 0 && ')].,;!?\'"'.includes(u[end - 1])) end--; return u.slice(0, end); };
  const full = t.match(/https?:\/\/[^\s<>"']+/i);
  if (full) return trim(full[0]);
  const bare = t.split(/\s+/).find((s) => /^[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*/i.test(s));
  return bare ? 'https://' + trim(bare) : t;
}

// For the three sites: fetch over https, from a host the extension has permission for.
// Other addresses are left exactly as given.
function normalizeUrl(url, site) {
  if (!site) return url;
  try {
    const u = new URL(url);
    if (site === 'reddit' && /^((np|new|sh|m|www)\.)?reddit\.com$/.test(u.hostname)) u.hostname = 'www.reddit.com';
    if (site === 'facebook') u.hostname = /(^|\.)fb\.watch$/.test(u.hostname) ? 'fb.watch' : 'www.facebook.com';
    if (site === 'instagram') u.hostname = 'www.instagram.com';
    if (site === 'bluesky') u.hostname = 'bsky.app';
    u.protocol = 'https:';
    return u.href;
  } catch { return url; }
}

// Every request times out. A caller's own signal (to cancel a request that turned out
// not to be needed) is combined with the timeout rather than replacing it.
async function net(url, opts = {}, label) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  try {
    return await fetch(url, { ...opts, signal });
  } catch (e) {
    if (opts.signal?.aborted) throw e;            // cancelled on purpose: not a network problem
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    throw new ResolveError(offline ? 'You appear to be offline.' : `Couldn’t reach ${label}. Check your connection and try again.`);
  }
}

/**
 * @param {string} input   an address; with `pasted`, any text a person typed or pasted
 * @param {{ pageUrl?: string, postUrl?: string, videoSrc?: string, titleHint?: string, index?: number,
 *   quoted?: boolean, packaged?: string, allowHost?: string, force?: boolean }} [hint]
 *   extra details from the page (already validated by the caller)
 * @param {{ pasted?: boolean, readXPost?: ((id: string) => Promise<any>) | null }} [opts]
 *   readXPost: finds an X post in the user's open x.com tabs (see lib/xpage.js), or null
 */
export async function resolve(input, hint = {}, { pasted = false, readXPost = null } = {}) {
  const raw = canonicalUrl(pasted ? extractUrl(input) : String(input || ''));
  if (!raw) throw new ResolveError('That doesn’t look like a link. Paste the address of a post.');
  const site = detectSite(raw);
  const url = normalizeUrl(raw, site);
  const src = canonicalUrl(hint.videoSrc);
  const hintSrc = src && !isPlaylist(src) ? src : null;

  if (site) {
    try {
      if (site === 'x') return await resolveX(url, hint, readXPost);
      if (site === 'reddit') return await resolveReddit(url, hint);
      if (site === 'instagram') return await resolveInstagram(url, hint);
      if (site === 'bluesky') return await resolveBluesky(url, hint);
      return await resolveFacebook(url, hint);
    } catch (err) {
      // Last resort: the page handed us the video file itself.
      if (hintSrc) return directFromHint(url, hint, hintSrc, site);
      throw err;
    }
  }
  if (isYouTube(url)) throw new ResolveError(YOUTUBE_MESSAGE);
  if (isPlaylist(url)) throw new ResolveError('That link is a stream playlist, not a video file, so it can’t be saved.');
  if (looksLikeDirectVideo(url)) {
    return { site: 'web', id: shortHash(url), title: hint.titleHint || fileStem(url), author: '', sourceUrl: isHttp(hint.pageUrl) ? hint.pageUrl : url, thumb: null, items: [{ kind: 'direct', url, index: 1 }] };
  }
  if (hintSrc) return directFromHint(url, hint, hintSrc, 'web');
  throw new ResolveError('ClipSnatcher can’t save from that site. It saves from ' + SITES_TEXT + ' posts, and from links straight to a video file (.mp4, .webm, .mov).');
}

function directFromHint(url, hint, src, site) {
  const sourceUrl = isHttp(hint.postUrl) ? hint.postUrl : (site === 'web' && isHttp(hint.pageUrl) ? hint.pageUrl : url);
  return { site, id: shortHash(src), title: hint.titleHint || fileStem(src), author: '', sourceUrl, thumb: null, items: [{ kind: 'direct', url: src, index: 1 }] };
}

/* ----------------------------------------------------------------- X / Twitter */

// Same token the official embed widget computes. The precision loss from Number()
// on a 19-digit ID is intentional: the widget does the same.
export function xToken(id) {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

// X serves smaller copies of an image when asked; the thumbnail is shrunk to 160 px anyway.
function smallXImage(url) {
  if (!isHttp(url)) return null;
  try { const u = new URL(url); u.searchParams.set('name', 'small'); return u.href; } catch { return null; }
}

function xVideos(tweet) {
  return (tweet?.mediaDetails || []).filter((m) => m.type === 'video' || m.type === 'animated_gif');
}

export const X_OPEN_POST = 'X no longer shares posts with apps outside x.com. Open the post on x.com in this browser, then save it with the Save button, the right-click menu, or by pasting its link again.';

// A post as X's own web app holds it (read from an open x.com tab), in the shape of the
// embed endpoint's answer, so one parser handles both. The data came from a web page, so
// every field is checked here and the video addresses again by the caller.
export function xPostFromPage(p) {
  if (!p || typeof p !== 'object' || !/^\d{1,25}$/.test(p.id_str || '')) return null;
  const media = (Array.isArray(p.media) ? p.media : []).slice(0, 20).map((m) => ({
    type: m?.type === 'video' || m?.type === 'animated_gif' ? m.type : 'other',
    media_url_https: typeof m?.media_url_https === 'string' ? m.media_url_https : '',
    video_info: {
      duration_millis: Number(m?.duration_millis) || 0,
      variants: (Array.isArray(m?.variants) ? m.variants : []).slice(0, 20)
        .filter((v) => typeof v?.url === 'string' && isSiteMediaUrl('x', v.url))
        .map((v) => ({ content_type: String(v.content_type || ''), bitrate: Number(v.bitrate) || 0, url: v.url })),
    },
  }));
  return {
    id_str: p.id_str,
    text: typeof p.full_text === 'string' ? p.full_text.slice(0, 2000) : '',
    user: { screen_name: typeof p.screen_name === 'string' ? p.screen_name : '' },
    mediaDetails: media,
    quoted_tweet: p.quoted ? xPostFromPage(p.quoted) : undefined,
  };
}

async function xFromEmbed(id) {
  const res = await net(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${xToken(id)}&lang=en`, { cache: 'no-store' }, 'X');
  if (res.status === 404) throw new ResolveError('X says this post doesn’t exist or isn’t public.');
  // Since December 2026 X refuses this request unless it carries a signature made by
  // X's own scripts, so it now fails with 403 for every post.
  if (res.status === 403) throw new ResolveError(X_OPEN_POST);
  if (!res.ok) throw new ResolveError(`X returned an error (${res.status}). Try again in a moment.`);
  const text = await res.text();
  if (!text) throw new ResolveError('X didn’t share this post (it may be age-restricted or from a protected account).');
  let tweet;
  try { tweet = JSON.parse(text); } catch { throw new ResolveError('X sent back something unexpected. Try again in a moment.'); }
  if (tweet.__typename === 'TweetTombstone') throw new ResolveError('This post is unavailable (deleted, protected or age-restricted).');
  return tweet;
}

async function resolveX(url, hint, readXPost) {
  const m = url.match(/\/status(?:es)?\/(\d+)/);
  if (!m) throw new ResolveError('That X link isn’t a single post. Open the post itself, then save from there.');
  const id = m[1];
  let tweet = null;
  if (readXPost) tweet = xPostFromPage(await readXPost(id).catch(() => null));
  tweet ||= await xFromEmbed(id);

  let source = tweet;
  let vids = xVideos(tweet);
  if (hint.quoted || !vids.length) {
    const q = xVideos(tweet.quoted_tweet);
    if (q.length) { vids = q; source = tweet.quoted_tweet; }
  }
  if (!vids.length) throw new ResolveError('No video found in this post.');

  // /video/2 in the URL, or the position of the hovered player, picks one video.
  let picked = vids.map((v, i) => ({ v, index: i + 1 }));
  const want = Number(url.match(/\/video\/(\d+)/)?.[1] || hint.index || 0);
  if (want >= 1 && want <= vids.length) picked = [picked[want - 1]];

  const items = picked.map(({ v, index }) => {
    const mp4 = (v.video_info?.variants || []).filter((x) => x.content_type === 'video/mp4' && isHttp(x.url));
    mp4.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    if (!mp4.length) throw new ResolveError('This video is only offered as a stream, not a file.');
    const seconds = Number(v.video_info?.duration_millis) / 1000 || 0;
    const variants = mp4.map((m) => ({
      kind: 'direct', url: m.url, bitrate: m.bitrate || 0,
      // "720p" means the short side, so portrait videos (720x1280) are 720 too.
      height: (([, w, h]) => Math.min(Number(w), Number(h)) || 0)(m.url.match(/\/(\d+)x(\d+)\//) || [0, 0, 0]),
      estBytes: m.bitrate && seconds ? Math.round((m.bitrate * seconds) / 8) : 0,
    }));
    return { ...variants[0], index, thumb: smallXImage(v.media_url_https), variants };
  });

  const user = /^\w{1,20}$/.test(source.user?.screen_name || '') ? source.user.screen_name : '';
  const postId = /^\d+$/.test(source.id_str || '') ? source.id_str : id;
  const textClean = (source.text || '').replace(/https?:\/\/t\.co\/\S+/g, '').replace(/\s+/g, ' ').trim();
  return {
    site: 'x',
    id: postId,
    title: textClean || (user ? `Video by @${user}` : `X video ${id}`),
    author: user ? '@' + user : '',
    sourceUrl: `https://x.com/${user || 'i'}/status/${postId}`,
    thumb: smallXImage(picked[0].v.media_url_https),
    items,
  };
}

/* ------------------------------------------------------------------- Instagram */

// /p/CODE, /reel/CODE, /reels/CODE, /tv/CODE, also behind a user name (/name/reel/CODE).
export function igShortcode(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)(instagram\.com|instagr\.am)$/.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]{5,64})\/?$/);
    return m ? m[1] : null;
  } catch { return null; }
}

// A shortcode is the media ID written in base 64 (Instagram's own alphabet). Codes of
// posts from private accounts are longer: only the first 11 characters are the ID.
export function igMediaId(code) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let id = 0n;
  for (const c of code.slice(0, 11)) id = id * 64n + BigInt(A.indexOf(c));
  return id.toString();
}

// The public app ID Instagram's own web app sends with every API request.
const IG_APP_ID = '936619743392459';

function igVariants(media) {
  const seen = new Set();
  return (Array.isArray(media?.video_versions) ? media.video_versions : [])
    .filter((v) => isSiteMediaUrl('instagram', v?.url) && !seen.has(v.url) && seen.add(v.url))
    .map((v) => ({ kind: 'direct', url: v.url, height: Math.min(Number(v.width) || 0, Number(v.height) || 0), bitrate: 0, estBytes: 0 }))
    .sort((a, b) => b.height - a.height);
}

function igThumb(media) {
  const c = (Array.isArray(media?.image_versions2?.candidates) ? media.image_versions2.candidates : [])
    .filter((x) => isSiteMediaUrl('instagram', x?.url));
  // The smallest picture at least 160 wide is plenty for the history thumbnail.
  c.sort((a, b) => (Number(a.width) || 0) - (Number(b.width) || 0));
  return (c.find((x) => Number(x.width) >= 160) || c[c.length - 1])?.url || null;
}

async function resolveInstagram(url, hint) {
  const code = igShortcode(url);
  if (!code) throw new ResolveError('That Instagram link isn’t a single post or reel. Open the post itself, then save from there.');
  const res = await net(`https://www.instagram.com/api/v1/media/${igMediaId(code)}/info/`, { ...WITH_LOGIN, headers: { 'X-IG-App-ID': IG_APP_ID, Accept: 'application/json' } }, 'Instagram');
  const loginNeeded = 'Instagram only shows this post to people who are logged in. Log in to Instagram in this browser, then try again.';
  if (res.status === 401 || res.status === 403) throw new ResolveError(loginNeeded);
  if (res.status === 404 || res.status === 400) throw new ResolveError('Instagram says this post doesn’t exist, or it’s from a private account you don’t follow.');
  if (!res.ok) throw new ResolveError(`Instagram returned an error (${res.status}). Try again in a moment.`);
  let data;
  try { data = JSON.parse(await res.text()); } catch { throw new ResolveError(loginNeeded); }
  const post = data?.items?.[0];
  if (!post) throw new ResolveError(data?.message === 'login_required' ? loginNeeded : 'Instagram didn’t share this post.');

  // A carousel holds pictures and videos; only the videos count, numbered in order.
  const parts = Array.isArray(post.carousel_media) ? post.carousel_media : [post];
  let vids = parts.map((m) => ({ m, variants: igVariants(m) })).filter((v) => v.variants.length).map((v, i) => ({ ...v, index: i + 1 }));
  if (!vids.length) throw new ResolveError('No video found in this post.');
  // ?img_index=N in the address is the Nth slide of the carousel, pictures included.
  const slide = Number(new URL(url).searchParams.get('img_index')) || 0;
  const slideMedia = slide >= 1 ? parts[slide - 1] : null;
  const bySlide = slideMedia && vids.find((v) => v.m === slideMedia);
  const want = hint.index || 0;
  if (bySlide) vids = [bySlide];
  else if (want >= 1 && want <= vids.length) vids = [vids[want - 1]];

  const items = vids.map(({ m, variants, index }) => ({ ...variants[0], index, thumb: igThumb(m), variants }));
  const user = /^[A-Za-z0-9._]{1,30}$/.test(post.user?.username || '') ? post.user.username : '';
  const caption = String(post.caption?.text || '').replace(/\s+/g, ' ').trim();
  const kind = post.product_type === 'clips' ? 'reel' : 'p';
  return {
    site: 'instagram',
    id: /^[A-Za-z0-9_-]+$/.test(post.code || '') ? post.code : code,
    title: caption.slice(0, 200) || (user ? `Video by @${user}` : `Instagram video ${code}`),
    author: user ? '@' + user : '',
    sourceUrl: `https://www.instagram.com/${kind}/${code}/`,
    thumb: items[0].thumb,
    items,
  };
}

/* --------------------------------------------------------------------- Bluesky */

// bsky.app/profile/<handle or did>/post/<record key>
export function bskyPost(url) {
  try {
    const u = new URL(url);
    if (!/^(www\.)?bsky\.app$/.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/profile\/([A-Za-z0-9._:%-]{3,256})\/post\/([A-Za-z0-9]{1,64})\/?$/);
    if (!m) return null;
    const actor = decodeURIComponent(m[1]);
    return /^did:(plc|web):[A-Za-z0-9._:-]+$/.test(actor) || /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(actor) ? { actor, rkey: m[2] } : null;
  } catch { return null; }
}

const BSKY_API = 'https://public.api.bsky.app/xrpc/';

async function bskyGet(method, params) {
  const res = await net(BSKY_API + method + '?' + new URLSearchParams(params), { cache: 'no-store' }, 'Bluesky');
  if (res.status === 400 || res.status === 404) return null;
  if (!res.ok) throw new ResolveError(`Bluesky returned an error (${res.status}). Try again in a moment.`);
  try { return JSON.parse(await res.text()); } catch { throw new ResolveError('Bluesky sent back something unexpected. Try again in a moment.'); }
}

// The videos of a post as Bluesky's API shows it: its own, and those of a quoted post.
function bskyVideos(post) {
  const own = [], quoted = [];
  const fromView = (v, did, into) => {
    const t = v?.$type || '';
    if (t === 'app.bsky.embed.video#view' && /^[a-z0-9]{20,100}$/.test(v.cid || '')) into.push({ did, cid: v.cid, thumb: v.thumbnail });
    else if (t === 'app.bsky.embed.recordWithMedia#view') { fromView(v.media, did, into); fromView(v.record, did, quoted); }
    else if (t === 'app.bsky.embed.record#view') {
      const rec = v.record?.record || v.record;   // recordWithMedia nests one level deeper
      for (const e of Array.isArray(rec?.embeds) ? rec.embeds : []) fromView(e, rec.author?.did, quoted);
    }
  };
  fromView(post.embed, post.author?.did, own);
  return { own, quoted };
}

// Where an account's files are kept: the server named in its DID document.
async function bskyServer(did) {
  let docUrl;
  if (did.startsWith('did:plc:')) docUrl = 'https://plc.directory/' + did;
  else if (did.startsWith('did:web:')) docUrl = `https://${did.slice(8).replace(/:/g, '/')}/.well-known/did.json`;
  else return null;
  const res = await net(docUrl, { cache: 'no-store' }, 'Bluesky');
  if (!res.ok) return null;
  let doc;
  try { doc = JSON.parse(await res.text()); } catch { return null; }
  const svc = (Array.isArray(doc?.service) ? doc.service : []).find((s) => String(s?.id || '').endsWith('#atproto_pds'));
  const endpoint = canonicalUrl(svc?.serviceEndpoint);
  return endpoint && /^https:/.test(endpoint) ? endpoint.replace(/\/+$/, '') : null;
}

async function resolveBluesky(url, hint) {
  const ref = bskyPost(url);
  if (!ref) throw new ResolveError('That Bluesky link isn’t a single post. Open the post itself, then save from there.');
  let did = ref.actor;
  if (!did.startsWith('did:')) {
    did = (await bskyGet('com.atproto.identity.resolveHandle', { handle: ref.actor }))?.did || '';
    if (!/^did:/.test(did)) throw new ResolveError('Bluesky doesn’t know that account.');
  }
  const post = (await bskyGet('app.bsky.feed.getPosts', { uris: `at://${did}/app.bsky.feed.post/${ref.rkey}` }))?.posts?.[0];
  if (!post) throw new ResolveError('Bluesky says this post doesn’t exist or was deleted.');

  const { own, quoted } = bskyVideos(post);
  const vids = hint.quoted && quoted.length ? quoted : own.length ? own : quoted;
  if (!vids.length) throw new ResolveError('No video found in this post.');
  const v = vids[0];   // a Bluesky post holds at most one video
  if (!/^did:(plc|web):[A-Za-z0-9._:-]+$/.test(v.did || '')) throw new ResolveError('Bluesky sent back something unexpected. Try again in a moment.');
  const server = await bskyServer(v.did);
  if (!server) throw new ResolveError('Couldn’t find the server that keeps this video. Try again in a moment.');
  // The file as it was uploaded (an MP4 with sound). The player streams cut-up copies instead.
  const file = `${server}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(v.did)}&cid=${v.cid}`;
  const size = Number(post.record?.embed?.video?.size || post.record?.embed?.media?.video?.size) || 0;
  const thumb = isSiteMediaUrl('bluesky', v.thumb) ? v.thumb : null;
  const item = { kind: 'direct', url: file, height: 0, bitrate: 0, estBytes: v.did === did ? size : 0 };
  const handle = /^[A-Za-z0-9.-]{3,253}$/.test(post.author?.handle || '') ? post.author.handle : '';
  const text = String(post.record?.text || '').replace(/\s+/g, ' ').trim();
  return {
    site: 'bluesky',
    id: ref.rkey,
    title: text.slice(0, 200) || (handle ? `Video by @${handle}` : `Bluesky video ${ref.rkey}`),
    author: handle ? '@' + handle : '',
    sourceUrl: `https://bsky.app/profile/${handle || did}/post/${ref.rkey}`,
    thumb,
    items: [{ ...item, index: 1, thumb, variants: [item] }],
  };
}

/* ---------------------------------------------------------------------- Reddit */

function codePoint(n) {
  try { return String.fromCodePoint(n); } catch { return ''; }
}

export function decodeEntities(s) {
  return String(s || '')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => codePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => codePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

// Reddit's own "packaged" MP4 already has sound. Only accept it from Reddit's media host.
export function bestPackaged(raw) {
  return packagedVariants(raw)[0]?.url || null;
}

// Every size of Reddit's ready-made MP4, tallest first.
export function packagedVariants(raw) {
  if (!raw) return [];
  try {
    const j = typeof raw === 'string' ? JSON.parse(decodeEntities(raw)) : raw;
    const out = [];
    for (const p of j?.playbackMp4s?.permutations || []) {
      const url = decodeEntities(p?.source?.url || '');
      if (isSiteMediaUrl('reddit', url) && !out.some((o) => o.url === url)) out.push({ kind: 'direct', url, height: Number(p?.source?.dimensions?.height) || 0 });
    }
    return out.sort((a, b) => b.height - a.height);
  } catch { return []; }
}

// Walks the opening tags named `name` in a page, in one pass. Used instead of running
// regular expressions over whole pages, which can be made very slow by hostile input.
// Positions are found on the page text itself (never a lower-cased copy, whose length
// can differ), and a ">" inside a quoted attribute value doesn't end the tag.
const MAX_TAGS = 5000, MAX_TAG_CHARS = 8192;
function* tagsOf(html, name) {
  const open = new RegExp('<' + name + '(?=[\\s>/])', 'gi');
  for (let n = 0, m; n < MAX_TAGS && (m = open.exec(html)); n++) {
    const at = m.index;
    const limit = Math.min(html.length, at + MAX_TAG_CHARS);
    let end = at + m[0].length, quote = '';
    for (; end < limit; end++) {
      const c = html[end];
      if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c; else if (c === '>') break;
    }
    yield { at, tag: html.slice(at, end) };
  }
}
const attrOf = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`, 'i'))?.[1] ?? null;

// The post's page can hold other players (ads, recommended videos). Only read the one
// inside the requested post's own element.
export function packagedForPost(html, id) {
  return bestPackaged(packagedJsonForPost(html, id));
}

// The raw list of sizes inside the requested post's own player (see packagedForPost).
export function packagedJsonForPost(html, id) {
  for (const { at, tag } of tagsOf(html, 'shreddit-post')) {
    if (attrOf(tag, 'id') !== `t3_${id}`) continue;
    const end = html.indexOf('</shreddit-post>', at);
    return html.slice(at, end < 0 ? at + 200000 : end).match(/packaged-media-json="([^"]+)"/)?.[1] || null;
  }
  return null;
}

const redditPostId = (url) => url.match(/\/comments\/([a-z0-9]+)/i)?.[1] || null;

async function redditCanonical(url) {
  if (redditPostId(url)) return url;
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, '');
  if (host === 'redd.it') {
    const id = u.pathname.match(/^\/([a-z0-9]+)\/?$/i)?.[1];
    if (id) return `https://www.reddit.com/comments/${id}/`;
  }
  // Only these short forms stand for exactly one post. Anything else is a listing.
  const isShare = /^\/(r|u|user)\/[^/]+\/s\/[A-Za-z0-9]+/.test(u.pathname);
  if (host !== 'v.redd.it' && !isShare) {
    throw new ResolveError('That Reddit page shows many posts. Open the post itself, then save from there.');
  }
  let target = url;
  if (host === 'v.redd.it') {
    // v.redd.it/<id>/DASH_720.mp4 is one track of a post. Resolve the post so sound comes too.
    const vid = u.pathname.split('/')[1] || '';
    if (!/^[A-Za-z0-9]+$/.test(vid)) throw new ResolveError('That Reddit video link is incomplete. Open the post and save from there.');
    target = `https://v.redd.it/${vid}`;
  }
  const res = await net(target, { ...WITH_LOGIN, redirect: 'follow' }, 'Reddit');
  if (redditPostId(res.url) && detectSite(res.url) === 'reddit') return res.url;
  const html = await res.text();
  let found = metaContent(html, 'og:url');
  for (const { tag } of tagsOf(html.slice(0, HEAD_CHARS), 'link')) {
    // A canonical link only replaces og:url when it actually carries an address.
    const href = attrOf(tag, 'rel') === 'canonical' ? canonicalUrl(decodeEntities(attrOf(tag, 'href') || '')) : null;
    if (href) { found = href; break; }
  }
  const canonical = canonicalUrl(found) || '';
  if (redditPostId(canonical) && detectSite(canonical) === 'reddit') return canonical;
  throw new ResolveError('Couldn’t find the Reddit post behind that link. Open the post and save from there.');
}

async function resolveReddit(url, hint) {
  const canonical = await redditCanonical(url);
  const id = redditPostId(canonical);

  // Reddit's own merged MP4 is listed only in the post's page, not its data. Both are
  // fetched at once to save a round trip; the page is cancelled if it turns out unneeded.
  let packaged = packagedVariants(hint.packaged);
  const pageStop = new AbortController();
  const pageHtml = packaged.length ? null
    : net(`https://www.reddit.com/comments/${id}/`, { ...WITH_LOGIN, signal: pageStop.signal }, 'Reddit').then((r) => r.text()).catch(() => null);

  let post = null;
  let problem = '';
  try {
    const res = await net(`https://www.reddit.com/comments/${id}.json?raw_json=1`, WITH_LOGIN, 'Reddit');
    if (res.ok) post = (await res.json())?.[0]?.data?.children?.[0]?.data || null;
    else problem = `Reddit answered with an error (${res.status}). Try again in a moment.`;
  } catch (e) {
    problem = e instanceof ResolveError ? e.message : 'Reddit sent back something unexpected.';
  }

  const media = post?.crosspost_parent_list?.[0] || post;
  const rv = media?.secure_media?.reddit_video || media?.media?.reddit_video || media?.preview?.reddit_video_preview;
  const previews = media?.preview?.images?.[0]?.resolutions || [];
  const preview = previews.find((p) => p.width >= 160) || previews[previews.length - 1];
  const permalink = /^\/r\/[^\s"]+$/.test(post?.permalink || '') ? post.permalink : `/comments/${id}/`;
  const base = {
    site: 'reddit', id,
    title: post?.title || hint.titleHint || `Reddit video ${id}`,
    author: post?.subreddit_name_prefixed || '',
    sourceUrl: `https://www.reddit.com${permalink}`,
    thumb: preview?.url || (isHttp(post?.thumbnail) ? post.thumbnail : null),
  };

  // 1) Reddit's own merged MP4, from the page we're on or from the post's page.
  if (!packaged.length && (rv || !post)) {
    const html = await pageHtml;
    if (html) packaged = packagedVariants(packagedJsonForPost(html, id));
  } else {
    pageStop.abort();                           // not a Reddit-hosted video: the page isn't needed
  }
  if (packaged.length) return { ...base, items: [{ ...packaged[0], index: 1, variants: packaged }] };

  if (!post) throw new ResolveError(problem || 'Reddit didn’t return this post. Try again in a moment.');

  // 2) A video file hosted somewhere else. The background asks before using another host.
  if (!rv) {
    const ext = media?.url_overridden_by_dest || media?.url || '';
    if (/^https:\/\/i\.imgur\.com\/[^?#]+\.gifv$/i.test(ext)) return { ...base, items: [{ kind: 'direct', url: ext.replace(/\.gifv$/i, '.mp4'), index: 1 }] };
    if (looksLikeDirectVideo(ext)) return { ...base, items: [{ kind: 'direct', url: ext, index: 1 }] };
    if (post.is_gallery) throw new ResolveError('That Reddit post is an image gallery, not a video.');
    if (post.is_self || /^self\./.test(post.domain || '')) throw new ResolveError('That Reddit post is text, not a video.');
    if (post.domain && !/redd\.it$/.test(post.domain)) throw new ResolveError(`That post links to ${String(post.domain).slice(0, 60)}, which ClipSnatcher doesn’t download from.`);
    throw new ResolveError('No Reddit video found in this post.');
  }

  // 3) Separate video and audio tracks: merge them locally.
  const vid = (rv.fallback_url || rv.dash_url || rv.hls_url || '').match(/v\.redd\.it\/([A-Za-z0-9]+)/)?.[1];
  if (!isHttp(rv.fallback_url) && !vid) throw new ResolveError('No Reddit video found in this post.');
  if (rv.has_audio === false || !vid) return { ...base, items: [{ kind: 'direct', url: rv.fallback_url, index: 1 }] };

  const tracks = await redditDashTracks(rv.dash_url, vid);
  const video = tracks.video || rv.fallback_url;
  const audio = tracks.audio || (await firstExisting([
    `https://v.redd.it/${vid}/DASH_AUDIO_128.mp4`, `https://v.redd.it/${vid}/CMAF_AUDIO_128.mp4`,
    `https://v.redd.it/${vid}/DASH_AUDIO_64.mp4`, `https://v.redd.it/${vid}/CMAF_AUDIO_64.mp4`,
    `https://v.redd.it/${vid}/DASH_audio.mp4`, `https://v.redd.it/${vid}/audio`,
  ]));
  // The post has sound but its audio track couldn't be found: save the picture and say so.
  if (!audio) return { ...base, items: [{ kind: 'direct', url: video, index: 1, noAudio: true }] };
  const seconds = Number(rv.duration) || 0;
  const variants = (tracks.videos.length ? tracks.videos : [{ url: video, height: Number(rv.height) || 0, bandwidth: 0 }]).map((v) => ({
    kind: 'mux', video: v.url, audio, height: v.height, bitrate: v.bandwidth + tracks.audioBandwidth,
    estBytes: v.bandwidth && seconds ? Math.round(((v.bandwidth + tracks.audioBandwidth) * seconds) / 8) : 0,
  }));
  return { ...base, items: [{ ...variants[0], index: 1, variants }] };
}

// Reads the DASH manifest with regular expressions: there is no XML parser in a service worker.
export function parseDash(xml, vid) {
  const out = { video: null, audio: null, videos: [], audioBandwidth: 0 };
  for (const set of String(xml).split(/<AdaptationSet/i).slice(1)) {
    const isAudio = /contentType="audio"|mimeType="audio/i.test(set);
    const isVideo = /contentType="video"|mimeType="video/i.test(set);
    let best = null;
    for (const rep of set.split(/<Representation/i).slice(1)) {
      const bandwidth = Number(rep.match(/bandwidth="(\d+)"/i)?.[1] || 0);
      const height = Number(rep.match(/height="(\d+)"/i)?.[1] || 0);
      const baseUrl = rep.match(/<BaseURL>([^<]+)<\/BaseURL>/i)?.[1];
      if (!baseUrl) continue;
      let url;
      try { url = new URL(decodeEntities(baseUrl.trim()), `https://v.redd.it/${vid}/`).href; } catch { continue; }
      if (!isSiteMediaUrl('reddit', url)) continue;
      // Taller wins; bandwidth breaks ties (height dominates because bandwidth < 1e9).
      const score = isVideo ? height * 1e9 + bandwidth : bandwidth;
      if (!best || score > best.score) best = { score, url, bandwidth };
      if (isVideo && !out.videos.some((v) => v.url === url)) out.videos.push({ url, height, bandwidth });
    }
    if (best && isAudio && !out.audio) { out.audio = best.url; out.audioBandwidth = best.bandwidth; }
    if (best && isVideo && !out.video) out.video = best.url;
  }
  out.videos.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  return out;
}

async function redditDashTracks(dashUrl, vid) {
  if (!isSiteMediaUrl('reddit', dashUrl)) return { video: null, audio: null, videos: [], audioBandwidth: 0 };
  try {
    const res = await net(dashUrl, { cache: 'no-store' }, 'Reddit');
    if (!isSiteMediaUrl('reddit', res.url || dashUrl)) return { video: null, audio: null, videos: [], audioBandwidth: 0 };   // redirected off Reddit's media host
    return parseDash(await res.text(), vid);
  } catch { return { video: null, audio: null, videos: [], audioBandwidth: 0 }; }
}

async function firstExisting(urls) {
  for (const u of urls) {
    try {
      const r = await net(u, { method: 'HEAD', cache: 'no-store' }, 'Reddit');
      if (r.ok && isSiteMediaUrl('reddit', r.url || u)) return u;
    } catch { /* next */ }
  }
  return null;
}

/* -------------------------------------------------------------------- Facebook */

// The numeric ID of the one video an address stands for, or null.
export function fbVideoId(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const p = u.pathname;
  const v = u.searchParams.get('v') || '';
  return p.match(/\/videos\/(?:[^/]+\/)?(\d{6,})\/?$/)?.[1]
    || p.match(/^\/reel\/(\d{6,})\/?$/)?.[1]
    || ((/^\/watch(\/live)?\/?$/.test(p) || p === '/video.php') && /^\d{6,}$/.test(v) ? v : null);
}

// True for addresses that stand for one video or one post, false for feeds, profiles,
// search results and a page's "Videos" tab. Only the path is examined, never the query.
export function fbIsSinglePost(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const p = u.pathname;
  if (u.hostname === 'fb.watch') return /^\/[A-Za-z0-9_-]+\/?$/.test(p);
  if (fbVideoId(url)) return true;
  return /^\/share\/(?:[vrp]\/)?[A-Za-z0-9]+\/?$/.test(p)
    || /\/posts\/[A-Za-z0-9]+\/?$/.test(p)
    || /\/permalink\/\d+\/?$/.test(p)
    || p === '/permalink.php' || p === '/story.php';
}

function unescapeJsonString(s) {
  try { return JSON.parse(`"${s}"`); } catch { return s.replace(/\\\//g, '/'); }
}

const HEAD_CHARS = 1000000;   // meta tags and the title live near the top of a page

function metaContent(html, prop) {
  for (const { tag } of tagsOf(html.slice(0, HEAD_CHARS), 'meta')) {
    if (attrOf(tag, 'property') === prop || attrOf(tag, 'name') === prop) return decodeEntities(attrOf(tag, 'content') || '');
  }
  return '';
}

function titleText(html) {
  for (const { at, tag } of tagsOf(html.slice(0, HEAD_CHARS), 'title')) {
    const start = at + tag.length + 1;
    const end = html.indexOf('<', start);
    return decodeEntities(html.slice(start, end < 0 || end - start > 2000 ? start + 2000 : end));
  }
  return '';
}

// A video address must sit this close (in characters) to the video's ID. Facebook puts the
// next reel's addresses in the same page; measured on real pages, the requested video's
// addresses were within about 2,100 characters of its ID and the next reel's were 11,000+
// away, so anything further than this is treated as belonging to another video.
const FB_NEAR = 6000;
const FB_SAME = 4000;    // addresses this close together belong to the same video (its HD and SD)

// Groups the addresses found in a page into distinct videos. Addresses that sit close
// together are one video; clusters that share an address are the same video seen twice.
function distinctVideos(found) {
  const clusters = [];
  for (const f of [...found].sort((x, y) => x.pos - y.pos)) {
    const last = clusters[clusters.length - 1];
    if (last && f.pos - last.end < FB_SAME) { last.items.push(f); last.end = f.pos; } else clusters.push({ items: [f], end: f.pos });
  }
  const groups = [];
  for (const c of clusters) {
    const merged = { urls: new Set(c.items.map((i) => i.url)), items: [...c.items] };
    for (const g of groups.filter((g) => [...merged.urls].some((u) => g.urls.has(u)))) {
      g.urls.forEach((u) => merged.urls.add(u));
      merged.items.push(...g.items);
      groups.splice(groups.indexOf(g), 1);
    }
    groups.push(merged);
  }
  return groups;
}

// One video has at most one address per quality level.
function oneVideo(items) {
  const perRank = new Map();
  for (const i of items) perRank.set(i.rank, (perRank.get(i.rank) || new Set()).add(i.url));
  return [...perRank.values()].every((urls) => urls.size === 1);
}

// A progressive_urls entry failed if its "failure_reason" is anything but null. The field
// may come before "metadata" (checked on the matched text) or after it: the rest of the
// metadata object, its closing brace, then the rest of the entry.
const fbFailed = (text) => /"failure_reason":(?!null)/.test(text);
const fbFailedAfter = (html, at) => /^[^{}]*\}[^{}]*?"failure_reason":(?!null)/.test(html.slice(at, at + 2000));

// Finds the address of one video in a Facebook page.
// Returns { url }, { ambiguous: true } when it can't tell which video is meant, or null.
export function findFbVideoUrl(html, id) {
  // Best quality first. Only JSON fields are read; free text can't imitate them
  // because Facebook escapes double quotes inside strings.
  // Logged-out pages use the browser_native_* and playable_url* fields; pages for a
  // logged-in user list "progressive_urls", each with a quality label and a failure reason
  // (entries that failed are skipped). [^{}] keeps a match inside one JSON object.
  // Each pattern: [regex, rank of a match (lower is better; -1 skips it)].
  /** @type {Array<[RegExp, (m: RegExpExecArray) => number]>} */
  const patterns = [
    [/"browser_native_hd_url":"([^"]+)"/g, () => 0],
    [/"progressive_url":"([^"]+)"([^{}]*?)"metadata":\{[^{}]*?"quality":"(HD|SD)"/g, (m) => (fbFailed(m[2]) || fbFailedAfter(html, m.index + m[0].length) ? -1 : m[3] === 'HD' ? 1 : 4)],
    [/"playable_url_quality_hd":"([^"]+)"/g, () => 2],
    [/"browser_native_sd_url":"([^"]+)"/g, () => 3],
    [/"playable_url":"([^"]+)"/g, () => 5],
  ];
  const found = [];
  for (const [re, rankOf] of patterns) {
    for (const m of html.matchAll(re)) {
      const rank = rankOf(m);
      const url = rank >= 0 && canonicalUrl(unescapeJsonString(m[1]));
      if (url) found.push({ url, pos: m.index, rank });
    }
  }
  if (!found.length) return null;
  const best = (items) => [...items].sort((x, y) => x.rank - y.rank)[0].url;

  // The requested ID counts only where it is the value of a JSON field named like an ID
  // ("id", "video_id", "videoId", "videoID"). Digits in a caption or comment don't count,
  // nor do fields that merely end in those letters ("paid").
  const idPos = id ? [...html.matchAll(new RegExp(`"(?:id|\\w+_id|\\w+I[dD])":("?)${id}\\1(?!\\d)`, 'g'))].map((m) => m.index) : [];
  if (!idPos.length) {
    // No ID to go by: only safe when the page holds exactly one video.
    const videos = distinctVideos(found);
    return videos.length === 1 && oneVideo(videos[0].items) ? withQualities(videos[0].items) : { ambiguous: true };
  }

  // Take the address nearest to the ID, whatever its quality, then prefer the best
  // quality among the addresses sitting next to that same ID.
  let anchor = null, nearest = Infinity;
  for (const f of found) for (const p of idPos) { const d = Math.abs(f.pos - p); if (d < nearest) { nearest = d; anchor = p; } }
  if (nearest >= FB_NEAR) return null;
  const same = found.filter((f) => Math.abs(f.pos - anchor) < Math.max(FB_SAME, nearest + 1));
  return oneVideo(same) ? withQualities(same) : { url: found.filter((f) => Math.abs(f.pos - anchor) === nearest)[0].url };
}

// The best address of one video, plus its other qualities (HD first, then SD).
function withQualities(items) {
  const urls = [...items].sort((x, y) => x.rank - y.rank).map((i) => i.url).filter((u, i, all) => all.indexOf(u) === i);
  return { url: urls[0], qualities: urls };
}

const FB_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

async function resolveFacebook(url, hint) {
  const many = 'That Facebook page shows many posts. Open the video itself (a /videos/ or /reel/ link), then save from there.';
  if (!fbIsSinglePost(url)) throw new ResolveError(many);
  // Facebook leaves the video addresses out of the page unless the request asks for HTML.
  const res = await net(url, { ...WITH_LOGIN, redirect: 'follow', headers: { Accept: FB_ACCEPT } }, 'Facebook');
  const finalUrl = canonicalUrl(res.url || url) || '';
  if (detectSite(finalUrl) !== 'facebook') throw new ResolveError('Facebook sent that link to another site, so it can’t be saved.');
  let finalPath = '';
  try { finalPath = new URL(finalUrl).pathname; } catch { /* keep empty */ }
  if (/^\/(login|checkpoint)(\/|\.php|$)/i.test(finalPath)) throw new ResolveError('Facebook wants you to log in to see this video. Log in, then try again.');
  if (!fbIsSinglePost(finalUrl)) throw new ResolveError(many);   // a short link that lands on a feed
  const html = await res.text();
  const id = fbVideoId(finalUrl) || fbVideoId(url) || fbVideoId(hint.postUrl || '');
  const video = findFbVideoUrl(html, id);
  if (video?.ambiguous) throw new ResolveError('That Facebook page has more than one video and it isn’t clear which you mean. Open the video itself (a /videos/ or /reel/ link), then save from there.');
  if (!video) throw new ResolveError('Couldn’t find a downloadable video on that Facebook page. Open the video itself (the /videos/ or /reel/ link) and save from there.');
  let title = (metaContent(html, 'og:title') || titleText(html))
    .replace(/\s*\|\s*Facebook\s*$/i, '').trim();
  if (!title || /^(facebook|watch|video)$/i.test(title)) title = metaContent(html, 'og:description') || hint.titleHint || `Facebook video ${id || ''}`.trim();
  return {
    site: 'facebook', id: id || shortHash(finalUrl.split('?')[0]), title, author: '',
    sourceUrl: finalUrl, thumb: canonicalUrl(metaContent(html, 'og:image')),
    items: [{ kind: 'direct', url: video.url, index: 1, variants: (video.qualities || [video.url]).map((url) => ({ kind: 'direct', url })) }],
  };
}

/* --------------------------------------------------------------------- helpers */

function fileStem(url) {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop().replace(/\.[a-z0-9]+$/i, '')) || 'video'; } catch { return 'video'; }
}

export function shortHash(s) {
  let h = 2166136261;
  for (let i = 0; i < (s || '').length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
