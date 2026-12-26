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
  return { posts: posts.map(postInfo), status: postInfo(data.status) };
}

function postInfo(post) {
  const facets = post.raw_text?.facets;
  const links = Array.isArray(facets)
    ? facets.filter(f => f?.type === 'url').map(f => f.replacement || f.original)
    : String(post.text ?? '').match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  return {
    id: post.id, authorId: post.author.id,
    handle: String(post.author.screen_name || '').toLowerCase(),
    links, replies: post.replies, replyingTo: post.replying_to, quote: post.quote,
  };
}

const LINK_LEVELS = 4, AUTHOR_LEVELS = 6, MAX_SHORT_LINKS = 256;

export async function postWorks(postId, { request, resolveChapter, resolveSeries, onProgress }) {
  const ids = new Set(), targets = new Set(), visited = new Set(), shortcuts = new Set();
  const limited = new Set();
  let failed = 0, incomplete = false, lookups = 0, root;

  function found(id, batch) {
    if (ids.has(id)) return;
    ids.add(id);
    batch.push(id);
  }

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
    next.set(id, quote);
  }

  async function collect(link, level, next, batch) {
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
      // Beyond the usual link depth only continue the shared author's
      // own index. Check the returned author ID too, since URLs can lie.
      if (level < LINK_LEVELS || url.pathname.split('/')[1].toLowerCase() === root?.handle) {
        enqueue(next, postIdFrom(url.href));
      }
      return;
    }
    if (!/^\/(?:collections\/[^/]+\/)?(?:works|chapters|series|downloads)\/\d+/.test(url.pathname)) return;
    const target = linkTarget(url.href);
    const key = JSON.stringify(target);
    if (targets.has(key)) return;
    targets.add(key);
    if (target.kind === 'work') found(target.workId, batch);
    if (target.kind === 'chapter') found(await resolveChapter(target.chapterId), batch);
    if (target.kind === 'series') for (const id of await resolveSeries(target.seriesId)) found(id, batch);
  }

  async function read(id, quote, level) {
    // A complete standalone quote needs no second network request.
    if (quote?.replies === 0 && !quote.replyingTo) return { posts: [quote] };
    try {
      const result = await lookup('thread:' + id);
      const page = result.ok && threadPosts(JSON.parse(await result.text()), id);
      if (page) return page;
    } catch { /* The public thread service may be unavailable. */ }
    incomplete = true;
    // Even if /thread failed, a validated quote can identify the author
    // and anchor a separate conversation lookup for sibling replies.
    if (quote) return { posts: [quote], status: quote };
    if (level > LINK_LEVELS) throw new Error('Could not verify the linked author.');
    return { posts: [{ id, links: await embedLinks(id, lookup) }] };
  }

  async function scan(posts, level, next) {
    const batch = [];
    for (const post of posts) {
      if (visited.has(post.id)) continue;
      visited.add(post.id);
      const links = [...post.links];
      if (publicPost(post.quote)) {
        // Keep only the fields needed to walk the quote, not its media
        // or the account profile for every entry in a large list.
        const quote = postInfo(post.quote);
        if (level < LINK_LEVELS || quote.authorId === root?.authorId) enqueue(next, quote.id, quote);
        for (const link of quote.links) {
          if (AO3_HOSTS.has(webUrl(link)?.hostname)) links.push(link);
        }
      }
      for (const link of links) {
        try { await collect(link, level, next, batch); } catch { failed++; }
      }
    }
    await onProgress?.({ level, checked: lookups, workIds: batch });
  }

  // The thread endpoint follows one chain. Authors also post whole lists
  // as sibling replies to a single status. Page those at the same level.
  async function siblings(status, level, next) {
    const seen = new Set(), cursors = new Set();
    let cursor = '', authorReplies = 0;
    do {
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
          || data.status.author.id !== status.authorId || !Array.isArray(data.replies)) {
        incomplete = true;
        return;
      }
      // A page of other people's replies can precede another author page.
      // Count unique posts for pagination, but only scan the author's links.
      const before = seen.size;
      const replies = [];
      for (const post of data.replies) {
        if (!publicPost(post) || seen.has(post.id)) continue;
        seen.add(post.id);
        if (post.author.id === status.authorId) replies.push(postInfo(post));
      }
      authorReplies += replies.length;
      await scan(replies, level, next);
      cursor = data.cursor?.bottom;
      if (!cursor || authorReplies >= status.replies) return;
      if (seen.size === before || typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/.test(cursor)
          || cursors.has(cursor)) {
        incomplete = true;
        return;
      }
      cursors.add(cursor);
    } while (cursor);
  }

  // Process a whole level before advancing so the shortest route to a
  // shared list wins. Release queued quotes as we go on large indexes.
  let current = new Map([[postId, null]]);
  for (let level = 1; current?.size; level++) {
    const next = level < AUTHOR_LEVELS ? new Map() : null;
    for (const [id, quote] of current) {
      current.delete(id);
      if (visited.has(id)) continue;
      // A standalone quote's AO3 links were collected on the parent
      // page. A quote with replies can itself start another list.
      if (quote?.replies === 0 && !quote.replyingTo && !quote.quote
          && quote.links.every(link => AO3_HOSTS.has(webUrl(link)?.hostname))) {
        visited.add(id);
        continue;
      }
      let cursor = id;
      do {
        lookups++;
        let page;
        try { page = await read(cursor, cursor === id ? quote : null, level); }
        catch (error) {
          if (cursor === postId) throw error;
          visited.add(cursor);
          failed++;
          break;
        }
        const { posts, status } = page;
        if (cursor === postId) root = status;
        if (level > LINK_LEVELS && posts[0].authorId !== root?.authorId) break;
        const last = posts.at(-1);
        // A long chain can repeat the prefix on its continuation page.
        const resume = posts.length >= 31 && last.replies > 0 && !visited.has(last.id)
          && last.id !== cursor;
        await scan(posts, level, next);
        if (status?.replies > 1 && (last.id !== status.id || posts.length === 1)) {
          await siblings(status, level, next);
        }
        cursor = resume ? last.id : null;
      } while (cursor);
    }
    current = next;
  }
  return { workIds: [...ids], failed, incomplete };
}
