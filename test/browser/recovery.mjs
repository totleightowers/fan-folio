import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { addWork, startApp } from './harness.mjs';

const app = await startApp({
  port: 19249,
  viewport: { width: 1040, height: 800 },
  seed(db) {
    addWork(db, { id: 1, title: 'A rainy day', chapters: 3 });
    addWork(db, { id: 2, title: 'Blue sky' });
    // Force multiple batches, with the saved workspace in the final batch.
    const stmt = db.prepare("INSERT INTO folio_records VALUES (?,NULL,'{}',1)");
    for (let i = 0; i < 520; i++) stmt.run('extra:' + i);
    stmt.run('custom:1'); // orphaned flag left by an interrupted older build
  },
});
const { page, base, errors } = app;
const db = new DatabaseSync(app.dbPath);
const read = (key) =>
  JSON.parse(db.prepare('SELECT body FROM folio_records WHERE key=?').get(key)?.body || 'null');
const action = (cmd) =>
  page
    .locator('[data-ff="' + cmd + '"]:visible')
    .first()
    .click();
const openLibrary = async () => {
  await page.click('#tabs [data-tab=library]');
  await page.waitForSelector('#works .ff-thumb');
};
async function choose(file) {
  const event = page.waitForEvent('filechooser');
  await action('cover:1');
  await (await event).setFiles(file);
}
page.setDefaultTimeout(6500);
const image = '#works .ff-thumb[aria-label="A rainy day"] img';
try {
  await page.goto(base);
  await page.waitForSelector('#ff-hero');
  await openLibrary();
  await action('actions:1');
  assert.equal(await page.locator('[data-ff="resetcover:1"]').count(), 0);
  await choose(fileURLToPath(new URL('../../android/res/mipmap-mdpi/ic_launcher.png', import.meta.url)));
  await page.waitForSelector(image);
  assert.deepEqual(
    await page.locator(image).evaluate(async (img) => {
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }),
    [360, 540],
  );
  const original = read('cover:1');
  assert.match(original, /^data:image\/jpeg;base64,/);
  await action('actions:1');
  await choose({ name: 'invalid.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('incomplete') });
  await page.getByText('Image could not be opened', { exact: true }).waitFor();
  assert.equal(read('cover:1'), original);

  await action('actions:2');
  await action('add:2');
  await page.click('#works .ff-thumb[aria-label="A rainy day"]');
  await page.waitForSelector('#workskin p');
  await page.click('#next');
  await page.waitForFunction(() => document.querySelector('#chappos').textContent.includes('2 / 3'));
  await page.click('.ff-counter:visible');
  await action('pin:2');
  await action('dismiss');
  const written = page.waitForResponse(
    async (res) =>
      res.url() === base + '/api/folio' &&
      res.request().method() === 'POST' &&
      JSON.parse(res.request().postData()).body.includes('"y":1350'),
  );
  await page.evaluate(() => {
    window.scrollTo(0, 1350);
    window.__saveReadingPlace();
  });
  await written;
  assert.equal(read('anchor:1').y, 1350);
  // Simulate losing the WebView and its local position cache.
  await page.evaluate(() => localStorage.clear());
  await page.goto(base);
  await page.waitForFunction(
    () =>
      Math.abs(window.scrollY - 1350) < 3 && document.querySelector('#chappos').textContent.includes('2 / 3'),
  );
  assert.deepEqual(
    await page.locator('#ff-strip [data-tab-id]').evaluateAll((t) => t.map((el) => el.dataset.tabId)),
    ['2', '1'],
  );
  await page.waitForSelector('#ff-strip .current[data-tab-id="1"]');
  await page.click('.ff-counter:visible');
  await page.waitForSelector('[aria-label=Unpin]');
  await action('dismiss');
  await page.goto(base + '/?recovery=home');
  await page.waitForSelector('#ff-hero');
  await page.waitForSelector('#ff-strip [data-tab-id="2"]');
  await page.waitForFunction(() => !location.search);
  assert.equal(await page.isVisible('#reader'), false);
  await openLibrary();
  await page.waitForSelector(image);
  await action('actions:1');
  await action('resetcover:1');
  await page.waitForSelector('#works .ff-thumb[aria-label="A rainy day"] svg');
  assert.equal(read('cover:1'), null);
  assert.deepEqual(errors, []);
  console.log('Cover changes, failed image, cold tab restore, saved paragraph and crash recovery passed');
} catch (e) {
  console.error(
    errors,
    await page.innerText('#toast'),
    read('anchor:1'),
    read('workspace')?.active,
    await page.evaluate(() => window.scrollY),
  );
  throw e;
} finally {
  db.close();
  await app.close();
}
