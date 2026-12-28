import { test } from 'node:test';
import assert from 'node:assert/strict';
import { History } from '../app/core/nav.js';

const at = (route, params = {}, scrollY = 0, query = '') => ({ route, params, scrollY, query });

test('back returns to the place departed from, at its own offset', () => {
  const h = new History();
  h.reset();                                  // as tapping the Library tab does
  h.go(at('library', {}, 1840), at('detail', { workId: '1' }));
  const back = h.back();
  assert.equal(back.route, 'library');
  assert.equal(back.scrollY, 1840);
});

test('a work opened from the library does not go back to home', () => {
  const h = new History();
  h.reset();
  h.go(at('library', {}, 1840), at('detail', { workId: '1' }));
  h.go(at('detail', { workId: '1' }), at('reader', { workId: '1', chapter: 1 }));
  assert.equal(h.back().route, 'detail');     // reader -> the work it belongs to
  assert.equal(h.back().route, 'library');    // work -> the shelf it came from
  assert.equal(h.back(), null);               // and then out of the app
});

test('a search keeps its query and position across a reading excursion', () => {
  const h = new History();
  h.go(at('library', {}, 900), at('results', { query: 'lighthouse' }));
  h.go(at('results', { query: 'lighthouse' }, 420, 'lighthouse'),
       at('reader', { workId: '9', chapter: 1 }));
  const back = h.back();
  assert.equal(back.route, 'results');
  assert.equal(back.query, 'lighthouse');
  assert.equal(back.scrollY, 420);
});

test('going where you already are is not a navigation', () => {
  const h = new History();
  h.go(at('detail', { workId: '1' }), at('reader', { workId: '1', chapter: 7 }));
  // the same chapter again is the same place, however it was asked for
  h.go(at('reader', { workId: '1', chapter: 7 }, 300),
       at('reader', { workId: '1', chapter: 7 }));
  assert.equal(h.depth, 1, 'and does not need a Back to undo');
  assert.equal(h.back().route, 'detail');
});

/*
 * There is one Detail element and one Results element in the page, so a route
 * name described whichever thing had most recently been painted into it. Go
 * Work A, its author, Work B, then back twice, and the second Back unhid a
 * Detail holding Work B.
 */
test('two works are two places, not one screen', () => {
  const h = new History();
  h.go(at('library', {}, 100), at('detail', { workId: 'A' }));
  h.go(at('detail', { workId: 'A' }, 200), at('library', { author: 'someone' }));
  h.go(at('library', { author: 'someone' }, 300), at('detail', { workId: 'B' }));

  assert.equal(h.back().params.author, 'someone', 'the author listing');
  const workA = h.back();
  assert.equal(workA.route, 'detail');
  assert.equal(workA.params.workId, 'A', 'and Work A, not whatever Detail holds now');
});

test('two searches are two places', () => {
  const h = new History();
  h.go(at('home', {}, 0), at('results', { query: 'dragon' }));
  h.go(at('results', { query: 'dragon' }, 250, 'dragon'), at('detail', { workId: '1' }));
  h.go(at('detail', { workId: '1' }), at('results', { query: 'sword', workId: '1' }));
  h.back();
  const older = h.back();
  assert.equal(older.params.query, 'dragon');
  assert.equal(older.query, 'dragon', 'the box and the results agree about which search');
});

test('two library filters are two places', () => {
  const h = new History();
  const first = { filters: { state: 'all', rating: ['Explicit'] } };
  const second = { filters: { state: 'later', rating: [] } };
  h.go(at('library', first, 920), at('detail', { workId: '1' }));
  h.go(at('detail', { workId: '1' }), at('library', second));
  h.back();
  const back = h.back();
  assert.deepEqual(back.params.filters, first.filters,
    'back to the library that was left, not the newest one');
});

/*
 * Back is where you came from; Up is where a thing belongs. A chapter belongs
 * to its work whether or not the work is what you came from — and treating the
 * two as one made Reader and Work a pair that each led to the other for ever.
 */
test('up to the work goes back when the work is behind you', () => {
  const h = new History();
  h.go(at('library', {}, 0), at('detail', { workId: '7' }));
  h.go(at('detail', { workId: '7' }, 40), at('reader', { workId: '7', chapter: 1 }));

  const { popped } = h.up(at('reader', { workId: '7', chapter: 1 }), { route: 'detail', params: { workId: '7' } });
  assert.ok(popped, 'the work was right there, so going up is going back');
  assert.equal(popped.params.workId, '7');
  assert.equal(h.depth, 1, 'and the reader is not left on the stack to return to');
});

test('up to the work does not pop somebody else', () => {
  const h = new History();
  h.go(at('home', {}, 0), at('reader', { workId: '7', chapter: 1 }));
  const { popped } = h.up(at('reader', { workId: '7', chapter: 1 }), { route: 'detail', params: { workId: '7' } });
  assert.equal(popped, null, 'the reader was opened straight from Home; Work was never behind it');
  assert.equal(h.depth, 1, 'so Home is still what Back leads to');
});

/*
 * Home, a work, the reader, More, Home — and Back closed the app.
 *
 * Tabs emptied the stack, on the reasoning that a tab is a new top-level
 * branch. In the hand that meant everything you were looking at three taps
 * ago was thrown away, and the gesture that means "back" meant "quit".
 */
test('a tab keeps the way you came', () => {
  const h = new History();
  h.go(at('home'), at('detail', { workId: '1' }));
  h.go(at('detail', { workId: '1' }), at('reader', { workId: '1', chapter: 1 }));
  /* the More sheet, going Home */
  h.go(at('reader', { workId: '1', chapter: 1 }), at('home'));

  assert.equal(h.back().route, 'reader', 'back retraces the way in');
  assert.equal(h.back().route, 'detail', 'and keeps retracing it');
  assert.equal(h.back().route, 'home');
  assert.equal(h.back(), null, 'and only then is there nothing behind you');
});

test('pressing the tab you are already on leaves no trace', () => {
  const h = new History();
  h.go(at('library'), at('library'));
  assert.equal(h.depth, 0, 'going where you are is not a journey');
});

test('the trail is a trail, not a log', () => {
  const h = new History();
  for (let i = 0; i < 200; i++) h.go(at('detail', { workId: String(i) }), at('home'));
  assert.ok(h.depth <= 60, 'an evening of tab-hopping must still let somebody walk out');
  assert.equal(h.back().params.workId, '199', 'and the newest is the one kept');
});

test('reset leaves nowhere to go back to', () => {
  const h = new History();
  h.go(at('library', 1840), 'detail');
  h.reset();
  assert.equal(h.depth, 0);
  assert.equal(h.back(), null);
});

test('back from the first screen reports that it handled nothing', () => {
  assert.equal(new History().back(), null);
});

/* ----------------------------------------------- where a chapter opens */
const { openingOffset } = await import('../app/core/nav.js');

test('a chapter opens where it was left off', () => {
  const at = { '7': { chapter: 3, y: 4200 } };
  assert.equal(openingOffset(at, '7', 3), 4200);
});

test('a different chapter opens at its beginning, not the last one\'s offset', () => {
  // this is the bug: swiping to chapter 4 landed at chapter 3's offset
  const at = { '7': { chapter: 3, y: 4200 } };
  assert.equal(openingOffset(at, '7', 4), 0);
  assert.equal(openingOffset(at, '7', 2), 0);
});

test('a work never opened starts at the beginning', () => {
  assert.equal(openingOffset({}, '7', 1), 0);
  assert.equal(openingOffset(undefined, '7', 1), 0);
});

test('a reading excursion from a search result leaves no bookmark to return to', () => {
  const at = { '7': { chapter: 3, y: 4200 } };
  assert.equal(openingOffset(at, '7', 3, { transient: true }), 0);
});

test('a nonsensical remembered offset opens at the beginning', () => {
  for (const y of [null, undefined, NaN, -50, 'somewhere']) {
    assert.equal(openingOffset({ '7': { chapter: 3, y } }, '7', 3), 0, `y=${y}`);
  }
});

const { openingAnchor } = await import('../app/core/nav.js');

test('a chapter opens at the place in its text, when one was kept', () => {
  const at = { 7: { chapter: 3, y: 4200, block: { index: 12, within: 0.4 } } };
  assert.deepEqual(openingAnchor(at, '7', 3), { index: 12, within: 0.4 });
  assert.equal(openingAnchor(at, '7', 4), null, 'a place belongs to its chapter');
  assert.equal(openingAnchor(at, '7', 3, { transient: true }), null);
  assert.equal(openingAnchor({ 7: { chapter: 3, y: 4200 } }, '7', 3), null, 'an older saved place has only its offset');
});

test('a place that is not a place is ignored rather than followed', () => {
  for (const block of [{ index: -1, within: 0 }, { index: 1.5, within: 0 }, { index: 'x', within: 0 }, { index: 2, within: NaN }, { index: 0, within: -2.5 }, {}]) {
    assert.equal(openingAnchor({ 7: { chapter: 1, y: 10, block } }, '7', 1), null);
  }
  assert.deepEqual(openingAnchor({ 7: { chapter: 1, y: 10, block: { index: 2, within: 7 } } }, '7', 1), { index: 2, within: 1 });
});

test('a restored database position fills an empty cache and respects precise paragraph saves', async () => {
  const { restoreDatabasePlace } = await import('../app/core/nav.js');
  const positions = {};
  const work = { work_id: '7', at_chapter: 3, offset: 1600, position_at: 9000 };
  restoreDatabasePlace(positions, work);
  assert.equal(openingOffset(positions, '7', 3), 1600);
  const precise = { chapter: 3, y: 1650, at: 9600, block: { index: 20, within: 0.5 } };
  positions['7'] = precise;
  restoreDatabasePlace(positions, work);
  assert.equal(positions['7'], precise);
  restoreDatabasePlace(positions, { ...work, position_at: 12000 });
  assert.deepEqual(positions['7'], { chapter: 3, y: 1600, at: 12000 });
  restoreDatabasePlace(positions, { ...work, at_chapter: 5, offset: 900, position_at: 13000 });
  assert.equal(openingOffset(positions, '7', 5), 900);
  assert.equal(openingOffset(positions, '7', 3), 0);
});

test('saved places inside EPUB wrappers retain a bounded path to their paragraph', () => {
  const restore = path => openingAnchor({ 7: { chapter: 3, block: { index: 0, path, within: 0.2 } } }, '7', 3);
  assert.deepEqual(restore([0, 55]), { index: 0, path: [0, 55], within: 0.2 });
  for (const invalid of ['55', [-1], [1.5], [0, 'children'], Array(16).fill(0)]) {
    assert.equal(restore(invalid), null);
  }
});
