import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Workspace, measuredProgress, occurrences } from '../app/core/workspace.js';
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
  assert.deepEqual(measuredProgress(work, 2, 1 / 3), { pct: 50, chapterLeft: 600, left: 600 });
  assert.deepEqual(occurrences('One? two. ONE?', 'one?'), [0, 10]);
  assert.deepEqual(occurrences('one', ''), []);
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
