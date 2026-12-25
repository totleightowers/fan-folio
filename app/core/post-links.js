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
async function embedLinks(postId, request) {
  const response = await request('post:' + postId);
  if (response.status === 429) throw new Error('X is busy. Try this post again later.');
  if (!response.ok) throw new Error('Could not read that post. Check that it is public and still available.');
  let embed;
  try { embed = JSON.parse(await response.text()); } catch { /* Invalid response below. */ }
  if (typeof embed?.html !== 'string' || postIdFrom(embed.url) !== postId) {
    throw new Error('X did not return the requested post. Try again later.');
  }
  return Array.from(embed.html.matchAll(/<a\s[^>]*?\bhref=["']([^"']+)["']/gi), m => decodeEntities(m[1]));
}

function publicPost(post) {
  return typeof post?.id === 'string' && postIdFrom(post.url) === post.id
    && post.type === 'status' && !post.author?.protected && typeof post.author?.id === 'string';
}

// FxEmbed returns the requested status separately, even when it is also in
// the author's thread. Never scan profile fields, media, or bystander replies.
function threadPosts(data, id) {
  if (data?.code !== 200 || !publicPost(data.status) || data.status.id !== id) return null;
  const posts = (Array.isArray(data.thread) ? data.thread : [])
    .filter(post => publicPost(post) && post.author.id === data.status.author.id);
  if (!posts.some(post => post.id === id)) posts.unshift(data.status);
  return { posts: posts.map(postInfo), status: data.status };
}

function postInfo(post) {
  const facets = post.raw_text?.facets;
  const links = Array.isArray(facets)
    ? facets.filter(f => f?.type === 'url').map(f => f.replacement || f.original)
    : String(post.text ?? '').match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  return { id: post.id, links, replies: post.replies, quote: post.quote };
}

const LEVELS = 4, MAX_THREADS = 100, MAX_SHORT_LINKS = 256;

export async function postWorks(postId, { request, resolveChapter, resolveSeries, onProgress }) {
  const ids = new Set(), targets = new Set(), visited = new Set(), shortcuts = new Set();
  const limited = new Set();
  let failed = 0, incomplete = false, lookups = 0;
  async function lookup(key) {
    const service = key.startsWith('conversation:') ? 'thread' : key.split(':')[0];
    if (limited.has(service)) return { status: 429 };
    const response = await request(key);
    if (response.status === 429) limited.add(service);
    return response;
  }

  function enqueue(next, id, quote = null) {
    if (!next || !id || visited.has(id)) return;
    if (next.has(id) && !quote) return;
    if (!next.has(id) && next.size >= MAX_THREADS) { incomplete = true; return; }
    next.set(id, quote);
  }

  async function collect(link, next) {
    let url = webUrl(link);
    if (url?.hostname === 't.co' && /^\/[a-zA-Z0-9]{1,32}$/.test(url.pathname)) {
      if (shortcuts.has(url.pathname)) return;
      if (shortcuts.size >= MAX_SHORT_LINKS) { incomplete = true; return; }
      shortcuts.add(url.pathname);
      const result = await lookup('short:' + url.pathname.slice(1));
      url = [301,302,303,307,308].includes(result.status) ? webUrl(await result.text()) : null;
      if (!url) { failed++; return; }
    }
    if (!url) return;
    if (!AO3_HOSTS.has(url.hostname)) {
      enqueue(next, postIdFrom(url.href));
      return;
    }
    if (!/^\/(?:collections\/[^/]+\/)?(?:works|chapters|series|downloads)\/\d+/.test(url.pathname)) return;
    const target = linkTarget(url.href);
    const key = JSON.stringify(target);
    if (targets.has(key)) return;
    targets.add(key);
    if (target.kind === 'work') ids.add(target.workId);
    if (target.kind === 'chapter') ids.add(await resolveChapter(target.chapterId));
    if (target.kind === 'series') for (const id of await resolveSeries(target.seriesId)) ids.add(id);
  }

  async function read(id, quote) {
    // A complete standalone quote needs no second network request.
    if (quote?.replies === 0 && !quote.replying_to) return { posts: [postInfo(quote)] };
    try {
      const result = await lookup('thread:' + id);
      const page = result.ok && threadPosts(JSON.parse(await result.text()), id);
      if (page) return page;
    } catch { /* The public thread service may be unavailable. */ }
    incomplete = true;
    if (quote) return { posts: [postInfo(quote)] };
    return { posts: [{ id, links: await embedLinks(id, lookup) }] };
  }

  async function scan(posts, level, next) {
    const before = ids.size;
    for (const post of posts) {
      if (visited.has(post.id)) continue;
      visited.add(post.id);
      const links = [...post.links];
      if (publicPost(post.quote)) {
        // The recommendation itself is often already embedded, even at
        // the depth limit. Only opening its thread costs another level.
        enqueue(next, post.quote.id, post.quote);
        for (const link of postInfo(post.quote).links) {
          if (AO3_HOSTS.has(webUrl(link)?.hostname)) links.push(link);
        }
      }
      for (const link of links) {
        try { await collect(link, next); } catch { failed++; }
      }
    }
    await onProgress?.({ level, checked: lookups, workIds: [...ids].slice(before) });
  }

  // The thread endpoint follows one chain. Authors also post whole lists
  // as sibling replies to a single status. Page those at the same level.
  async function siblings(status, level, next) {
    const seen = new Set(), cursors = new Set();
    let cursor = '';
    do {
      if (lookups >= MAX_THREADS) { incomplete = true; return; }
      lookups++;
      let data;
      try {
        const result = await lookup('conversation:' + status.id + (cursor ? ':' + cursor : ''));
        if (result.ok) data = JSON.parse(await result.text());
      } catch { /* Keep the original chain when the extra page fails. */ }
      // FxEmbed can return an empty terminal page without a status.
      if (cursor && data?.code === 200 && data.status === null
          && Array.isArray(data.replies) && !data.replies.length) return;
      if (data?.code !== 200 || !publicPost(data.status) || data.status.id !== status.id
          || data.status.author.id !== status.author.id || !Array.isArray(data.replies)) {
        incomplete = true;
        return;
      }
      const replies = data.replies.filter(p => publicPost(p) && p.author.id === status.author.id);
      const before = seen.size;
      for (const post of replies) seen.add(post.id);
      await scan(replies.map(postInfo), level, next);
      cursor = data.cursor?.bottom;
      if (!cursor || seen.size >= status.replies) return;
      if (seen.size === before || typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/.test(cursor)
          || cursors.has(cursor)) {
        incomplete = true;
        return;
      }
      cursors.add(cursor);
    } while (cursor);
  }

  // Links from extra replies can outnumber the entire index. Read the
  // main chains breadth first, then expand those extra links at their
  // original levels with whatever remains of the same request budget.
  const levels = () => Array.from({ length: LEVELS }, () => new Map());
  const primary = levels(), supplemental = levels();
  primary[0].set(postId, null);
  for (const queue of [primary, supplemental]) {
    for (const [index, current] of queue.entries()) {
      const next = queue[index + 1];
      for (const [id, quote] of current) {
        if (visited.has(id)) continue;
        let cursor = id;
        do {
          if (lookups >= MAX_THREADS) { incomplete = true; break; }
          lookups++;
          let page;
          try { page = await read(cursor, cursor === id ? quote : null); }
          catch (error) {
            if (cursor === postId) throw error;
            visited.add(cursor);
            failed++;
            break;
          }
          const { posts, status } = page;
          const last = posts.at(-1);
          // A long chain can repeat the prefix on its continuation page.
          const resume = posts.length >= 31 && last.replies > 0 && !visited.has(last.id)
            && last.id !== cursor;
          await scan(posts, index + 1, next);
          if (status?.replies > 1 && (last.id !== status.id || posts.length === 1)) {
            await siblings(status, index + 1, supplemental[index + 1]);
          }
          cursor = resume ? last.id : null;
        } while (cursor);
      }
    }
  }
  return { workIds: [...ids], failed, incomplete };
}
