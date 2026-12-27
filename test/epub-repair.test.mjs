import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA } from '../app/core/store/schema.js';
import { splitEdition } from '../app/core/epub.js';
import { remapEpubRecords, storedEdition } from '../app/core/epub-repair.js';

const title = 'The Bay';
const page = { href: 'book/titlepage.html', body: `<h3><a href="https://archiveofourown.org/works/345">The Bay</a> by Rowan</h3>
  <p>Published: 2026-01-01</p><p>Updated: 2026-02-02</p><p>Chapters: 2/2</p>
  <p>Fandoms: Coast</p><p>Additional tags: <a>Rain, then sun</a>, <a>Boats</a></p>
  <p>Rating: General Audiences</p><p>Series: <a href="/series/2">Harbour</a> 1</p>` };
const notes = { href: 'notes.html', body: `<div class="notes module"><h3>Notes:</h3>
  <p class="jump">(See the end of the work for <a href="#work_endnotes">notes</a>.)</p></div>` };
const chapter = n => ({ href: 'chapter' + n + '.html', body: `<div class="chapter" id="chapter-${n}">
  <div class="chapter preface group"><h3 class="title">Chapter ${n}</h3></div>
  <!--main content--><div class="userstuff module"><h3 class="landmark heading">Chapter Text</h3>
  <div><p>Light ${n}</p></div></div><div id="chapter_${n}_endnotes"><p>Author note ${n}</p></div></div>` });
const last = { href: 'endnotes.html', body: '<div id="work_endnotes"><p>Closing words</p></div>' };
const docs = [page, notes, chapter(1), chapter(2), last];

test('linked title, opening reference and closing notes do not count as chapters', () => {
  const b = splitEdition(docs, title);
  assert.equal(b.workId, '345');
  assert.deepEqual(b.chapters.map(c => c.title), ['Chapter 1', 'Chapter 2']);
  assert.equal(b.complete, true);
  assert.equal(b.updated, '2026-02-02');
  assert.deepEqual(b.freeform, ['Rain, then sun', 'Boats']);
  assert.deepEqual(b.series, ['Harbour 1']);
  assert.deepEqual(b.fandoms, ['Coast']);
  assert.equal(b.rating, 'General Audiences');
  assert.match(b.chapters[0].text, /^Light 1\s+Author note 1$/);
  assert.match(b.chapters[1].text, /^Light 2\s+Author note 2\s+Closing words$/);
  assert.equal(b.words, 12);
});

test('a single published chapter keeps the planned count and genuine opening notes', () => {
  const start = { ...page, body: page.body.replace('2/2', '1/15') };
  const note = { ...notes, body: notes.body.replace('<p class=', '<p>For you</p><p class=') };
  for (const front of [[start], [start, note]]) {
    const b = splitEdition([...front, chapter(1)], title);
    assert.equal(b.complete, false);
    assert.equal(b.chaptersPlanned, 15);
    assert.equal(b.chapters.length, 1);
    assert.equal(b.chapters[0].text.includes('For you'), front.length === 2);
  }
});

test('do not infer identity from an unrelated link, mismatched title or incomplete spine', () => {
  assert.equal(splitEdition(docs, 'Other'), null);
  assert.equal(splitEdition([page, chapter(2), chapter(1)], title), null);
  assert.equal(splitEdition([page, chapter(1)], title), null);
  assert.equal(splitEdition([...docs, { href: 'extra.html', body: 'Afterword' }], title), null);
  for (const body of [page.body.replace(' href=', ' data-href='), page.body.replace('.org/', '.org.example/'),
    '<p>Introduction</p>' + page.body]) {
    assert.equal(splitEdition([{ ...page, body }, chapter(1), chapter(2)], title), null);
  }
});

test('saved spine repair produces the same chapter bodies and identity as a fresh import', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(SCHEMA);
    db.prepare("INSERT INTO works(work_id,title,authors,chapter_count,source) VALUES (?,?,?,?,'epub')")
      .run('epub-local', title, '["Rowan"]', docs.length);
    docs.forEach(({ body }, i) => db.prepare("INSERT INTO chapters(work_id,number,html) VALUES ('epub-local',?,?)")
      .run(i + 1, body));
    const query = (sql, args) => db.prepare(sql).all(...args.map(String));
    const b = await storedEdition(query, 'epub-local');
    assert.equal(b.workId, '345');
    assert.deepEqual(b.chapters.map(c => c.html), splitEdition(docs, title).chapters.map(c => c.html));
    db.exec("UPDATE works SET source='ao3'");
    assert.equal(await storedEdition(query, 'epub-local'), null);
  } finally { db.close(); }
});

test('merge deduplicates tabs and collections, moves notes, and preserves the archive position', () => {
  const old = 'epub-local', id = '345';
  const ws = { active: old, tabs: [{ id: old, pin: true, chapter: 1 }, { id, chapter: 2 }], closed: [] };
  const positions = { [old]: { chapter: 1, y: 50 }, [id]: { chapter: 2, y: 80 } };
  const records = new Map([
    ['collection:a', { ids: [old, '123', id] }], ['note:a', { workId: old, ch: 4, text: 'Near the end' }],
    ['note:b', { workId: '123', ch: 4 }], ['activity:a', { workId: old, seen: { 2: [0], 3: [1] } }],
  ]);
  const changed = remapEpubRecords(old, id, 2, 2, ws, positions, records, false);
  assert.equal(changed.workspace.active, id);
  assert.deepEqual(changed.workspace.tabs, [{ id, chapter: 2, pin: true }]);
  assert.deepEqual(changed['collection:a'].ids, [id, '123']);
  assert.deepEqual(changed['note:a'], { workId: id, ch: 2, text: 'Near the end' });
  assert.equal(changed['note:b'], undefined);
  assert.deepEqual(changed['activity:a'].seen, { 1: [1] });
  assert.equal(changed['anchor:345'], undefined);
  assert.equal(ws.tabs.length, 2);
  const front = { ...ws, tabs: [ws.tabs[0]] };
  const restored = remapEpubRecords(old, id, 2, 2, front, positions, records, false, 2);
  assert.equal(restored.workspace.tabs[0].chapter, 2);
  const closed = [{ id: old, chapter: 4, back: [positions[old]], forward: [{ chapter: 3, y: 42 }] }];
  const moved = remapEpubRecords(old, id, 2, 2, { tabs: [], closed }, positions, records, true);
  assert.equal(moved['anchor:345'].y, 0);
  assert.equal(moved.workspace.closed[0].chapter, 2);
  assert.deepEqual(moved.workspace.closed[0].back[0], { chapter: 1, y: 0, block: null });
  assert.deepEqual(moved.workspace.closed[0].forward[0], { chapter: 1, y: 42 });
});
