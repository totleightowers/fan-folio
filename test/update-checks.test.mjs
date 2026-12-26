import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA } from '../app/core/store/schema.js';
import { knownWips, needsUpdate, parseSubscriptions, walkSubscriptions } from '../app/core/sync/updates.js';
import { createQueue } from '../app/core/sync/queue.js';

const dashboard = '<a href="/users/me">My Dashboard</a>';
const subscriptions = (...users) => dashboard + '<dl class="subscription index group">'
  + users.map(user => '<dt><a href="/users/' + user + '">alias</a></dt><dd>Remove</dd>').join('') + '</dl>';
const page2 = '<ol class="pagination"><li><a href="?page=2">2</a></li></ol>';
const works = id => dashboard + '<ol class="work index group"><li id="work_' + id + '"></li></ol>';

test('subscriptions use account paths, excluding bylines, dashboard links and deleted accounts', () => {
  const html = subscriptions('writer_2').replace('</dl>', [
    '<dt><a href="/works/1">Title</a> by <a href="/users/other">other</a></dt>',
    '<dt>Deleted</dt><dt><a href="/series/1">Series</a></dt></dl>',
  ].join(''));
  assert.deepEqual(parseSubscriptions(html, 'me').authors, ['writer_2']);
  assert.deepEqual(parseSubscriptions(subscriptions(), 'me').authors, []);
  assert.throws(() => parseSubscriptions(dashboard, 'me'), /subscriptions list/);
  assert.throws(() => parseSubscriptions(html, 'other'), /Sign back in/);
  assert.throws(() => parseSubscriptions('<form>Log in</form>', 'me'), /Sign back in/);
});

test('author checks page through both lists, skip blocked and duplicate accounts and continue after a removed author', async () => {
  const pages = [
    subscriptions('a', 'blocked', 'gone') + page2, subscriptions('a', 'b', 'orphan_account'),
    works(1) + page2, works(2), new Error('the archive answered 404'), works(3),
  ];
  const calls = [], ids = [], notes = [];
  const count = await walkSubscriptions({
    user: 'me', blocked: user => user === 'blocked', runnable: () => true,
    read: url => {
      calls.push(url.replace('https://archiveofourown.org', ''));
      const page = pages.shift();
      if (page instanceof Error) throw page;
      return page;
    },
    keep: rows => ids.push(...rows.map(w => w.workId)), note: info => notes.push(info),
  });
  assert.equal(count, 3);
  assert.deepEqual(ids, ['1', '2', '3']);
  assert.deepEqual(calls, ['/users/me/subscriptions?type=users&page=1', '/users/me/subscriptions?type=users&page=2',
    '/users/a/works?page=1', '/users/a/works?page=2', '/users/gone/works?page=1', '/users/b/works?page=1']);
  assert.match(notes.find(n => n.issue).issue, /gone/);
});

test('an interrupted subscription check resumes at its last page and stops before accepting results', async () => {
  const queue = createQueue();
  const id = queue.add({ author: 'Subscribed authors', part: 'works', open: true, source: { kind: 'subscriptions', user: 'me' } });
  queue.note(id, { cursor: { author: 'b', page: 3, index: 1 } });
  const restored = createQueue();
  const job = restored.details(restored.restore(queue.save()[0]));
  let stopped = false;
  const calls = [];
  await walkSubscriptions({
    user: job.source.user, cursor: job.cursor, blocked: () => false, runnable: () => !stopped,
    read: url => {
      calls.push(url);
      if (calls.length === 1) return subscriptions('a', 'b', 'c');
      stopped = true;
      return works(1);
    },
    note: () => {}, keep: () => assert.fail('stopped during a request'),
  });
  assert.equal(calls.length, 2);
  assert.match(calls[1], /\/users\/b\/works\?page=3$/);
});

test('check chapter rows, completion, word count, plans and dates independently', () => {
  const saved = { saved_chapters: 2, chapters_planned: 4, complete: 0, words: 300, updated: '2026-10-05', has_text: 0 };
  const work = { chapters: 2, chaptersPlanned: 4, complete: false, words: 300, updated: '2026-10-05' };
  assert.equal(needsUpdate(saved, work), false);
  assert.equal(needsUpdate({ ...saved, has_text: 1, saved_chapters: 0 }, work), true);
  assert.equal(needsUpdate(null, work), true);
  for (const change of [{ chapters: 3 }, { complete: true }, { words: 301 }, { updated: '2026-10-06' }, { chaptersPlanned: 5 }]) {
    assert.equal(needsUpdate(saved, { ...work, ...change }), true);
  }
});

test('unchanged WIPs count as checked, stay out of saved results and survive restarts', async () => {
  const queue = createQueue({ runTask: async id => ({ unchanged: id === '1' }), gap: () => 0, wait: async () => {},
    verify: async ids => { assert.deepEqual(ids, ['2']); return []; } });
  queue.add({ author: 'WIPs', part: 'updates', source: { kind: 'wips' }, workIds: ['1', '2'] });
  await new Promise(resolve => setImmediate(resolve));
  const restored = createQueue();
  const job = restored.details(restored.restore(queue.save()[0]));
  assert.equal(job.source.kind, 'wips');
  assert.deepEqual([job.done, job.unchanged, job.added, job.failed, job.waiting], [2, 1, 1, 0, 0]);
});

test('a WIP check includes the whole visible library beyond the bridge row limit', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  db.exec(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<2100)
    INSERT INTO works(work_id,title,complete) SELECT CAST(n AS TEXT),'Story',0 FROM ids;
    UPDATE works SET complete=1 WHERE work_id='1';
    UPDATE works SET hidden=1 WHERE work_id='2';
    UPDATE works SET title='(untitled)' WHERE work_id='3';
    INSERT INTO deleted(work_id) VALUES('4');
    INSERT INTO works(work_id,title,complete) VALUES('local:5','Local book',0);`);
  const ids = knownWips((sql, args) => db.prepare(sql).all(...args).slice(0, 2000));
  db.close();
  assert.equal(new Set(ids).size, 2096);
  assert.ok(ids.every(id => Number(id) > 4));
});

test('a queued subscription scan waits for the WIP job before reading pages, including after restart', async () => {
  for (const restart of [false, true]) {
    let finish;
    const queue = createQueue({runTask: () => new Promise(resolve => { finish = resolve; })});
    queue.add({ author: 'WIPs', part: 'updates', source: {kind: 'wips'}, workIds: ['1'] });
    const subscription = { author: 'Subscribed authors', part: 'works', open: true,
      source: {kind: 'subscriptions', user: 'me'} };
    const id = restart ? queue.restore({...subscription, state:'queued', workIds:['2']}) : queue.add(subscription);
    assert.equal(queue.state(id), 'queued');
    let allowed = false;
    const ready = queue.waitUntilRunnable(id).then(ok => { allowed = ok; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(allowed, false);
    finish({});
    await ready;
    assert.equal(allowed, true);
    if (restart) finish({});
    queue.seal(id);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(queue.state(id), 'done');
  }
});

test('prioritising, stopping and removing a queued subscription check wake the scan', async () => {
  for (const action of ['startNow', 'stop', 'remove']) {
    const queue = createQueue({ runTask: () => new Promise(() => {}) });
    queue.add({ author: 'WIPs', part: 'updates', source: {kind:'wips'}, workIds: ['1'] });
    const id = queue.add({ author: 'Subscribed authors', part: 'works', open: true,
      source: {kind:'subscriptions', user:'me'} });
    const ready = queue.waitUntilRunnable(id);
    queue[action](id);
    assert.equal(await ready, action === 'startNow');
  }
});
