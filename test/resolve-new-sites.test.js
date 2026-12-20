import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, isPostUrl, isSiteMediaUrl, igMediaId, igShortcode, bskyPost, xPostFromPage, X_OPEN_POST } from '../extension/lib/resolve.js';

// A fetch stand-in: each route answers one address pattern; every request is logged.
function fakeFetch(routes) {
  const log = [];
  globalThis.fetch = async (url, opts = {}) => {
    log.push({ url, opts });
    const route = routes.find(([re]) => re.test(url));
    const r = route ? route[1] : { status: 404 };
    return { ok: (r.status || 200) < 400, status: r.status || 200, url, text: async () => r.body || '' };
  };
  return log;
}

/* -------------------------------------------------------------------------- X */

const pagePost = (over = {}) => ({
  id_str: '1', full_text: 'from the page https://t.co/abc', screen_name: 'someone',
  media: [{ type: 'video', media_url_https: 'https://pbs.twimg.com/t.jpg', duration_millis: 8000, variants: [
    { content_type: 'application/x-mpegURL', bitrate: 0, url: 'https://video.twimg.com/a.m3u8' },
    { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/vid/640x360/b.mp4' },
    { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/vid/1280x720/c.mp4' }] }],
  quoted: null, ...over,
});

test('X: a post read from an open x.com tab is used without asking X’s embed endpoint', async () => {
  const log = fakeFetch([]);
  const asked = [];
  const r = await resolve('https://x.com/someone/status/1', {}, { readXPost: async (id) => { asked.push(id); return pagePost(); } });
  assert.deepEqual(asked, ['1']);
  assert.equal(log.length, 0);
  assert.equal(r.items[0].url, 'https://video.twimg.com/vid/1280x720/c.mp4');
  assert.equal(r.title, 'from the page');
  assert.equal(r.author, '@someone');
});

test('X: video addresses from the page that aren’t on X’s media host are dropped', () => {
  const p = xPostFromPage(pagePost({ media: [{ type: 'video', variants: [{ content_type: 'video/mp4', bitrate: 9, url: 'https://evil.example/x.mp4' }, { content_type: 'video/mp4', bitrate: 1, url: 'http://video.twimg.com/plain.mp4' }] }] }));
  assert.deepEqual(p.mediaDetails[0].video_info.variants, []);
  assert.equal(xPostFromPage({ id_str: 'not digits' }), null);
  assert.equal(xPostFromPage(null), null);
});

test('X: a quoted post’s video is found through the page data too', async () => {
  fakeFetch([]);
  const quoted = pagePost({ id_str: '2', screen_name: 'other', full_text: 'quoted' });
  const r = await resolve('https://x.com/someone/status/1', { quoted: true }, { readXPost: async () => pagePost({ media: [], quoted }) });
  assert.equal(r.author, '@other');
  assert.equal(r.id, '2');
});

test('X: when the post isn’t open and the embed endpoint says 403, the user is told to open it on x.com', async () => {
  fakeFetch([[/tweet-result/, { status: 403, body: '{"error":"Forbidden."}' }]]);
  await assert.rejects(resolve('https://x.com/a/status/1', {}, { readXPost: async () => null }), (e) => e.message === X_OPEN_POST);
});

test('X: the embed endpoint is still used when no tab has the post', async () => {
  fakeFetch([[/tweet-result/, { body: JSON.stringify({ id_str: '1', text: 'hi', user: { screen_name: 'a' },
    mediaDetails: [{ type: 'video', video_info: { variants: [{ content_type: 'video/mp4', bitrate: 1, url: 'https://video.twimg.com/a.mp4' }] } }] }) }]]);
  const r = await resolve('https://x.com/a/status/1', {}, { readXPost: async () => { throw new Error('no tabs'); } });
  assert.equal(r.items[0].url, 'https://video.twimg.com/a.mp4');
});

/* ------------------------------------------------------------------ Instagram */

test('Instagram: post addresses', () => {
  for (const u of ['https://www.instagram.com/p/DhBF_Q8B90c/', 'https://instagram.com/reel/DhBF_Q8B90c', 'https://www.instagram.com/reels/DhBF_Q8B90c/',
    'https://www.instagram.com/instagram/reel/DhBF_Q8B90c/', 'https://www.instagram.com/tv/DhBF_Q8B90c/']) assert.equal(isPostUrl(u), true, u);
  for (const u of ['https://www.instagram.com/', 'https://www.instagram.com/instagram/', 'https://www.instagram.com/reels/', 'https://www.instagram.com/explore/']) assert.equal(isPostUrl(u), false, u);
  assert.equal(igShortcode('https://www.instagram.com/p/AbC_d-1/?img_index=2'), 'AbC_d-1');
  assert.equal(igMediaId('DhBF_Q8B90c'), '4053547477356764444');
  assert.equal(isSiteMediaUrl('instagram', 'https://scontent-hou1-1.cdninstagram.com/v.mp4'), true);
  assert.equal(isSiteMediaUrl('instagram', 'https://cdninstagram.com.evil.example/v.mp4'), false);
});

const igVideo = (name, extra = {}) => ({ media_type: 2, video_versions: [
  { width: 480, height: 854, url: `https://scontent.cdninstagram.com/${name}-480.mp4` },
  { width: 720, height: 1280, url: `https://scontent.cdninstagram.com/${name}-720.mp4` },
  { width: 720, height: 1280, url: `https://scontent.cdninstagram.com/${name}-720.mp4` },
  { width: 1080, height: 1920, url: `https://evil.example/${name}.mp4` }],
  image_versions2: { candidates: [{ width: 1080, url: 'https://scontent.cdninstagram.com/big.jpg' }, { width: 320, url: 'https://scontent.cdninstagram.com/small.jpg' }] }, ...extra });

test('Instagram: a reel, with the browser’s login and Instagram’s app ID', async () => {
  const log = fakeFetch([[/api\/v1\/media\/4053547477356764444\/info\//, { body: JSON.stringify({ items: [{ code: 'DhBF_Q8B90c', product_type: 'clips', user: { username: 'instagram' }, caption: { text: 'A  reel\ncaption' }, ...igVideo('r') }] }) }]]);
  const r = await resolve('https://www.instagram.com/instagram/reel/DhBF_Q8B90c/?igsh=abc');
  assert.equal(log[0].opts.credentials, 'include');
  assert.equal(log[0].opts.headers['X-IG-App-ID'], '936619743392459');
  assert.deepEqual(r.items[0].variants.map((v) => v.url), ['https://scontent.cdninstagram.com/r-720.mp4', 'https://scontent.cdninstagram.com/r-480.mp4']);
  assert.equal(r.items[0].variants[0].height, 720);
  assert.equal(r.title, 'A reel caption');
  assert.equal(r.author, '@instagram');
  assert.equal(r.sourceUrl, 'https://www.instagram.com/reel/DhBF_Q8B90c/');
  assert.equal(r.thumb, 'https://scontent.cdninstagram.com/small.jpg');
});

test('Instagram: a carousel gives its videos in order; img_index picks one slide', async () => {
  const body = JSON.stringify({ items: [{ code: 'AbCdEfGhIjK', media_type: 8, user: { username: 'a' }, carousel_media: [
    { media_type: 1, image_versions2: { candidates: [] } }, igVideo('one'), igVideo('two')] }] });
  fakeFetch([[/info/, { body }]]);
  let r = await resolve('https://www.instagram.com/p/AbCdEfGhIjK/');
  assert.deepEqual(r.items.map((i) => [i.index, i.url]), [[1, 'https://scontent.cdninstagram.com/one-720.mp4'], [2, 'https://scontent.cdninstagram.com/two-720.mp4']]);
  r = await resolve('https://www.instagram.com/p/AbCdEfGhIjK/?img_index=3');
  assert.deepEqual(r.items.map((i) => [i.index, i.url]), [[2, 'https://scontent.cdninstagram.com/two-720.mp4']]);
  r = await resolve('https://www.instagram.com/p/AbCdEfGhIjK/', { index: 1 });
  assert.deepEqual(r.items.map((i) => i.index), [1]);
});

test('Instagram: logged out, missing, and picture-only posts say what is wrong', async () => {
  fakeFetch([[/info/, { status: 401, body: '{"message":"login_required"}' }]]);
  await assert.rejects(resolve('https://www.instagram.com/p/AbCdEfGhIjK/'), /Log in to Instagram/);
  fakeFetch([[/info/, { body: '<html>login</html>' }]]);
  await assert.rejects(resolve('https://www.instagram.com/p/AbCdEfGhIjK/'), /Log in to Instagram/);
  fakeFetch([[/info/, { status: 404 }]]);
  await assert.rejects(resolve('https://www.instagram.com/p/AbCdEfGhIjK/'), /doesn’t exist/);
  fakeFetch([[/info/, { body: JSON.stringify({ items: [{ media_type: 1 }] }) }]]);
  await assert.rejects(resolve('https://www.instagram.com/p/AbCdEfGhIjK/'), /No video/);
});

/* -------------------------------------------------------------------- Bluesky */

const DID = 'did:plc:z72i7hdynmk6r22z27h6tvur';
const CID = 'bafkreihebihyhaivkhrvdkqrkpdvqsbjw5z5slso4mgrmxbihgnzby463m';
const PDS = 'https://puffball.us-east.host.bsky.network';
const thumb = `https://video.bsky.app/watch/${encodeURIComponent(DID)}/${CID}/thumbnail.jpg`;
const videoView = (did = DID) => ({ $type: 'app.bsky.embed.video#view', cid: CID, playlist: 'https://video.bsky.app/x/playlist.m3u8', thumbnail: thumb.replace(DID, did) });
const plc = [/plc\.directory\/did:plc:/, { body: JSON.stringify({ service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] }) }];

test('Bluesky: post addresses', () => {
  assert.deepEqual(bskyPost('https://bsky.app/profile/bsky.app/post/3n4pwhcnzok2b'), { actor: 'bsky.app', rkey: '3n4pwhcnzok2b' });
  assert.deepEqual(bskyPost(`https://bsky.app/profile/${DID}/post/3n4pwhcnzok2b`), { actor: DID, rkey: '3n4pwhcnzok2b' });
  for (const u of ['https://bsky.app/', 'https://bsky.app/profile/bsky.app', 'https://bsky.app/profile/bsky.app/post/', 'https://bsky.app/profile/a b/post/x']) assert.equal(isPostUrl(u), false, u);
  assert.equal(isSiteMediaUrl('bluesky', `${PDS}/xrpc/com.atproto.sync.getBlob`), true);
  assert.equal(isSiteMediaUrl('bluesky', 'https://puffball-us-east-host-bsky-network-public.8443bac20f1f475b04c034a0d98c7ed9.r2.cloudflarestorage.com/blocks/x'), true);
  assert.equal(isSiteMediaUrl('bluesky', 'https://someone-else.abc123.r2.cloudflarestorage.com/x.mp4'), false);
});

test('Bluesky: a video post saves the uploaded file from the author’s server', async () => {
  const log = fakeFetch([
    [/resolveHandle\?handle=bsky\.app/, { body: JSON.stringify({ did: DID }) }],
    [/getPosts/, { body: JSON.stringify({ posts: [{ uri: 'x', author: { did: DID, handle: 'bsky.app' }, record: { text: 'Editing is here', embed: { video: { size: 5005859 } } }, embed: videoView() }] }) }],
    plc,
  ]);
  const r = await resolve('https://bsky.app/profile/bsky.app/post/3n4pwhcnzok2b');
  assert.equal(r.site, 'bluesky');
  assert.equal(r.items[0].url, `${PDS}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(DID)}&cid=${CID}`);
  assert.equal(r.items[0].variants[0].estBytes, 5005859);
  assert.equal(r.thumb, thumb);
  assert.equal(r.title, 'Editing is here');
  assert.equal(r.author, '@bsky.app');
  assert.ok(log.some((e) => e.url.includes(encodeURIComponent(`at://${DID}/app.bsky.feed.post/3n4pwhcnzok2b`))));
});

test('Bluesky: a quote of a video post saves the quoted video, from the quoted author’s server', async () => {
  const OTHER = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
  fakeFetch([
    [/getPosts/, { body: JSON.stringify({ posts: [{ author: { did: DID, handle: 'a.test' }, record: { text: 'look' }, embed: { $type: 'app.bsky.embed.record#view', record: { $type: 'app.bsky.embed.record#viewRecord', author: { did: OTHER }, embeds: [videoView(OTHER)] } } }] }) }],
    plc,
  ]);
  const r = await resolve(`https://bsky.app/profile/${DID}/post/3n4pwhcnzok2b`);
  assert.match(r.items[0].url, new RegExp(`did=${encodeURIComponent(OTHER)}&`));
});

test('Bluesky: posts without a video, and unknown accounts, say so', async () => {
  fakeFetch([[/getPosts/, { body: JSON.stringify({ posts: [{ author: { did: DID }, record: { text: 'hi' } }] }) }], plc]);
  await assert.rejects(resolve(`https://bsky.app/profile/${DID}/post/3n4pwhcnzok2b`), /No video/);
  fakeFetch([[/resolveHandle/, { status: 400 }]]);
  await assert.rejects(resolve('https://bsky.app/profile/nobody.example/post/3n4pwhcnzok2b'), /doesn’t know that account/);
  fakeFetch([[/getPosts/, { body: JSON.stringify({ posts: [] }) }]]);
  await assert.rejects(resolve(`https://bsky.app/profile/${DID}/post/3n4pwhcnzok2b`), /doesn’t exist/);
});
