import assert from 'node:assert/strict';
import { startApp, addWork } from './harness.mjs';

const lengths = [3421, 7367, 7112, 7179, 9859, 8868, 13729, 14016, 11718, 12520, 7448];
const app = await startApp({
  port: 19247,
  viewport: { width: 1225, height: 1280 },
  seed(db) {
    addWork(db, { id: 1, title: 'Eleven', chapters: 11, words: lengths.reduce((a, b) => a + b) });
    const setWords = db.prepare("UPDATE chapters SET words = ? WHERE work_id = '1' AND number = ?");
    lengths.forEach((n, i) => setWords.run(n, i + 1));
  },
});
const { page, base, errors } = app;
page.setDefaultTimeout(6000);
const slider = page.locator('#ff-position');
async function check(chapter, pct) {
  await page.waitForFunction(
    ([ch, p]) =>
      document.querySelector('#chappos').textContent.trim() === ch + ' / 11' &&
      parseInt(document.querySelector('#ff-place').textContent) === p &&
      Math.abs(document.querySelector('#ff-position').valueAsNumber - p) <= 0.51,
    [chapter, pct],
  );
}
try {
  await page.goto(base);
  await page.click('#tabs [data-tab=library]');
  await page.click('#works .work-title-link:has-text("Eleven")');
  await check(1, 0);
  const total = lengths.reduce((sum, n) => sum + n);
  const minutes = Math.ceil(total / 240);
  assert.equal(await page.locator('#ff-time').innerText(),
    Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm · ' + total.toLocaleString() + ' words left');
  await page.click('#ff-sidebar [data-ff="jumpchapter:11"]');
  await check(11, 93);
  await page.evaluate(() => window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * (66 / 7448)));
  await page.waitForFunction(
    () => Math.abs(document.querySelector('#ff-position').valueAsNumber - 92.85) < 0.02,
  );
  assert.match(await slider.getAttribute('aria-valuetext'), /93%.*chapter 11/);

  // A real touch drag across several chapters should cause one navigation on release.
  const dev = await page.context().newCDPSession(page);
  const { x, y, width, height } = await slider.boundingBox();
  const touch = (type, ratio) =>
    dev.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: ratio == null ? [] : [{ x: x + 8 + (width - 16) * ratio, y: y + height / 2 }],
    });
  const loads = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/works/1/chapters/')) loads.push(r.url());
  });
  await touch('touchStart', 0.9285);
  await touch('touchMove', 0.7);
  await touch('touchMove', 0.5);
  await page.waitForFunction(() => document.querySelector('#ff-place').textContent.startsWith('50%'));
  assert.equal(loads.length, 0);
  await touch('touchEnd');
  await check(7, 50);
  assert.equal(loads.length, 1);
  await page.waitForTimeout(500);
  await page.reload();
  await check(7, 50);

  await page.setViewportSize({ width: 390, height: 844 });
  await slider.press('End');
  await check(11, 100);
  await slider.press('Home');
  await check(1, 0);
  assert.doesNotMatch(await page.locator('#ff-time').innerText(), /words/);
  assert.ok((await slider.boundingBox()).width > 120);
  assert.deepEqual(errors, []);
  console.log('Phone and tablet whole-work slider passed');
} catch (e) {
  console.error(
    errors,
    await page.locator('#ff-place, #ff-time, #chappos').allTextContents(),
    await slider.inputValue(),
  );
  await page.screenshot({ path: '/tmp/ff-slider-error.png' });
  throw e;
} finally {
  await app.close();
}
