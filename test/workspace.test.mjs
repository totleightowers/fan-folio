import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Workspace, readingScale, occurrences } from '../app/core/workspace.js';
import { FOLIO_SCHEMA, MERGE_PERSONAL } from '../app/core/store/folio.js';

test('tabs reopen in order and retain one position history per work', () => {
  const w = new Workspace();
  const book = (id) => ({ work_id: String(id), title: 'Work ' + id });
  w.add(book(1), true).back.push({ chapter: 3, y: 943 });
  w.add(book(2)).pin = true;
  w.move('2', 0);
  w.add(book(3));
  w.add(book(4), false, 3);
  assert.deepEqual(
    w.tabs.map((t) => t.id),
    ['2', '1', '4'],
  );
  assert.equal(w.active, '1');
  const restored = new Workspace(JSON.parse(JSON.stringify(w)));
  assert.equal(restored.reading, true);
  assert.equal(restored.add(book(1), true).back[0].y, 943);
  assert.equal(restored.tabs.length, 3);
  restored.close('1');
  assert.equal(restored.active, '4');
  restored.reopen();
  assert.equal(restored.get('1').back[0].chapter, 3);
  restored.close('1', true);
  assert.ok(!restored.closed.some((t) => t.id === '1'));
});

test('progress uses actual published chapter lengths and matches are literal', () => {
  const work = {
    chapters: [
      { number: 1, words: 300 },
      { number: 2, words: 900 },
    ],
    chapter_count: 2,
  };
  assert.deepEqual(readingScale(work).measure(2, 1 / 3), {
    ratio: 0.5,
    pct: 50,
    chapterLeft: 600,
    left: 600,
  });
  assert.deepEqual(occurrences('One? two. ONE?', 'one?'), [0, 10]);
  assert.deepEqual(occurrences('one', ''), []);
});

test('the final chapter starts near 93% of this work, in both directions', () => {
  const lengths = [3421, 7367, 7112, 7179, 9859, 8868, 13729, 14016, 11718, 12520, 7448];
  const scale = readingScale({ chapters: lengths.map((words, i) => ({ number: i + 1, words })) });
  const p = scale.measure(11, 66 / 7448);
  assert.equal(p.pct, 93);
  assert.equal(p.left, 7382);
  assert.ok(Math.abs(p.ratio - 0.928495) < 0.000001);
  for (let chapter = 1; chapter <= 11; chapter++) {
    for (const fraction of [0, 0.05, 0.5, 0.99]) {
      const target = scale.locate(scale.measure(chapter, fraction).ratio);
      assert.equal(target.chapter, chapter);
      assert.ok(Math.abs(target.fraction - fraction) < 1e-10);
    }
  }
  assert.deepEqual(scale.locate(1), { chapter: 11, fraction: 1 });
});

test('incomplete lengths use published chapters, and archived copies stay in one chapter', () => {
  const work = { complete: false, words: 6000, chapter_count: 3, chapters: [{ number: 2, words: 1200 }] };
  const scale = readingScale(work);
  assert.deepEqual(scale.locate(0.5), { chapter: 2, fraction: 0.5 });
  assert.equal(scale.measure(2, 0.5).left, 3000);
  assert.deepEqual(scale.locate(2 / 3), { chapter: 3, fraction: 0 });
  const archived = readingScale(work, 2);
  assert.deepEqual(archived.locate(0.75), { chapter: 2, fraction: 0.75 });
  assert.equal(archived.measure(2, 0.75).pct, 75);
  assert.deepEqual(readingScale({}).locate(1), { chapter: 1, fraction: 1 });
});

test('a personal transfer is repeatable and preserves newer edits, deletions and local text', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE works(work_id TEXT PRIMARY KEY,title TEXT);INSERT INTO works VALUES ('1','Newer title');ATTACH ':memory:' AS incoming;",
  );
  db.exec(FOLIO_SCHEMA);
  db.exec(FOLIO_SCHEMA);
  db.exec(
    "CREATE TABLE incoming.folio_records AS SELECT * FROM main.folio_records; INSERT INTO main.folio_records VALUES ('note:x','1',NULL,9),('note:y','1','newer',8);",
  );
  db.exec(
    "INSERT INTO incoming.folio_records VALUES ('note:x','1','older',2),('note:y','1','older',3),('note:z','2','absent',7),('note:w','1','keep',2),('workspace',NULL,'tabs',1);",
  );
  db.exec(MERGE_PERSONAL);
  db.exec(MERGE_PERSONAL);
  assert.deepEqual(
    db
      .prepare('SELECT key,body FROM folio_records ORDER BY key')
      .all()
      .map((r) => [r.key, r.body]),
    [
      ['note:w', 'keep'],
      ['note:x', null],
      ['note:y', 'newer'],
      ['workspace', 'tabs'],
    ],
  );
  assert.equal(db.prepare('SELECT title FROM works').get().title, 'Newer title');
  db.close();
});
