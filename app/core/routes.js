/**
 * Every question the app asks of a library, in one place.
 *
 * The app answered these itself, through the bridge to Android's SQLite, and
 * the dev server answered them again in its own words over HTTP. Two copies
 * of each query meant a browser test proved the server's copy and said
 * nothing about the one that ships. Both now call this, handing in the only
 * thing that differs between them: how a query reaches a database.
 *
 * `sql(query, args)` returns rows. Arguments arrive as the caller gives them;
 * the Android side binds everything as text, which is why counts are written
 * into the SQL by `lim()` and never bound.
 */
import { FF_VISITS } from './store/visits.js';
import { renderChapter, sanitiseHtml } from './render.js';
import { search } from './discover.js';
import { readingStatus } from './reading.js';
import { buildWorksQuery, buildFacetQuery, buildColumnFacet, buildAuthorFacet, buildAuthorCount, TAG_KINDS, STATES, COMPLETED, LOCAL_LAST_READ, shown } from './query.js';

/** A count safe to inline: an integer, clamped, never reader-supplied text. */
const lim = (n, fallback = 50, max = 500) => {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) && v >= 0 ? Math.min(v, max) : fallback;
};

const WORK = '((?:\\d+|epub-[a-z0-9]+))';

/** Thrown by a route that needs rows it does not have yet. */
class Awaiting extends Error {
  constructor(promise) { super('awaiting a query'); this.promise = promise; }
}

/**
 * The same routes, over a database that answers later.
 *
 * On the phone a query crosses a bridge, and the page did nothing else while
 * it waited: no tap acknowledged, no animation started, until SQLite came
 * back. Asking without waiting needs the routes to pause mid-way, and they
 * are written straight through, thirty queries of them.
 *
 * So they are run as written. A query whose rows are not in hand yet throws;
 * that query is awaited, its rows are kept, and the route is run again from
 * the top, this time getting further. Every query still runs exactly once,
 * and a route is only reads, so starting it again changes nothing.
 */
export function createAsyncReadRoutes(sqlAsync) {
  async function read(path) {
    const answers = new Map();
    const sql = (query, args = []) => {
      const key = `${query}\u0000${JSON.stringify(args)}`;
      const known = answers.get(key);
      if (known) {
        if (known.error) throw known.error;
        return known.rows;
      }
      throw new Awaiting(Promise.resolve().then(() => sqlAsync(query, args)).then(
        (rows) => { answers.set(key, { rows }); },
        (error) => { answers.set(key, { error }); }));
    };
    const routes = createReadRoutes(sql);
    // Far more passes than any route has queries; a route that never settles is a fault, not a wait.
    for (let pass = 0; pass < 400; pass++) {
      try {
        return routes.read(path);
      } catch (e) {
        if (!(e instanceof Awaiting)) throw e;
        await e.promise;
      }
    }
    throw new Error(`a read did not settle: ${path}`);
  }
  return { read };
}

/* A route that catches its own errors must let a wait through, or it would
   answer "nothing found" for rows that are merely on their way. */
const waiting = (e) => { if (e instanceof Awaiting) throw e; };

export function createReadRoutes(sql) {
  const one = (query, args) => sql(query, args)[0] ?? null;

  // On Android, enqueue independent reads together. SQLite still runs on its
  // single worker, but no query needs a JavaScript callback to start the next.
  function together(queries, args) {
    const pending = [];
    const rows = queries.map(query => {
      try { return sql(query, args); }
      catch (e) {
        if (!(e instanceof Awaiting)) throw e;
        pending.push(e.promise);
      }
    });
    if (pending.length) throw new Awaiting(Promise.all(pending));
    return rows;
  }

  const LOCAL = {
    '/api/works': (params) => {
      const filters = { ...params };
      if (params.tag) {
        filters.include = filters.include ? `${filters.include}\t${params.tag}` : params.tag;
      }
      const q = buildWorksQuery(filters);
      return {
        total: sql(q.countSql, q.args)[0].n,
        works: sql(q.sql, q.args),
      };
    },

    /**
     * The home screen, computed locally.
     *
     * This existed only on the dev server, so the APK asked for a route that was
     * not there and the whole home view failed with "no route for /api/home".
     * Anything the server can answer, the bridge has to answer too — that is the
     * entire point of the seam.
     */
    // Keep the full /api/home response for existing clients. The app can draw
    // shelves independently of the tag rankings further down the page.
    browse: () => {
      const top = (kind, limit) => sql(
        `SELECT t.name, count(*) AS n FROM tags t
         WHERE t.kind = ? AND t.work_id IN (SELECT w.work_id FROM works w WHERE ${shown('1=1')})
         GROUP BY t.name ORDER BY n DESC, t.name LIMIT ${lim(limit, 12)}`,
        [kind]);
      return {
        fandom: top('fandom', 14), relationship: top('relationship', 14),
        character: top('character', 12), freeform: top('freeform', 14),
        rating: sql(`SELECT rating AS name, count(*) AS n FROM works w
                     WHERE rating IS NOT NULL AND rating <> '' AND ${shown('1=1')}
                     GROUP BY rating ORDER BY n DESC`),
      };
    },

    home: (part) => {
      const criteria = {
        reading: STATES.reading,
        added: '1=1',
        updated: 'w.updated IS NOT NULL',
        long: `w.complete = 1 AND ${STATES.unread}`,
        short: `w.complete = 1 AND w.words < 5000 AND ${STATES.unread}`,
      };
      // All counts share the same visibility and reading rules. Compute them
      // in one scan, using exactly the predicates that fill each shelf.
      const counts = Object.entries(criteria).map(([key, where]) =>
        `count(CASE WHEN ${where} THEN 1 END) AS shelf_${key}`);
      const totals = one(`SELECT count(*) AS works, COALESCE(sum(w.words),0) AS words,
          COALESCE(sum(CASE WHEN ${COMPLETED} THEN w.words ELSE 0 END),0) AS wordsRead,
          count(CASE WHEN ${COMPLETED} THEN 1 END) AS finished,
          count(CASE WHEN r.marked_later = 1 THEN 1 END) AS later
          ${part === 'stats' ? '' : ', ' + counts.join(', ')}
        FROM works w LEFT JOIN reading r ON r.work_id = w.work_id WHERE ${shown('1=1')}`);
      const { works, words, finished, wordsRead, later } = totals;
      const stats = { works, words, finished, wordsRead, later };
      if (part === 'stats') return { stats };
      const shelf = (key, title, order) => ({
        key, title, total: totals['shelf_' + key],
        works: !totals['shelf_' + key] ? [] : sql(`
        SELECT w.work_id, w.title, w.authors, w.summary, w.words, w.chapter_count, w.complete, w.rating,
               w.rec, w.visits, ${FF_VISITS} AS ff_visits,
               r.chapter AS at_chapter, r.chapters_read, r.marked_later,
               r.opened_at, r.offset, r.completed_before, w.has_text,
               (SELECT name FROM tags t WHERE t.work_id = w.work_id AND t.kind = 'fandom' LIMIT 1) AS fandom,
               (SELECT name FROM tags t WHERE t.work_id = w.work_id AND t.kind = 'relationship' LIMIT 1) AS relationship
        FROM works w LEFT JOIN reading r ON r.work_id = w.work_id
        WHERE ${shown(criteria[key])} ORDER BY ${order}
        LIMIT ${part === 'shelves' && key !== 'reading' ? 5 : 12}`),
      });
      const shelves = [
        shelf('reading', 'Continue reading', `${LOCAL_LAST_READ} DESC, w.work_id DESC`),
        shelf('added', 'Recently added', 'COALESCE(w.fetched_at, w.downloaded_at) DESC'),
        shelf('updated', 'Updated on the archive', 'w.updated DESC'),
        shelf('long', 'Settle in', 'w.words DESC'),
        shelf('short', 'One sitting', 'RANDOM()'),
      ].filter((sh) => sh.works.length);
      return part === 'shelves' ? { stats, shelves } : { stats, shelves, browse: LOCAL.browse() };
    },

    surprise: () => ({
      work_id: sql(`SELECT w.work_id FROM works w LEFT JOIN reading r ON r.work_id = w.work_id
                    WHERE ${shown(STATES.unread)} ORDER BY RANDOM() LIMIT 1`)[0]?.work_id ?? null,
    }),

    /**
     * One section's options, searched across the whole library.
     *
     * The panel shows the busiest handful of each kind, and typing used to sift
     * only that handful — so an author or a tag outside the top of the list
     * could not be found at all. A search asks the database instead.
     */
    facetSearch: ({ kind, q = '', ...filters }) => {
      if (kind === 'author') {
        try {
          const built = buildAuthorFacet(filters, 60, q);
          return { items: sql(built.sql, built.args) };
        } catch (e) { waiting(e); return { items: [] }; }
      }
      const built = buildFacetQuery(filters, kind, 60, q);
      return { items: sql(built.sql, built.args) };
    },

    facets: (filters = {}) => {
      // Each state replaces the state filter and keeps all other filters.
      const base = buildWorksQuery({ ...filters, state: 'all' });
      const states = Object.entries(STATES).map(([key, where]) =>
        `count(CASE WHEN ${where} THEN 1 END) AS "${key}"`);
      const counts = one(base.countSql.replace('count(*) AS n', states.join(', ')), base.args);
      const tags = {};
      for (const kind of TAG_KINDS) {
        const q = buildFacetQuery(filters, kind, 40);
        tags[kind] = sql(q.sql, q.args);
      }
      /* Rating and language are counted from the work itself rather than from
         its tags. The panel draws those sections only when it has counts for
         them, and nothing was working them out — so they never appeared, and
         the filters behind them could not be reached. */
      for (const column of ['rating', 'language']) {
        const q = buildColumnFacet(filters, column);
        tags[column] = sql(q.sql, q.args);
      }
      /* Authors need json_each, which the oldest SQLite this app supports does
         not have. Worth offering where it works, not worth an error where it
         does not. */
      let authorTotal = 0;
      try {
        const q = buildAuthorFacet(filters, 40);
        tags.author = sql(q.sql, q.args);
        const c = buildAuthorCount(filters);
        authorTotal = sql(c.sql, c.args)[0]?.n ?? 0;
      } catch (e) { waiting(e); tags.author = []; }
      return { counts, tags, fandoms: tags.fandom, languages: tags.language, authorTotal };
    },

    work: (workId, reader) => {
      const [[work], tagRows, chapters] = together([
        `SELECT w.*, ${FF_VISITS} AS ff_visits,
          r.chapter AS at_chapter, COALESCE(r.chapters_read, 0) AS chapters_read,
          COALESCE(r.offset, 0) AS offset, r.opened_at,
          COALESCE(strftime('%s', r.updated_at) * 1000, 0) AS position_at,
          COALESCE(r.completed_before, 0) AS completed_before,
          (SELECT count(*) FROM chapter_versions v WHERE v.work_id = w.work_id) AS versions
        FROM works w LEFT JOIN reading r ON r.work_id = w.work_id WHERE w.work_id = ?`,
        'SELECT kind, name FROM tags WHERE work_id = ? ORDER BY kind, name',
        'SELECT number, title, words FROM chapters WHERE work_id = ? ORDER BY number',
      ], [workId]);
      if (!work) throw new Error('no such work');
      let chapter = null;
      if (reader && !work.hidden && work.has_text && chapters.length) {
        // A tab can point to a chapter removed by an update. Only load a
        // chapter that exists in the current copy.
        const at = Number(reader) || readingStatus({ ...work, chapters }).at;
        const selected = chapters.find(c => c.number === at) ?? chapters[0];
        chapter = LOCAL.chapter(workId, selected.number);
      }
      // Transform the notes only after all asynchronous queries have settled.
      const tags = {};
      for (const t of tagRows) (tags[t.kind] ??= []).push(t.name);
      const details = {
        ...work, tags, chapters,
        end_notes_html: work.end_notes_html ? sanitiseHtml(work.end_notes_html) : null,
      };
      return reader ? { work: details, chapter } : details;
    },

    chapter: (workId, number) => {
      const row = one(`SELECT c.number, c.title, c.html, w.skin_css FROM chapters c
        LEFT JOIN works w ON c.work_id = w.work_id WHERE c.work_id = ? AND c.number = ?`, [workId, number]);
      if (!row) throw new Error('no such chapter');
      const images = !/<img\b/i.test(row.html) ? new Map() : new Map(
        sql("SELECT url, sha256, fetched_at FROM images WHERE work_id = ? AND status = 'stored' AND length(sha256) = 64 AND length(bytes) > 0", [workId])
          .map((i) => [i.url, `/img/${i.sha256}?saved=${encodeURIComponent(i.fetched_at || "")}`])
      );
      return { number: row.number, title: row.title,
        ...renderChapter(row, { skinCss: row.skin_css, images }) };
    },

    /**
     * Earlier copies of a work's chapters.
     *
     * The archive is a living thing: authors revise, rewrite and sometimes
     * delete. Every replaced chapter has been kept since versioning went in, and
     * until now there was no way to look at one — the whole point of keeping
     * them is being able to read what you read the first time.
     *
     * The text itself is left behind here; a list of what exists should not
     * carry a megabyte of prose.
     */
    versions: (workId) => sql(`
      SELECT id, number, title, words, reason, archived_at
        FROM chapter_versions WHERE work_id = ?
       ORDER BY archived_at DESC, number ASC`, [workId]),

    version: (workId, id) => {
      const row = one(`SELECT id, number, title, html, words, reason, archived_at
                         FROM chapter_versions WHERE work_id = ? AND id = ?`, [workId, id]);
      if (!row) throw new Error('no such version');
      const work = one('SELECT title, skin_css FROM works WHERE work_id = ?', [workId]);
      const images = new Map(
        sql("SELECT url, sha256, fetched_at FROM images WHERE work_id = ? AND status = 'stored' AND length(sha256) = 64 AND length(bytes) > 0", [workId])
          .map((i) => [i.url, `/img/${i.sha256}?saved=${encodeURIComponent(i.fetched_at || "")}`])
      );
      return {
        ...row,
        workTitle: work?.title ?? '',
        ...renderChapter(row, { skinCss: work?.skin_css ?? null, images }),
      };
    },

    search: (query, scope, options) => {
      const started = Date.now();
      try {
        return { ...search(sql, query, scope, options), ms: Date.now() - started };
      } catch (e) {
        waiting(e);
        // a half-typed query is the reader typing, not a fault
        return { error: e.message, hits: [], works: [], tags: [] };
      }
    },
  };

  /** The answer to a read, or undefined when the path is not one of these. */
  function read(path) {
    const url = new URL(path, 'https://local/');
    const p = url.pathname;
    const q = Object.fromEntries(url.searchParams);

    if (p === '/api/works') return LOCAL['/api/works'](q);
    if (p === '/api/facets') return LOCAL.facets(q);
    if (p === '/api/facet-search') return LOCAL.facetSearch(q);
    if (p === '/api/folio') {
      // Seek from the last key. Cover bytes are fetched only when a cover is
      // visible. Older previews wrote a separate custom flag which could be stale.
      const rows = sql(`SELECT f.key, CASE WHEN f.key LIKE 'cover:%' THEN NULL ELSE f.body END AS body
        FROM folio_records f LEFT JOIN works w ON w.work_id=f.work_id
        WHERE f.key > ? AND f.body IS NOT NULL AND (f.work_id IS NULL OR (w.work_id IS NOT NULL AND w.hidden=0))
        AND f.key NOT LIKE 'custom:%' ORDER BY f.key LIMIT 250`, [q.after || '']);
      return { rows };
    }
    if (p === '/api/cover') return one('SELECT body FROM folio_records WHERE key=?', ['cover:' + q.id]) ?? {};
    if (p === '/api/chapters') return { rows: sql(`SELECT c.number,c.title,c.work_id,w.title AS work
      FROM chapters c JOIN works w ON w.work_id=c.work_id WHERE ${shown('instr(lower(c.title),lower(?))>0')} LIMIT 20`, [q.q]) };
    if (p === '/api/home') return LOCAL.home(q.part);
    if (p === '/api/browse') return LOCAL.browse();
    if (p === '/api/surprise') return LOCAL.surprise();

    let m;
    if ((m = p.match(new RegExp(`^/api/works/${WORK}$`)))) {
      return LOCAL.work(m[1], q.reader);
    }
    if ((m = p.match(new RegExp(`^/api/works/${WORK}/chapters/(\\d+)$`)))) return LOCAL.chapter(m[1], Number(m[2]));
    if ((m = p.match(new RegExp(`^/api/works/${WORK}/versions$`)))) return { versions: LOCAL.versions(m[1]) };
    if ((m = p.match(new RegExp(`^/api/works/${WORK}/versions/(\\d+)$`)))) return LOCAL.version(m[1], Number(m[2]));
    if (p === '/api/search') {
      return LOCAL.search(q.q ?? '', q.scope || 'text',
        { limit: q.limit, workId: q.workId, filters: q });
    }
    return undefined;
  }

  return { ...LOCAL, read };
}
