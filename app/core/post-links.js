import { AO3_HOSTS, linkTarget } from './ao3/urls.js';
import { decodeEntities } from './epub.js';

function webUrl(text) {
  try {
    const url = new URL(text);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.port) return url;
  } catch { /* Ignore malformed links. */ }
  return null;
}

export function postIdFrom(input) {
  const text = String(input ?? '').trim();
  const url = webUrl(/^https?:\/\//i.test(text) ? text : 'https://' + text);
  if (!url || !/^(?:(?:mobile|www)\.)?(?:twitter|x)\.com$/.test(url.hostname)) return null;
  return /^\/(?:\w{1,15}|i\/web)\/status(?:es)?\/([1-9]\d{0,19})(?:\/(?:photo|video)\/\d+)?\/?$/.exec(url.pathname)?.[1] ?? null;
}

// X's embed HTML is untrusted. Read link attributes without loading the markup
// in the WebView, where images and other resources could trigger requests.
export async function postWorks(postId, { request, resolveChapter, resolveSeries }) {
  const response = await request('post:' + postId);
  if (response.status === 429) throw new Error('X is busy. Try this post again later.');
  if (!response.ok) throw new Error('Could not read that post. Check that it is public and still available.');
  let embed;
  try { embed = JSON.parse(await response.text()); } catch { /* Invalid response below. */ }
  if (typeof embed?.html !== 'string' || postIdFrom(embed.url) !== postId) {
    throw new Error('X did not return the requested post. Try again later.');
  }
  const links = new Set();
  for (const match of embed.html.matchAll(/<a\s[^>]*?\bhref=["']([^"']+)["']/gi)) {
    links.add(decodeEntities(match[1]));
  }
  const ids = new Set(), seen = new Set();
  let failed = 0, limited = false;
  for (const link of links) {
    let url = webUrl(link);
    if (url?.hostname === 't.co' && /^\/[a-zA-Z0-9]{1,32}$/.test(url.pathname)) {
      if (limited) { failed++; continue; }
      const result = await request('short:' + url.pathname.slice(1));
      if (result.status === 429) limited = true;
      url = [301,302,303,307,308].includes(result.status) ? webUrl(await result.text()) : null;
      if (!url) { failed++; continue; }
    }
    if (!url || !AO3_HOSTS.has(url.hostname)
        || !/^\/(?:collections\/[^/]+\/)?(?:works|chapters|series|downloads)\/\d+/.test(url.pathname)) continue;
    const target = linkTarget(url.href);
    const key = JSON.stringify(target);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      if (target.kind === 'work') ids.add(target.workId);
      if (target.kind === 'chapter') ids.add(await resolveChapter(target.chapterId));
      if (target.kind === 'series') for (const id of await resolveSeries(target.seriesId)) ids.add(id);
    } catch { failed++; }
  }
  return { workIds: [...ids], failed };
}
