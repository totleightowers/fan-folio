import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { startApp, addWork } from './harness.mjs';

const app = await startApp({
  port: 19265,
  viewport: { width: 1225, height: 1100 },
  seed(db) {
    addWork(db, { id: 1, title: 'The Lighthouse', chapters: 3, words: 1123456 });
    addWork(db, { id: 2, title: 'On the water' });
    db.exec("UPDATE works SET complete=0 WHERE work_id='1'");
    const prose = Array.from({ length: 100 }, (_, i) => '<p>' +
      (i % 3 === 0 ? 'The boat leaned into the wind.' :
        'The afternoon light stretched along the horizon, over the water and across the sand. '.repeat(2 + i % 4))
      + '</p>').join('');
    db.prepare("UPDATE chapters SET html=? WHERE work_id='1' AND number=1")
      .run('<div class="chapter"><div class="userstuff module">' + prose + '</div></div>');
  },
});
const { page, base, errors } = app;
page.setDefaultTimeout(6000);
const click = s => page.locator(s).first().click();
const action = name => click('[data-ff="' + name + '"]:visible');
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
const size = async (width, height) => {
  await page.setViewportSize({ width, height });
  await settle();
};
const passage = () => page.evaluate(() => {
  const bottom = id => document.querySelector(id).getBoundingClientRect().bottom;
  const edge = Math.max(bottom('#bar'), bottom('#chapnav'));
  return [...document.querySelectorAll('#workskin p')].findIndex(p => p.getBoundingClientRect().bottom > edge);
});
async function checkLayout(name) {
  const layout = await page.evaluate(() => {
    const rect = id => document.querySelector(id).getBoundingClientRect();
    const dock = rect('#chapnav');
    return {
      scrollWidth: document.documentElement.scrollWidth,
      width: innerWidth,
      sideOverlaps: rect('#ff-sidebar').right > rect('#workskin').left + 1,
      track: rect('#ff-position').width,
      dockOverflows: [...document.querySelectorAll('#chapnav button')].some(el => {
        const r = el.getBoundingClientRect();
        return r.width && (r.right > dock.right + 1 || r.left < dock.left - 1);
      }),
      text: getComputedStyle(document.querySelector('#workskin')).fontSize,
      background: getComputedStyle(document.querySelector('#reader')).backgroundColor,
    };
  });
  assert.ok(layout.scrollWidth <= layout.width + 1, name);
  assert.ok(!layout.sideOverlaps, name + ' sidebar overlaps text');
  assert.ok(layout.track >= 115, name + ' slider ' + layout.track);
  assert.ok(!layout.dockOverflows, name);
  await page.screenshot({ path: 'ui-screenshots/reader-' + name + '.png' });
  return layout;
}

try {
  mkdirSync('ui-screenshots', { recursive: true });
  await page.addInitScript(() => {
    if (!localStorage.getItem('archive.prefs')) localStorage.setItem('archive.prefs',
      JSON.stringify({ theme: 'Charcoal', pageTheme: 'Linen', size: 34, dock: 'top', visibility: 'stay' }));
  });
  await page.goto(base);
  await click('#tabs [data-tab=library]');
  await action('actions:2');
  await action('add:2');
  await click('#works .work-title-link:has-text("Lighthouse")');
  await page.waitForSelector('#workskin p');
  await settle();
  const tablet = await checkLayout('tablet-linen-large');
  assert.equal(tablet.text, '34px');
  await page.evaluate(() => {
    const p = document.querySelectorAll('#workskin p')[55].getBoundingClientRect();
    window.scrollBy(0, p.top + 10);
  });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('archive.positions'))?.['1']?.block?.path?.at(-1) === 55);
  assert.equal(await passage(), 55);
  await click('#ff-focus');
  assert.equal(await passage(), 55);
  await click('#ff-exit');
  assert.equal(await passage(), 55);
  await click('#ff-find');
  await page.fill('#ff-query', 'chapter 2');
  await page.waitForFunction(() => document.querySelector('#workskin').textContent.includes('chapter 2'));
  await click('#ff-finder [data-ff=find]');
  await page.waitForSelector('#workskin .chapter p');
  await settle();
  assert.equal(await passage(), 55);
  await click('#reader-more');
  await action('split');
  await action('pair:2');
  await page.waitForSelector('#ff-comparison');
  assert.equal(await passage(), 55);
  await checkLayout('comparison-large');
  await action('unsplit');
  assert.equal(await passage(), 55);
  await click('#reader-more');
  await action('split');
  await action('pair:2');
  await page.waitForSelector('#ff-comparison');
  await size(832, 1050);
  await checkLayout('comparison-narrow');
  await size(390, 844);
  assert.ok(await page.isHidden('#ff-second'));
  assert.equal((await page.locator('#workskin').boundingBox()).width, 390);
  await size(320, 700);
  const phone = await checkLayout('phone-linen-large');
  assert.equal(phone.background, tablet.background);
  assert.match(await page.getAttribute('#ff-position', 'aria-valuetext'), /published/);
  await click('#ff-find');
  await click('#ff-finder [data-ff=find]');
  await settle();
  await page.evaluate(() => {
    const p = document.querySelectorAll('#workskin p')[55].getBoundingClientRect();
    window.scrollBy(0, p.top + 10);
  });
  await page.evaluate(() => window.__saveReadingPlace());
  await page.waitForFunction(() => {
    const saved = JSON.parse(localStorage.getItem('archive.positions'))?.['1'];
    return saved?.block?.path?.at(-1) === 55 && Math.abs(saved.y - scrollY) < 2;
  });
  await page.evaluate(() => localStorage.setItem('archive.prefs',
    JSON.stringify({ theme: 'Charcoal', size: 19, dock: 'floating', visibility: 'stay' })));
  await page.reload();
  await page.waitForSelector('#workskin .chapter p');
  await settle();
  await size(390, 844);
  const topParagraph = () => page.evaluate(() => [...document.querySelectorAll('#workskin p')]
    .findIndex(p => p.getBoundingClientRect().bottom > 0));
  assert.equal(await topParagraph(), 55);
  const dark = await checkLayout('phone-charcoal');
  assert.notEqual(dark.background, phone.background);
  assert.equal(dark.text, '19px');
  await size(1225, 1100);
  assert.equal(await topParagraph(), 55);
  assert.equal((await checkLayout('tablet-charcoal')).background, dark.background);
  assert.deepEqual(errors, []);
  console.log('Reader layouts, passage restoration, comparison, Find and rotation passed');
} finally {
  await app.close();
}
