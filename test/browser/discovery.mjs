import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { addWork, startApp } from './harness.mjs';
import { WRITE_PERSONAL } from '../../app/core/store/folio.js';

const app = await startApp({
  port: 19248,
  seed(db) {
    addWork(db, { id: 1, title: 'Local favourite' });
    db.exec("INSERT INTO blocked(name) VALUES ('Muted'); INSERT INTO deleted(work_id) VALUES ('3')");
  },
});
const { page, errors, base } = app;
const db = new DatabaseSync(app.dbPath);
const work = `<html><li class="share"><a href="/works/60710533">Share</a></li>
<dl class="work meta group"><dd class="stats"><dl><dd class="chapters">1/1</dd></dl></dd></dl>
<div id="workskin"><h2 class="title heading">Co-written work</h2><div id="chapters"><div class="userstuff"><p>Chapter one.</p></div></div></div></html>`;
const blurb = (id, title, authors) => `<li id="work_${id}">
  <h4 class="heading"><a href="/works/${id}">${title}</a>
  ${authors.map((name) => '<a rel="author">' + name + '</a>').join('')}</h4>
  <h5 class="fandoms heading"><a class="tag">Moonlight</a></h5>
  <dl><dd class="words">10,234</dd><dd class="chapters">2/2</dd></dl></li>`;
const first =
  '<ol class="work index group">' +
  blurb(1, 'Local favourite', ['Rowan']) +
  blurb(2, 'Blocked work', ['Muted']) +
  blurb(3, 'Removed work', ['Rowan']) +
  blurb(60710533, 'Co-written work', ['Muted', 'Rowan']) +
  '</ol><ol class="pagination"><li><a href="?page=2">Next</a></li></ol>';
const second =
  '<ol class="work index group">' +
  blurb(5, 'Second page', ['Rowan']) +
  '</ol><ol class="pagination"><li class="current">2</li><li><a href="?page=1">Previous</a></li></ol>';
const requests = [];
const bridge = async (route) => {
  const { method, args } = route.request().postDataJSON();
  let result = {};
  if (method === 'query') result.rows = db.prepare(args[0]).all(...JSON.parse(args[1]));
  if (method === 'savePersonal')
    db.prepare(WRITE_PERSONAL).run(args[0], args[1] || null, args[2] || null, args[3]);
  if (method === 'saveWork') {
    const w = JSON.parse(args[0]);
    addWork(db, { id: w.workId, title: w.title, chapters: w.chapters.length });
  }
  if (method === 'archive') {
    const url = new URL(args[0]);
    requests.push(url);
    assert.equal(url.hostname, 'archiveofourown.org');
    const q = url.searchParams.get('work_search[query]');
    const body =
      url.pathname === '/works/60710533'
        ? work
        : q === 'missing'
          ? '<p>No results found</p>'
          : q === 'offline'
            ? '<html>Maintenance</html>'
            : url.searchParams.get('page') === '2'
              ? second
              : first;
    result = { status: 200, body };
    if (q === 'late') result.body = second;
    if (url.pathname === '/works/5') result.body = work.replaceAll('60710533', '5');
  }
  return route.fulfill({ json: result });
};
page.setDefaultTimeout(14000);
try {
  await page.route(base + '/bridge', bridge);
  await page.addInitScript(() => {
    const call = (method, ...args) => {
      const req = new XMLHttpRequest();
      req.open('POST', '/bridge', false);
      req.setRequestHeader('Content-Type', 'application/json');
      req.send(JSON.stringify({ method, args }));
      return req.responseText;
    };
    // Advance only the fixture clock so the real pacing queue can release
    // each request via its normal Android tick without waiting minutes.
    const clock = Date.now;
    let elapsed = 0;
    Date.now = () => clock() + elapsed;
    window.advanceArchive = () => {
      elapsed += 75000;
      window.__tick();
    };
    let id = 0;
    const pages = new Map();
    window.ArchiveNative = new Proxy(
      {
        status: () => JSON.stringify({ hasDatabase: true, search: true, nativeArchiveRequests: true }),
        signedIn: () => true,
        queryAsync: null,
        takeQuery: null,
        takePendingOpen: () => '',
        takePendingLink: () => '',
        takeDownloadCommand: () => '',
        databaseSize: () => 1,
        startArchiveRequest(url) {
          pages.set(++id, call('archive', url));
          return id;
        },
        takeArchiveResponse(n) {
          if (window.holdResponse) {
            window.waitingForResponse = true;
            return '';
          }
          window.waitingForResponse = false;
          return pages.get(n);
        },
        query: (...args) => call('query', ...args),
        saveWork: (...args) => call('saveWork', ...args),
        savePersonal: (...args) => call('savePersonal', ...args),
      },
      { get: (target, key) => (key in target ? target[key] : () => '{}') },
    );
  });
  await page.goto(base);

  await page.click('#ff-explore');
  await page.click('#ff-online-tab');
  assert.match(await page.innerText('#ff-archive-account'), /Signed in/);
  const submit = async (q) => {
    await page.fill('#ff-archive [name=query]', q);
    await page.click('#ff-submit');
  };
  assert.ok(await page.isHidden('#ff-order'));
  const field = (name) => page.locator('#ff-archive [name="' + name + '"]');
  await field('complete').selectOption('T');
  await field('sort_column').selectOption('kudos_count');
  await field('sort_direction').selectOption('asc');
  await page.click('#ff-advanced summary');
  await field('crossover').selectOption('F');
  await field('single_chapter').selectOption('1');
  await field('character_names').fill('River, Winter');
  await field('freeform_names').fill('Hurt/Comfort');
  await field('kudos_count').fill('>100');
  await field('revised_at').fill('<30 days');
  await submit('light & dark');
  await page.waitForSelector('[data-result="60710533"]');
  assert.equal(await page.locator('#ff-online article').count(), 2);
  assert.match(await page.innerText('[data-result="1"]'), /Saved/);
  assert.match(await page.innerText('[data-result="1"]'), /10,234 words/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.fill('#ff-archive [name=query]', 'new terms');
  await field('complete').selectOption('F');
  await field('sort_column').selectOption('');
  assert.ok(await page.isHidden('#ff-order'));
  await page.click('[data-ff="live:1"]');
  await page.waitForFunction(() =>
    document.querySelector('#ff-search-status').textContent.includes('Waiting for AO3'),
  );
  const advance = () => page.evaluate(() => window.advanceArchive());
  await advance();
  await page.waitForSelector('[data-result="5"]');
  for (const width of [320, 1040]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.locator('#ff-archive select:visible').evaluateAll(
      (fields) => fields.length >= 4 && fields.every((el) => el.offsetWidth >= el.parentElement.clientWidth - 2)),
    'stacked controls use the label width so selected options stay readable');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  await advance();
  await page.click('[data-ff="live:-1"]');
  await page.waitForSelector('[data-result="60710533"]');
  assert.deepEqual(
    requests.map((url) => url.searchParams.get('page')),
    ['1', '2', '1'],
  );
  assert.ok(requests.every((url) => url.searchParams.get('work_search[query]') === 'light & dark'));
  for (const url of requests) {
    for (const [name, expected] of Object.entries({
      complete: 'T', crossover: 'F', single_chapter: '1', sort_column: 'kudos_count', sort_direction: 'asc',
      character_names: 'River, Winter', freeform_names: 'Hurt/Comfort', kudos_count: '>100', revised_at: '<30 days',
    })) assert.equal(url.searchParams.get('work_search[' + name + ']'), expected);
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await advance();
  await page.click('[data-ff="background:60710533"]');
  await page.waitForSelector('#ff-strip [data-tab-id="60710533"]');
  assert.ok(await page.isVisible('#explore'));
  assert.equal(db.prepare('SELECT count(*) n FROM reading').get().n, 0);
  assert.equal(requests.filter((url) => url.pathname === '/works/60710533').length, 1);
  await page.click('[data-ff="background:1"]');
  await page.waitForSelector('#ff-strip [data-tab-id="1"]');
  assert.equal(requests.length, 4);
  await submit('cancel');
  await page.waitForFunction(() => document.querySelector('#ff-search-status').textContent.includes('Waiting'));
  await page.click('#ff-clear-search');
  await advance();
  assert.equal(await field('character_names').inputValue(), '');
  assert.equal(await field('complete').inputValue(), '');
  assert.ok(await page.isHidden('#ff-order'));
  assert.equal(await page.locator('[data-result]').count(), 0);
  await submit('offline');
  await page.waitForSelector('[data-ff="retry-search:0"]');
  assert.equal(requests.length, 5);
  assert.deepEqual([...requests.at(-1).searchParams.keys()], ['page', 'work_search[query]']);
  await advance();
  await submit('missing');
  await page.waitForFunction(() =>
    document.querySelector('#ff-search-status').textContent.includes('No matching'),
  );
  await advance();
  await submit('light & dark');
  await page.waitForSelector('[data-result="1"]');
  const before = requests.length;
  await submit('discard this query');
  await page.waitForFunction(() =>
    document.querySelector('#ff-search-status').textContent.includes('Waiting for AO3'),
  );
  await page.evaluate(() => {
    window.ArchiveNative.signedIn = () => false;
    window.__signedIn(false);
    window.advanceArchive();
  });
  await page.waitForTimeout(150);
  assert.equal(requests.length, before);
  assert.equal(await page.innerText('#ff-search-status'), '');
  assert.match(await page.innerText('#ff-archive-account'), /Public works/);
  assert.equal(await page.innerText('#ff-online'), '');
  assert.equal(await page.inputValue('#ff-archive [name=query]'), '');
  // The work response may already be on its way when the user signs out.
  await page.evaluate(() => {
    window.ArchiveNative.signedIn = () => true;
    window.__signedIn(true);
    window.advanceArchive();
  });
  await submit('late');
  await page.waitForSelector('[data-result="5"]');
  await advance();
  await page.evaluate(() => { window.holdResponse = true; });
  await page.click('[data-ff="background:5"]');
  await page.waitForFunction(() => window.waitingForResponse);
  assert.equal(requests.at(-1).pathname, '/works/5');
  await page.evaluate(() => {
    window.ArchiveNative.signedIn = () => false;
    window.__signedIn(false);
    window.holdResponse = false;
    window.advanceArchive();
  });
  await page.waitForFunction(() => !window.waitingForResponse);
  assert.equal(db.prepare("SELECT count(*) n FROM works WHERE work_id='5'").get().n, 0);
  assert.equal(await page.locator('#ff-strip [data-tab-id="5"]').count(), 0);
  // The native fixture leaves the system picker pending until we deliver its result.
  await page.evaluate(() => {
    localStorage.setItem('archive.backup', JSON.stringify({ at: 1770000000000 }));
    document.querySelector('#backup').click();
  });
  assert.equal(await page.locator('#backup.is-busy').count(), 1);
  await page.evaluate(() => window.__backupCancelled());
  assert.equal(await page.locator('#backup.is-busy').count(), 0);
  assert.match(await page.textContent('#backup-state'), /Backup cancelled.*Last backed up/);
  await page.evaluate(() => {
    document.querySelector('#backup').click();
    window.__pickerUnavailable(true);
  });
  assert.equal(await page.locator('#backup.is-busy').count(), 0);
  assert.match(await page.textContent('#backup-state'), /file picker/);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('archive.backup')).at), 1770000000000);
  await page.evaluate(() => {
    document.querySelector('#backup').click();
    window.__backupDone();
  });
  assert.match(await page.textContent('#backup-state'), /Backed up/);
  assert.deepEqual(errors, []);
  console.log('Signed-in AO3 fixture, filtering, paging, background tabs and account reset passed');
} catch (e) {
  console.error(
    errors,
    requests.map((r) => r.pathname),
    await page.textContent('#ff-search-status'),
    await page.textContent('#toast'),
  );
  throw e;
} finally {
  db.close();
  await app.close();
}
