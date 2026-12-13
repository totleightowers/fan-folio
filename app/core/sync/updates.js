import { shown } from '../query.js';
import { parseListing, parsePagination, signedInUser } from '../ao3/parse.js';
import { authorSubscriptions, isOrphan, userWorks } from '../ao3/urls.js';

// The Android bridge returns at most 2,000 rows at a time.
export function knownWips(query) {
  const ids = [];
  const sql = `SELECT work_id FROM works w WHERE ${shown('w.complete = 0')}
    AND work_id NOT GLOB '*[^0-9]*' AND work_id GLOB '[1-9]*'
    AND NOT EXISTS (SELECT 1 FROM deleted d WHERE d.work_id = w.work_id)
    ORDER BY COALESCE(updated, published) DESC, work_id DESC LIMIT 1000 OFFSET ?`;
  for (;;) {
    const rows = query(sql, [String(ids.length)]);
    for (const row of rows) ids.push(String(row.work_id));
    if (rows.length < 1000) return ids;
  }
}

/** Check the actual chapter rows. Imported books can have a stale has_text flag. */
export function needsUpdate(held, work) {
  if (!held?.saved_chapters) return true;
  const date = held.updated || held.downloaded_at || held.published;
  return Boolean((work.updated && date && work.updated > date)
    || (work.chapters && work.chapters > held.saved_chapters)
    || (work.complete != null && Boolean(work.complete) !== Boolean(held.complete))
    || (work.words != null && held.words != null && work.words !== held.words)
    || (work.chaptersPlanned != null && work.chaptersPlanned !== held.chapters_planned));
}

function checkAccount(html, user) {
  if (signedInUser(html) !== user) throw new Error('Sign back in to the AO3 account that started this check.');
}

export function parseSubscriptions(html, user) {
  checkAccount(html, user);
  const list = html.match(/<dl\b[^>]*class=["'][^"']*\bsubscription\b[^"']*["'][^>]*>([\s\S]*?)<\/dl>/i);
  if (!list) throw new Error('AO3 did not return your subscriptions list.');
  // Only the subject link in each term. A byline is a work or series subscription.
  const authors = [...list[1].matchAll(/<dt\b[^>]*>\s*<a\b[^>]*\bhref=["']\/users\/([a-z0-9_-]+)\/?["']/gi)]
    .map(match => match[1]);
  return { authors, pagination: parsePagination(html) };
}

/** Re-read the subscription list on restart so removed authors aren't visited.
 * Resume within a catalogue only if the same author still occupies that slot. */
export async function walkSubscriptions({
  user, cursor, read, runnable, blocked, keep, note,
}) {
  const authors = new Set();
  for (let page = 1, pages = 1; page <= pages; page++) {
    if (!await runnable()) return;
    note({ say: 'Reading subscriptions · page ' + page });
    const result = parseSubscriptions(await read(authorSubscriptions(user, page)), user);
    pages = result.pagination.total;
    for (const name of result.authors) if (!isOrphan(name) && !blocked(name)) authors.add(name);
  }

  const names = [...authors];
  const resume = cursor && names[cursor.index] === cursor.author;
  for (let index = resume ? cursor.index : 0; index < names.length; index++) {
    const author = names[index];
    let page = resume && index === cursor.index ? cursor.page : 1;
    for (;;) {
      if (!await runnable()) return;
      if (blocked(author)) break;
      note({ cursor: { index, author, page }, say: 'Author ' + (index + 1) + ' of ' + names.length + ' · ' + author + ' · page ' + page });
      let html;
      try {
        html = await read(userWorks(author, page));
      } catch (error) {
        // A removed account should not prevent the remaining catalogues from being read.
        if (!/\b(403|404)\b/.test(error.message)) throw error;
        note({ issue: 'Could not read the works of ' + author + ' · ' + error.message });
        break;
      }
      if (!await runnable()) return;
      checkAccount(html, user);
      const listing = parseListing(html);
      if (!listing.works.length && !/<ol\b[^>]*class=["'][^"']*\bwork index\b|no (?:works|results) found/i.test(html)) {
        throw new Error('AO3 did not return the works of ' + author + '.');
      }
      if (!blocked(author)) keep(listing.works);
      if (page >= listing.pagination.total) break;
      page++;
    }
  }
  return names.length;
}
