// Reads one X post from an open x.com tab, from the data X's own web app already holds.
//
// Since December 2026 X's embed endpoint (cdn.syndication.twimg.com/tweet-result) refuses
// requests that don't carry a signature made by X's own scripts. The x.com page has
// already loaded every post it shows, so the background asks the page instead.
//
// `readXPostInPage` is handed to chrome.scripting.executeScript and runs in the page's
// own JavaScript world, so it must be self-contained: no imports, no outside variables.
// It only reads; it sends nothing and changes nothing. What it returns came from a web
// page and is checked again by xPostFromPage in lib/resolve.js.

/** @param {string} id  the post's numeric ID */
export function readXPostInPage(id) {
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const pick = (t) => (t && typeof t === 'object' ? {
    id_str: str(t.id_str, 25),
    full_text: str(t.full_text || t.text, 2000),
    screen_name: str(t.user?.screen_name || t.core?.user_results?.result?.legacy?.screen_name, 20),
    media: (Array.isArray(t.extended_entities?.media) ? t.extended_entities.media : []).slice(0, 20).map((m) => ({
      type: str(m?.type, 20),
      media_url_https: str(m?.media_url_https, 500),
      duration_millis: Number(m?.video_info?.duration_millis) || 0,
      variants: (Array.isArray(m?.video_info?.variants) ? m.video_info.variants : []).slice(0, 20).map((v) => ({
        content_type: str(v?.content_type, 50), bitrate: Number(v?.bitrate) || 0, url: str(v?.url, 1000),
      })),
    })),
  } : null);
  // Each post on the page is an <article>; the nearest component above it that has a
  // `tweet` prop holds that post.
  for (const el of document.querySelectorAll('article')) {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let f = key ? el[key] : null;
    for (let depth = 0; f && depth < 40; depth++, f = f.return) {
      const t = f.memoizedProps?.tweet;
      if (!t || typeof t !== 'object') continue;
      for (const c of [t, t.retweeted_status, t.quoted_status, t.retweeted_status?.quoted_status]) {
        if (c && c.id_str === id) return { ...pick(c), quoted: pick(c.quoted_status) };
      }
      break;
    }
  }
  return null;
}
