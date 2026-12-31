import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { startApp, addWork } from './harness.mjs';

const app = await startApp({ port: 19266, seed(db) {
  addWork(db, { id: 1, title: 'Already reading' });
  addWork(db, { id: 2, title: 'Over the sea' });
  addWork(db, { id: 3, title: 'Newer link' });
} });
const { page, errors, base } = app;
page.setDefaultTimeout(6000);
const link = id => 'https://archiveofourown.org/works/' + id;
const saved = id => ({ workId: String(id), title: id === 2 ? 'Over the sea' : 'Newer link' });
const sheet = page.locator('#link-progress');
const title = page.locator('#preview-story .work-title');
const reader = page.locator('#workskin p').first();

// Delay each add independently. The Android test covers the real save and
// ACTION_VIEW. Here we control the order in which overlapping requests finish.
async function incoming(id) {
  await page.evaluate(({ url, id }) => {
    window.incoming[id] = window.__openLink(url);
  }, { url: link(id), id });
  await page.waitForFunction(url => !!window.reply[url], link(id));
  return (json = saved(id)) => page.evaluate(({ url, id, json }) => {
    window.reply[url](Response.json(json));
    delete window.reply[url];
    return window.incoming[id];
  }, { url: link(id), id, json });
}

try {
  await page.addInitScript(() => {
    localStorage.setItem('archive.prefs', JSON.stringify({ theme: 'Charcoal' }));
    window.reply = {};
    window.incoming = {};
    const fetch = window.fetch.bind(window);
    window.fetch = (url, options) => {
      const target = new URL(url, location.href);
      if (target.pathname !== '/api/add') return fetch(url, options);
      return new Promise(resolve => { window.reply[target.searchParams.get('url')] = resolve; });
    };
  });
  await page.goto(base);
  await page.click('#tabs [data-tab=library]');
  await page.click('#works .work-title-link:has-text("Already reading")');
  await reader.waitFor();
  const finish = await incoming(2);
  await sheet.waitFor();
  assert.match(await sheet.innerText(), /AO3 · Work 2/);
  assert.ok(await sheet.locator('progress:not([value])').isVisible());
  mkdirSync('ui-screenshots', { recursive: true });
  await page.waitForFunction(() => !document.querySelector('#link-progress').classList.contains('sheet-in'));
  await page.screenshot({ path: 'ui-screenshots/story-link.png' });
  await finish();
  await title.waitFor();
  assert.equal(await title.innerText(), 'Over the sea');
  await page.click('#back');
  await reader.waitFor();
  assert.equal(await page.innerText('#rh-title'), 'Already reading');

  const stay = await incoming(2);
  await sheet.locator('button').click();
  await stay();
  await sheet.waitFor({ state: 'hidden' });
  assert.ok(await reader.isVisible());
  assert.match(await page.innerText('#toast'), /Saved.*Over the sea/);

  const older = await incoming(2);
  // The second link arrives before the first sheet's exit animation ends.
  await page.evaluate(() => document.querySelector('#link-progress button').click());
  const newer = await incoming(3);
  await older();
  assert.ok(await sheet.isVisible());
  assert.ok(!await sheet.evaluate(el => el.classList.contains('sheet-out')));
  assert.match(await sheet.innerText(), /AO3 · Work 3/);
  assert.ok(await reader.isVisible());
  await newer();
  await title.waitFor();
  assert.equal(await title.innerText(), 'Newer link');
  await sheet.waitFor({ state: 'hidden' });
  const failed = await incoming(4);
  await failed({ error: 'Please sign in to read this work.' });
  await page.waitForSelector('#addwork-status.bad');
  assert.match(await page.innerText('#addwork-status'), /sign in/);
  assert.equal(await page.inputValue('#addwork-url'), link(4));
  assert.equal(await title.innerText(), 'Newer link');
  assert.deepEqual(errors, []);
  console.log('Reader link handoff, Back, staying put, overlapping links and retry passed');
} finally {
  await app.close();
}
