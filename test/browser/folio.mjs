import assert from 'node:assert/strict';
import { startApp, addWork } from './harness.mjs';

const app = await startApp({
  port: 19240,
  seed(db) {
    for (const [id, title] of ['Harbour', 'Winter', 'Island'].entries()) {
      addWork(db, { id: id + 1, title, chapters: 3, text: 'On a winter morning.' });
    }
    db.exec("INSERT INTO reading(work_id, chapter, offset, chapters_read) VALUES ('1', 1, 1080, 0)");
  },
});
const { page, base, errors } = app;
const reads = [];
page.on('request', (req) => {
  if (req.method() === 'GET') reads.push(new URL(req.url()).pathname);
});
page.setDefaultTimeout(4200);
await page.addInitScript(() => {
  if (!localStorage.getItem('archive.prefs'))
    localStorage.setItem('archive.prefs', JSON.stringify({ theme: 'Charcoal' }));
});
const click = (s) => page.locator(s).first().click();
const action = (cmd) => click('[data-ff="' + cmd + '"]:visible');
const see = (s) => page.waitForSelector(s);
const read = async (name) => {
  await page.locator('#reader-context').filter({ hasText: name }).waitFor();
  await see('#workskin p');
};
const tabs = () => click('.ff-counter:visible');
const state = async (id) => await (await page.request.get(base + '/api/works/' + id)).json();
const noOverflow = async () =>
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
try {
  await page.goto(base);
  await see('#ff-hero');
  await noOverflow();
  await click('#tabs [data-tab=library]');
  await see('#works .ff-thumb');
  await action('actions:2');
  await action('add:2');
  assert.equal((await state(2)).opened_at, null);
  await click('#works .work-title-link:has-text("Harbour")');
  await read('Harbour');
  assert.equal(reads.filter((path) => path === '/api/home').length, 1);
  assert.equal(reads.filter((path) => path === '/api/works/1').length, 1);
  assert.equal(reads.filter((path) => path.startsWith('/api/works/1/chapters/')).length, 0,
    'the initial chapter travels with the work');
  await page.waitForSelector('#main[aria-busy]', { state: 'detached' });
  await page.waitForFunction(() => Math.abs(window.scrollY - 1080) < 2);
  await page.evaluate(() => window.scrollTo(0, 1600));
  await tabs();
  await action('pin:2');
  await action('read:2');
  await read('Winter');
  await tabs();
  await action('read:1');
  await read('Harbour');
  await page.waitForFunction(() => window.scrollY > 1450);
  await click('#ff-find');
  await page.fill('#ff-query', 'chapter 2');
  await page.waitForFunction(() => document.querySelector('#ff-match').textContent.includes('of'));
  await page.waitForFunction(() => document.querySelector('#workskin').textContent.includes('chapter 2'));
  await click('#ff-finder [data-ff=find]');
  await page.waitForFunction(
    () => window.scrollY > 1450 && document.querySelector('#workskin').textContent.includes('chapter 1'),
  );
  await page.evaluate(() => window.scrollBy(0, -40));
  await click('#reader-more');
  await action('place');
  await page.fill('#ff-comment', 'Favourite paragraph');
  await click('#ff-save-note');
  await page.waitForTimeout(600);
  await page.reload();
  await read('Harbour');
  await page.waitForFunction(() => window.scrollY > 1450);
  await tabs();
  await see('[aria-label=Unpin]');
  await action('close:2');
  await action('undo');
  await action('dismiss');
  await page.setViewportSize({ width: 1040, height: 800 });
  await see('#ff-sidebar');
  await action('pane:Bookmarks');
  await see('#ff-sidebar .ff-note');
  await page.evaluate(() => window.scrollBy(0, -40));
  await click('#reader-more');
  await action('split');
  await action('pair:2');
  await see('#ff-comparison p');
  await action('unsplit');
  await noOverflow();
  await click('#ff-brand');
  await click('#tabs [data-tab=library]');
  await action('actions:3');
  await action('private:3');
  await read('Island');
  await click('#next');
  await page.waitForFunction(() => document.querySelector('#workskin').textContent.includes('chapter 2'));
  await page.evaluate(() => window.scrollTo(0, 2400));
  await page.waitForTimeout(550);
  await click('#back');
  await see('#library');
  assert.equal((await state(3)).opened_at, null);
  assert.equal(await page.locator('#ff-strip .ff-tab').count(), 2);
  await action('nav:collections');
  await action('new');
  await page.fill('#ff-name', 'To revisit');
  await click('#ff-create');
  await click('#tabs [data-tab=library]');
  await action('actions:1');
  await action('collect:1');
  await click('[data-ff^="toggle:"]');
  await action('dismiss');
  await click('#ff-collections button');
  await page.waitForFunction(() => document.querySelectorAll('#works .work-card').length === 1);
  await noOverflow();
  await click('#ff-explore');
  await see('#ff-local .ff-chip');
  await action('nav:statistics');
  await see('#statistics .ff-graph');
  await action('period:year');
  await see('#statistics .ff-graph');
  await action('nav:highlights');
  await see('#highlights .ff-note');
  await click('#nav-settings');
  await action('appearance');
  await action('set:pageTheme:Linen');
  await action('dismiss');
  assert.deepEqual(errors, []);
  console.log('Fan Folio v6 phone and tablet journeys passed');
} catch (e) {
  console.error(
    errors,
    await page.locator('#toast').textContent(),
    await page.locator('[data-screen]').getAttribute('data-screen'),
  );
  await page.screenshot({ path: '/tmp/ff-kit-error.png' });
  throw e;
} finally {
  await app.close();
}
