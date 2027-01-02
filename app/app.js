import { createFolio, customCover } from './ui/folio.js';
import { appearance } from './ui/folio-themes.js';
import { themes } from './ui/illustrations.js';
import { put, persist, records, workspace } from './ui/personal.js';
/**
 * The reader.
 *
 * Views, one history stack, no framework. State a reader would be annoyed to
 * lose — typography, theme, and where they were in every work — is written to
 * localStorage as it changes: losing your place in a 100,000 word fic is the
 * difference between an app you keep and one you abandon.
 */

import { diagnosticProgress, diagnosticQueue, diagnosticError } from './download-diagnostics.js';
import { shown } from './core/query.js';
import { visitLabel, visitBreakdown } from './core/store/visits.js';
import { snippetParts } from './core/snippet.js';
import { $, $$, fmt, authorsOf, icon, reduceMotion } from './ui/dom.js';
import { load, save } from './ui/store.js';
import { SYSTEM_FACES, BUNDLED_FACES, loadGoogleFont, faceStack } from './ui/fonts.js';
import './ui/press.js';
import { customTheme, isDark, CUSTOM_THEME_TOKENS } from './core/theme.js';
import { createImageCollector, brokenStoredImages, imageRetryStatus, imageResult } from './core/images.js';
import { downloadStatus, downloadIdentity, downloadFailure } from './core/downloads.js';
import { walkHistory } from './core/sync/history.js';
import { knownWips, needsUpdate, walkSubscriptions } from './core/sync/updates.js';
import { jobSource } from './core/sync/job-source.js';
import { postIdFrom, postWorks } from './core/post-links.js';
import { requestPost, workIdForChapter } from './api.js';
import { History, openingOffset, openingAnchor, restoreDatabasePlace } from './core/nav.js';
import { parseEpub } from './core/epub.js';
import { storedEdition, remapEpubRecords } from './core/epub-repair.js';
import { reachedTheEnd, chromeHidden, readingStatus } from './core/reading.js';
import { isHidden, worksByPattern } from './core/store/blocked.js';
import { findNewBookmarks, nextGap, isTransient, retryDelay } from './core/sync/run.js';
import { createQueue } from './core/sync/queue.js';
import { createAutoDownloads, isAutoDownload } from './core/sync/auto-downloads.js';
import { parseListing, signedInUser, parseUserCounts, blurbDate } from './core/ao3/parse.js';
import { languageName } from './core/ao3/markup.js';
import { readings as historyUrl, bookmarks as bookmarksUrl, authorWorks as authorWorksUrl,
  authorBookmarks as authorBookmarksUrl, authorProfile as authorProfileUrl,
  isOrphan, linkTarget, workListIds, bookmarkListTarget, bookmarkListPage, ORIGIN as AO3 } from './core/ao3/urls.js';
import { DURATION } from './core/motion.js';
import { createSwipe } from './core/swipe.js';
import { ownsHorizontal, dismisses } from './core/gesture.js';
import { exportDatabase, databaseSize, haptic, leaveKudos, bookmarkWork, commentOnWork, openOnArchive, saveStubs, fetchNextImage, retryImages, deleteWork, deleteWorks, allowAgain, blockAuthor, unblockAuthor, noteBookmarkedBy } from './api.js';
import { api, isNative, nativeStatus, importDatabase, createDatabase, addWork, signIn, signOut, signedIn, saveProgress, markOpened, recordVisit, saveHistory, markFinished, restartReading, markBookmarked, reconcileBookmarks, saveMeta, readMeta,
  keepWorking, stopWorking, workFinished, pendingLink, pendingOpen, takeDownloadCommand, downloadsReady, archiveRequest, pollArchiveRequests, downloadDiagnostic, exportDownloadDiagnostics,
  pickEpubs, readPickedEpub, pickedEpubName, saveEpub, sqlAsync } from './api.js';


/* ------------------------------------------------------------------ state */

const PREFS_KEY = 'archive.prefs';
/* A cache of what the database already knows, so the reader can restore a
   scroll offset without a round trip. The database is the source of truth. */
const POS_KEY = 'archive.positions';
const VIEW_KEY = 'archive.view';


const STORED_PREFS = (() => {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'); } catch { return null; }
})();

/* Mirrors Archive Reader's settings model key for key, so a theme imported
   from its backup lands here unchanged. */
const READING_DEFAULTS = {
  theme: 'system', bg: '#fbf9f5', fg: '#1b1a17',
  face: 'Georgia', weight: 400, size: 19, lh: 170,
  margin: 20, vmargin: 24, align: 'start',
  haptics: true, imgurProxy: true,
};
const prefs = load(PREFS_KEY, isNative && !STORED_PREFS ? { ...READING_DEFAULTS, theme: 'Charcoal' } : READING_DEFAULTS);
/* The full filter set, kept together so it can be sent, saved and shown as one. */
const view = load(VIEW_KEY, {
  sort: 'title', state: 'all', availability: '', collection: '',
  include: [], exclude: [], rating: [], author: [], bookmarkedBy: '',
  complete: '', language: '', wordsMin: '', wordsMax: '',
  chaptersMin: '', chaptersMax: '', updatedAfter: '', updatedBefore: '', crossover: '',
  otp: '', jobScope: null, members: null, collectionName: '', showUnrevealed: '',
});
// Carry older saved views into the independent filter dimensions.
if (['held', 'known'].includes(view.state)) { view.availability = view.state; view.state = 'all'; }
if (['later', 'bookmarked', 'history', 'rec'].includes(view.state)) { view.collection = view.state; view.state = 'all'; }
const libraryDisplay = load('archive.library-display', { density: 'expanded' });
let positions = load(POS_KEY, {});

/* -------------------------------------------------------------- typography */


/**
 * Is the page dark right now, whatever route it took to get there?
 *
 * The archive's own stylesheet is vendored faithfully and hardcodes colours
 * for a light page — headings at #333, links at #111, panels at #fff. On a
 * dark background that is dark text on dark, which is what made a chapter look
 * blank. The overrides that correct it need one thing to hang off, and
 * "dark" arrives four different ways.
 */
function themeIsDark() {
  if (themes[prefs.theme]?.[0]) return isDark(themes[prefs.theme][0]);
  if (prefs.theme === 'dark' || prefs.theme === 'black') return true;
  if (prefs.theme === 'light' || prefs.theme === 'sepia') return false;
  if (prefs.theme === 'custom') return isDark(prefs.bg);
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

function applyPrefs() {
  const readingPage = $('#reader');
  const readingText = $('#workskin')?.firstElementChild;
  const anchor = readingPage && !readingPage.hidden && window.scrollY > 0 ? blockAtTop() : null;
  const r = document.documentElement;
  if (prefs.theme === 'system' || prefs.theme === 'custom') r.removeAttribute('data-theme');
  else r.setAttribute('data-theme', prefs.theme);
  r.toggleAttribute('data-dark', themeIsDark());

  /* A custom theme sets no data-theme, so every token is stated here: the
     grounds and inks from the two chosen colours, and color-scheme so the
     browser paints sliders and selects to match rather than to the system. */
  const custom = prefs.theme === 'custom' ? customTheme(prefs.bg, prefs.fg) : null;
  for (const token of CUSTOM_THEME_TOKENS) {
    if (custom) r.style.setProperty(token, custom[token]);
    else r.style.removeProperty(token);
  }

  loadGoogleFont(prefs.face, prefs.weight);
  r.style.setProperty('--read-face', faceStack(prefs.face));
  r.style.setProperty('--read-size', `${prefs.size}px`);
  r.style.setProperty('--read-lh', String(prefs.lh / 100));
  r.style.setProperty('--read-weight', String(prefs.weight));
  r.style.setProperty('--read-margin', `${prefs.margin}px`);
  r.style.setProperty('--read-vmargin', `${prefs.vmargin}px`);
  r.style.setProperty('--read-align', prefs.align);
  appearance(prefs);
  if (!readingPage.hidden) folio.reader.reflow();
  save(PREFS_KEY, prefs);
  paintReadingControls();
  if (anchor) {
    const restore = () => {
      if (!readingPage.hidden && $('#workskin').firstElementChild === readingText) {
        returnToAnchor(anchor);
        updateProgress();
      }
    };
    requestAnimationFrame(restore);
    document.fonts.ready.then(restore);
  }
}

window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (prefs.theme === 'system') applyPrefs();
});

function paintReadingControls() {
  const labels = { system: 'System theme', light: 'Light', sepia: 'Sepia', dark: 'Dark', black: 'Black', custom: 'Custom colours' };
  const summary = $('#reading-summary');
  if (summary) summary.textContent = `${labels[prefs.theme] ?? prefs.theme} · ${prefs.face} · ${prefs.size}px`;
  for (const key of ['theme', 'face', 'weight', 'size', 'lh', 'margin', 'vmargin', 'align', 'bg', 'fg']) {
    const input = $(`#${key}`);
    if (input && input.value !== String(prefs[key])) input.value = prefs[key];
  }
  for (const key of ['size', 'lh', 'margin', 'vmargin']) {
    const output = $(`#${key}-value`);
    if (output) output.textContent = key === 'lh' ? `${(prefs.lh / 100).toFixed(2)}×` : `${prefs[key]}px`;
  }
  for (const input of $$('[data-reading-pref]')) {
    const key = input.dataset.readingPref; input.value = prefs[key];
    const output = input.closest('label').querySelector('output');
    if (output) output.textContent = key === 'lh' ? `${(prefs.lh / 100).toFixed(2)}×` : `${prefs[key]}px`;
  }
  for (const button of $$('[data-theme-choice]')) button.setAttribute('aria-pressed', String(button.dataset.themeChoice === prefs.theme));
  for (const button of $$('[data-face-choice]')) button.setAttribute('aria-pressed', String(button.dataset.faceChoice === prefs.face));
}

/* ------------------------------------------------------------------ views */

/* Every section that is a view, because show() hides the ones it knows and
   unhides the one it was asked for — so a view missing from here is a view
   that can never be shown, and asking for it blanks the screen instead. */
const VIEWS = ['explore', 'highlights', 'collections', 'statistics', 'setup', 'home', 'library', 'author', 'activity',
  'results', 'detail', 'reader', 'settings', 'download-job',
  'settings-appearance', 'settings-reading', 'settings-account', 'settings-library', 'settings-recovery'];
const stack = new History();

/* Reading, finding and ongoing work each have a stable home. */
const TABBED = new Set(['explore', 'highlights', 'collections', 'statistics', 'home', 'library', 'activity']);

/**
 * Where the app still looks like the app.
 *
 * Opening a work is ordinary navigation inside a library, not stepping out of
 * it — but the tab bar was shown on exactly the three views that own a tab,
 * so a work page took Library and Activity off the screen and left the cog
 * where it was. Settings was more globally reachable than the library, which
 * is backwards for something whose whole purpose is reading.
 *
 * Only the reader is immersive, and only setup has nothing to navigate yet.
 */
const KEEPS_TABS = new Set([...TABBED, 'detail', 'results', 'author', 'settings', 'download-job',
  'settings-appearance', 'settings-reading', 'settings-account', 'settings-library', 'settings-recovery']);

/** The tab whose part of the app you are in, lit even a screen or two down. */
let inTab = 'home';
let nowReading = null;

/** Reading owns the screen at every size; the other destinations keep navigation. */
const WIDE = '(min-width: 44.01rem)';
const wideScreen = () => window.matchMedia?.(WIDE).matches ?? false;
function paintTabs(name = showing()) {
  $('#tabs').hidden = !KEEPS_TABS.has(name);
  paintNowReading(name);
}

/* The work whose own page is on screen. That page already says where you are
   in it and has the button to carry on; a pill offering the same over the top
   of it is in the way. */
let detailWorkId = null;
function paintNowReading(name = showing()) {
  const pill = $('#now-reading');
  const onItsOwnPage = name === 'detail' && nowReading && detailWorkId === nowReading.workId;
  pill.hidden = !nowReading || !KEEPS_TABS.has(name) || Boolean(onItsOwnPage);
  untuckNowReading();
  if (!nowReading) return;
  $('#now-reading-title').textContent = nowReading.title;
  $('#now-reading-place').textContent = `Return to the story · Chapter ${nowReading.chapter}`;
}
$('#now-reading').onclick = () => {
  if (nowReading) openChapter(nowReading.workId, nowReading.chapter, {
    visitId: showing().startsWith('settings') && String(current.workId) === nowReading.workId ? current.visitId : null,
  });
};
/* The pill floats over the page, so it steps aside while the page is being
   read downwards and comes back the moment the reader turns round. */
let pillScrollY = 0;
function untuckNowReading() {
  const pill = $('#now-reading');
  pill.classList.remove('tucked');
  pill.inert = false;
  pillScrollY = window.scrollY;
}
window.addEventListener('scroll', () => {
  const pill = $('#now-reading');
  const y = window.scrollY;
  if (!pill.hidden && showing() !== 'home') {
    const tuck = y > 96 && y > pillScrollY + 6 ? true : (y < pillScrollY - 6 || y <= 96 ? false : null);
    if (tuck !== null) { pill.classList.toggle('tucked', tuck); pill.inert = tuck; }
  }
  if (Math.abs(y - pillScrollY) > 6) pillScrollY = y;
}, { passive: true });
$('#desk-downloads').onclick = () => goToTab('activity');

/** The view currently on screen. */
const showing = () => VIEWS.find((v) => !$(`#${v}`).hidden) ?? 'home';

/**
 * How one screen gives way to another.
 *
 * Screens used to be swapped: everything hidden except the destination, which
 * simply appeared. That is functionally correct and spatially mute — it
 * removes the main cue an app uses to teach where you went and how to get
 * back. Motion here is deliberately small; the goal is continuity, not
 * animation. Reading is left still.
 */
const MOTION = { forward: 'in-forward', back: 'in-back', lateral: 'in-lateral' };

/* A page turn animates its own content, and the swipe that starts a work is
   already carrying the page off. A view transition on top would be two
   animations disagreeing about the same movement. */
let suppressMotion = false;
let navigationGeneration = 0;
let readerSearchOpen = false;
let contextSearchOpen = false;

function show(name, motion = 'none') {
  if (showing() === 'reader' && name !== 'reader') {
    capturePlace();
    ++pending;
  }
  navigationGeneration++;
  let ready;
  if (name !== 'reader') { keepAwake(false); readerSearchOpen = false; }
  if (name !== 'results') {
    contextSearchOpen = false;
    clearTimeout(searchTimer);
    searchRequest++;
    searchChoice = null;
    $('#q').value = '';
  }
  paintChrome(name);
  clearBackPreview();
  const entering = $(`#${name}`);
  const changing = entering.hidden;
  for (const v of VIEWS) $(`#${v}`).hidden = v !== name;
  folio.route(name);

  // Transforming the reader briefly positions its fixed sidebar and dock
  // relative to the chapter, covering the text on the first frames.
  if (changing && name !== 'reader' && !suppressMotion && MOTION[motion]) {
    entering.classList.remove(...Object.values(MOTION));
    // reflow, or re-entering the same view replays nothing at all
    void entering.offsetWidth;
    entering.classList.add(MOTION[motion]);
    entering.addEventListener('animationend',
      () => entering.classList.remove(MOTION[motion]), { once: true });
  }
  $('#back').hidden = stack.depth === 0;
  paintTabs(name);

  /*
   * Arriving at Home rebuilds it.
   *
   * Views are kept in the DOM rather than torn down, which is what makes
   * going back instant — and what left Home showing whatever it showed when
   * you left it. Only the Home tab button rebuilt it, so reading a work and
   * coming back the way you came showed shelves from before you read it, and
   * the only way to see the change was to leave the app and return.
   *
   * The queries behind it are a handful of indexed reads, and this only fires
   * on actually arriving, not on every redraw.
   */
  if (name === 'home' && changing) ready = refresh({ force: true });
  if (name === 'explore') loadBrowse();
  /* A work opened from the library is still the library, and the tab bar says
     so rather than going blank the moment you touch anything. */
  if (TABBED.has(name)) inTab = name;
  for (const b of $$('#tabs [data-tab]')) {
    const selected = !name.startsWith('settings') && b.dataset.tab === (TABBED.has(name) ? name : inTab);
    b.classList.toggle('on', selected);
    if (selected) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  paintSearchPlaceholder();
  paintCollections();
  paintActivityBadge();
  window.scrollTo(0, 0);
  return ready;
}

/**
 * Screens where the search box means something.
 *
 * It deliberately changes what it searches according to where you are, and on
 * Activity and Settings there is nothing for it to mean — so it fell through
 * to whatever scope was last in force, and the box on the Settings screen
 * could still be quietly searching inside a work you had left two screens
 * ago. A box with no meaning is not shown.
 */
const SEARCHABLE = new Set(['home', 'library', 'results', 'detail', 'reader', 'author']);
window.matchMedia?.(WIDE).addEventListener?.('change', () => paintChrome(showing()));

/**
 * What the top bar offers, screen by screen.
 *
 * Settings used to be the one control that never went away — present inside a
 * chapter, present before there was a library to configure, and therefore the
 * most reachable thing in the whole app. It is a secondary screen and it is
 * offered where the rest of the app is offered: alongside the tabs. The
 * reader reaches it through More, and first run has nothing to configure yet.
 */
function paintChrome(name) {
  $('#bar').hidden = name === 'setup';
  /* Adding a work is never part of reading one. */
  $('#add').hidden = name === 'reader' || name.startsWith('settings');
  $('#open-settings').hidden = name.startsWith('settings') || !KEEPS_TABS.has(name);
  $('#typo').hidden = name !== 'reader';
  const reader = name === 'reader';
  const collection = name === 'home' || name === 'library';
  const contextual = name === 'detail' || name === 'author' || (collection && !wideScreen());
  $('#context-search').hidden = !contextual;
  $('#context-search').setAttribute('aria-expanded', String(contextual && contextSearchOpen));
  $('#reader-context').hidden = !reader || readerSearchOpen;
  $('#reader-search').hidden = !reader;
  $('#reader-search').setAttribute('aria-expanded', String(reader && readerSearchOpen));
  $('#q').hidden = !SEARCHABLE.has(name) || (reader && !readerSearchOpen) || (contextual && !contextSearchOpen);
  $('#search-field').hidden = $('#q').hidden;
  /* The box is what stretches the bar; without it the controls would bunch up
     against the Back button with the rest of the width left empty. */
  $('#bar').classList.toggle('searching', !$('#q').hidden);
  $('#bar-title').hidden = reader || (!wideScreen() && !$('#q').hidden);
  $('#bar-title').textContent = ({ home: wideScreen() ? 'Home' : 'Fan Folio', library: 'Library', activity: 'Downloads',
    explore: 'Explore', highlights: 'Highlights', collections: 'Collections', statistics: 'Statistics',
    'download-job': 'Downloads', detail: 'Story', author: 'Author', settings: 'Settings' })[name]
    || (name.startsWith('settings-') ? 'Settings' : 'Search');
  $('#bar-gap').hidden = !$('#q').hidden || reader;
  $('#nav-settings').classList.toggle('on', name.startsWith('settings'));
  if (name.startsWith('settings')) $('#nav-settings').setAttribute('aria-current', 'page');
  else $('#nav-settings').removeAttribute('aria-current');
}

/**
 * Where the reader was, recorded so they can be put back there exactly.
 *
 * The stack used to hold the screen being *entered*, along with the scroll
 * offset of the screen being left — two halves of different places in one
 * entry. Since opening a tab empties the stack, opening a work from the
 * library pushed the only entry there was, and going back popped it and found
 * nothing underneath: the library became Home, at somebody else's scroll
 * position. An entry now describes the place it came from, which is the only
 * thing Back ever needs to know.
 */
$('#context-search').onclick = () => {
  contextSearchOpen = !contextSearchOpen;
  paintChrome(showing());
  if (contextSearchOpen) { paintSearchPlaceholder(); $('#q').focus(); }
};

$('#reader-search').onclick = () => {
  // The search field can change the header height and move the viewport.
  // Record the reading position before focus and ignore those layout scrolls.
  if (!readerSearchOpen) capturePlace();
  readerSearchOpen = !readerSearchOpen;
  paintChrome('reader');
  if (readerSearchOpen) { paintSearchPlaceholder(); $('#q').focus(); }
};

/**
 * Where the reader is now, described well enough to be built again.
 *
 * The stack used to hold a screen name, and a screen name is not a place:
 * there is one Detail element and one Results element in this page, so
 * "detail" meant whichever work had most recently been painted into it. Go to
 * Work A, then its author, then Work B, and Back twice unhid a Detail holding
 * Work B — the stack had remembered the furniture rather than the room.
 */
function here() {
  const route = showing();
  if (route === 'reader' && folio.reader.privateMode) return { route: 'home', params: {}, y: 0 };
  const params = {};
  if (route === 'detail' && currentWork) {
    params.workId = String(currentWork.work_id);
    if (previewCollection) params.collection = previewCollection;
  }
  if (route === 'author' && authorShowing.name) {
    params.author = authorShowing.name;
    params.which = authorShowing.which;
  }
  if (route === 'reader' && current.workId) {
    params.workId = String(current.workId);
    params.chapter = Number(current.chapter) || 1;
    params.visitId = current.visitId;
    if (current.versionId) params.versionId = current.versionId;
    if (readingIsTransient) params.transient = true;
  }
  if (route === 'download-job') Object.assign(params, jobShowing);
  if (route === 'results') {
    params.query = $('#q').value;
    params.scope = searchInScope;
    params.workId = searchWorkId;
    params.workTitle = searchWorkTitle;
    params.filters = searchFilters;
    params.origin = searchOrigin;
  }
  /* Not a reference: the filters go on changing after this is recorded, and a
     place that changes underneath you is not a place. */
  if (route === 'library') { params.filters = JSON.parse(JSON.stringify(view)); params.loaded = offset; }
  return { route, params, tab: inTab, scrollY: window.scrollY, query: route === 'results' ? $('#q').value : '' };
}

/* True while a place is being built again, so rebuilding it does not look
   like travelling to it. */
let restoring = false;

function go(name, params = {}) {
  if (restoring) return;
  if (!stack.go(here(), { route: name, params })) return;
  show(name, 'forward');
}

/**
 * Build a place again from what was written down about it.
 *
 * Views are kept in the DOM rather than torn down, which is what makes this
 * quick — but the DOM is a cache, not the record. What decides what you see is
 * the entry.
 */
function renderPlace(place, motion = 'back') {
  const p = place.params ?? {};
  if (TABBED.has(place.tab)) inTab = place.tab;
  restoring = true;
  let ready;
  try {
    if (place.route === 'detail' && p.workId) {
      show('detail', motion);
      ready = openWork(p.workId, { collection: p.collection ?? null });
    } else if (place.route === 'reader' && p.workId) {
      show('reader', motion);
      ready = p.versionId ? openVersion(p.workId, p.versionId)
        : openChapter(p.workId, Number(p.chapter) || 1, { transient: Boolean(p.transient), visitId: p.visitId });
    } else if (place.route === 'results' && p.query) {
      $('#q').value = p.query;
      searchInScope = p.scope || 'text';
      searchWorkId = p.workId || '';
      searchWorkTitle = p.workTitle || '';
      searchFilters = p.filters || [];
      searchOrigin = p.origin || 'home';
      show('results', motion);
      ready = runSearch(p.query);
    } else if (place.route === 'author' && p.author) {
      show('author', motion);
      authorShowing = {
        name: p.author,
        which: p.which === 'bookmarks' ? 'bookmarks' : 'works',
        offset: 0,
        total: 0,
      };
      currentAuthor = p.author;
      paintAuthor();
      ready = loadAuthorWorks(true);
    } else if (place.route === 'download-job') {
      jobShowing = { id: p.id, filter: p.filter || 'all', page: Number(p.page) || 0 };
      show('download-job', motion);
      ready = paintJobDetail();
    } else if (place.route === 'library') {
      if (p.filters) {
        Object.assign(view, p.filters);
        save(VIEW_KEY, view);
        paintActiveFilters();
        $('#sort').value = view.sort;
        offset = 0;
        ready = restoreLibrary(Math.max(50, Number(p.loaded) || 50));
      }
      show('library', motion);
    } else {
      ready = show(place.route, motion);
    }
  } finally {
    restoring = false;
  }

  $('#q').value = place.route === 'results' ? (place.query ?? place.params?.query ?? '') : '';
  paintSearchPlaceholder();
  const expectedRoute = place.route;
  const expectedNavigation = navigationGeneration;
  const expectedContent = pending;
  Promise.resolve(ready).then(() => {
    requestAnimationFrame(() => {
      if (showing() !== expectedRoute || navigationGeneration !== expectedNavigation || pending !== expectedContent) return;
      window.scrollTo(0, place.scrollY ?? 0);
      if (expectedRoute === 'reader' && readingIsTransient) transientFrom = window.scrollY;
    });
  });
}

function goBack() {
  const from = stack.back();
  if (!from) return false;
  renderPlace(from, 'back');
  return true;
}

/**
 * Up to the work this chapter belongs to.
 *
 * Back is where you came from; Up is where a thing belongs. Going up used to
 * be an ordinary forward navigation, so it pushed the reader — and Back from
 * the work returned to the reader, which returned to the work, for ever. When
 * the work is right behind, going up is going back. When it is not — the
 * reader was opened straight from a shelf — the reader is exchanged for it
 * rather than piled on top, so Back still leads out of the reading.
 */
function upToWork(workId) {
  if (!workId) return;
  const previous = stack.peek();
  const parent = previous?.route === 'detail' && previous.params?.workId === String(workId)
    ? previous : { route: 'detail', params: { workId: String(workId) } };
  const { popped } = stack.up(here(), parent);
  if (popped) { renderPlace(popped, 'back'); return; }
  restoring = true;
  try {
    show('detail', 'back');
    openWork(workId);
  } finally {
    restoring = false;
  }
}

$('#back').onclick = () => goBack();

/**
 * Previewing where Back is going.
 *
 * From Android 14 the shell reports the back gesture as it happens rather than
 * only when it finishes, so the screen can move with the finger and show that
 * letting go will leave it. Without this the gesture is a binary event and the
 * reader learns nothing until they have already gone.
 *
 * The current screen eases back and away, which is the shape the system uses
 * for the same gesture elsewhere. There is nothing behind it to reveal — the
 * destination is not rendered until the navigation happens — so the preview
 * says "this is leaving" rather than pretending to show what arrives.
 */
window.__onBackStart = () => {
  // nothing to preview when Back will close the app: let the system show that
  if (stack.depth === 0 && !backLeavesTab()) return;
  const view = $(`#${showing()}`);
  view?.classList.add('backing');
};

window.__onBackProgress = (p) => {
  const view = $(`#${showing()}`);
  if (!view?.classList.contains('backing')) return;
  const amount = Math.max(0, Math.min(Number(p) || 0, 1));
  view.style.setProperty('--back', String(amount));
};

window.__onBackCancel = () => {
  const view = $(`#${showing()}`);
  if (!view) return;
  view.classList.add('back-settling');
  view.style.setProperty('--back', '0');
  setTimeout(() => {
    view.classList.remove('backing', 'back-settling');
    view.style.removeProperty('--back');
  }, DURATION.base);
};

/** Whatever happens next, the preview must not be left on screen. */
function clearBackPreview() {
  for (const v of VIEWS) {
    const el = $(`#${v}`);
    el.classList.remove('backing', 'back-settling');
    el.style.removeProperty('--back');
  }
}

/* The shell asks this before it closes the app; true means we handled it. */
/*
 * Back out of a tab goes home, not out of the app.
 *
 * The three tabs are peers, so opening one empties the stack — which left
 * Back with nothing to pop and closed the app instead. That is right on Home,
 * which is where you started; it is not right on Library or Search, where the
 * way you got there was one tap and the way back out was losing the app.
 */
const backLeavesTab = () => TABBED.has(showing()) && showing() !== 'home';

window.__onBack = () => {
  for (const d of $$('dialog[open]')) { closeSheet(d); return true; }
  if (folio.reader.back()) return true;
  if (goBack()) return true;
  if (backLeavesTab()) { show('home', 'back'); return true; }
  return false;              // on Home with nothing behind it: leave
};

function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3200);
}

/* ---------------------------------------------------------------- helpers */


/** "3 of 12 read" is more use than a bare percentage when chapters are long. */
function progressOf(w) {
  const progress = readingStatus(w);
  return progress.started ? progress : null;
}

async function startAgain(w) {
  try {
    clearTimeout(posTimer);
    await restartReading(w.work_id);
    positions[w.work_id] = { chapter: 1, y: 0, at: Date.now() };
    put('anchor:' + w.work_id, positions[w.work_id], w.work_id);
    save(POS_KEY, positions);
    currentWork = null;
    finishedThisVisit = null;
    await openChapter(w.work_id, 1);
  } catch (e) { toast(`Could not start again: ${e.message}`); }
}

function readingAction(w) {
  const state = readingStatus(w);
  return state.done ? 'Read again' : state.started ? 'Resume' : 'Read';
}
function readWork(w) {
  return readingStatus(w).done ? startAgain(w) : openChapter(w.work_id, readingStatus(w).at);
}

function readingLabel(w) {
  const s = readingStatus(w);
  if (s.done) return w.complete ? 'Finished' : 'Caught up · waiting for more chapters';
  return `${s.rereading ? 'Reading again · ' : ''}Chapter ${s.at} of ${s.total}`;
}

/* ---------------------------------------------------------------- library */

const FILTER_LABELS = {
  all: 'All', reading: 'Reading', unread: 'Unread', finished: 'Finished',
  later: 'Marked for later', complete: 'Complete', wip: 'WIP', skinned: 'Styled',
};

let offset = 0;
let total = 0;
let loading = false;
let libraryRequest = 0;
let libraryRows = [];
let previewCollection = null;

/**
 * One work in the library list.
 *
 * Modelled on what a reader actually scans for: the title, who wrote it, which
 * fandom and pairing, then the numbers that decide whether tonight is the
 * night — rating, length, chapters, whether it is finished. The full summary remains available in both expanded and compact views.
 */

/**
 * What a work is, at a glance, on any card that shows it.
 *
 * A rec is a bookmark the reader starred on the archive — 726 of them here,
 * and the strongest signal in the library of what was actually thought good.
 * It was filterable but invisible: nothing on a card said so.
 *
 * "Marked for later" used to wear the same star, which made one symbol mean
 * two unrelated things — something they said good, and something they meant to
 * get to. They are now a star and a bookmark.
 */
function marks(w) {
  const mark = (name, className, label) => {
    const el = icon(name, `ic ic-inline ${className}`);
    el.removeAttribute('aria-hidden');
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', label);   // the only thing that says so aloud
    return el;
  };
  const out = [];
  if (w.rec) out.push(mark('star', 'ic-rec', 'Recommended'));
  if (w.marked_later) out.push(mark('bookmark', 'ic-later', 'Marked for later'));
  return out;
}

/**
 * When a work last changed, and what the archive calls that.
 *
 * One date, three names. The archive stamps a finished work Completed and one
 * still going Updated, and keeps both in the same column — so the word is as
 * much of the answer as the number is. A work that has never been updated
 * falls back to when it was posted, rather than claiming an update that never
 * happened.
 *
 * A work is the same work wherever it is shown, so this is answered once and
 * the rows and the shelf cards both read it. Two renderers working it out
 * separately is how they come to disagree.
 */
function whenOf(w) {
  const date = w.updated ?? w.published;
  if (!date) return null;
  const label = !w.updated ? 'Published' : w.complete ? 'Completed' : 'Updated';
  return { label, date: String(date) };
}

/** The same pair, as elements: a small label and a machine-readable date. */
function whenParts({ label, date }) {
  const name = document.createElement('span');
  name.className = 'when-label';
  name.textContent = label;
  const time = document.createElement('time');
  time.className = 'when-date';
  time.dateTime = date;
  time.textContent = date;
  return [name, time];
}

function workRow(w, { showHistory = false } = {}) {
  const node = document.createElement('div');
  node.className = 'work-card';
  node.dataset.density = libraryDisplay.density;
  node.style.setProperty('--spine', spineColour(w.fandom || w.title));
  const p = progressOf(w);
  /* Every pairing, not the first: a work with one is an OTP and still shows
     one. Listings that carry only the single column keep working. */
  const relationships = w.relationships ? String(w.relationships).split('\n').filter(Boolean)
    : [w.relationship].filter(Boolean);
  const tags = [w.fandom, ...relationships].filter(Boolean);

  const stats = [
    w.rating,
    `${fmt(w.words)} words`,
    `${w.chapter_count}${w.chapters_planned ? '/' + w.chapters_planned : ''} ch`,
    w.complete ? 'Complete' : 'WIP',
  ].filter(Boolean).join('  ·  ');

  node.innerHTML = `
    <h3><button class="work-title-link"></button></h3>
    <div class="by"></div>
    ${w.summary ? '<details class="work-description"><summary>Full description</summary><p class="sum"></p></details>' : ''}
    <div class="tagrow"></div>
    <div class="statline"></div>
    <div class="work-when"></div>
    ${p ? `<div class="bar"><div style="width:${p.pct}%"></div></div>
           <div class="progress-note">${p.read} of ${p.total} chapters read</div>` : ''}
    <div class="rowactions">
      <button data-act="open">${!w.has_text ? 'Download' : readingAction(w)}</button>
      ${/^\d+$/.test(String(w.work_id)) ? '<button data-act="ao3">On AO3 ↗</button>' : ''}
    </div>`;

  // textContent, never innerHTML: titles, summaries and tags are author-written
  const heading = node.querySelector('.work-title-link');
  heading.onclick = (event) => { event.stopPropagation(); openWork(w.work_id); };
  heading.textContent = w.title ?? '(untitled)';
  heading.prepend(...marks(w));
  node.querySelector('.statline').textContent = stats;
  const visits = visitLabel(w);
  if (visits) { const line = document.createElement('div'); line.className = 'visit-count'; line.textContent = visits; line.title = visitBreakdown(w); node.querySelector('.statline').after(line); }
  if (showHistory) {
    const line = document.createElement('div');
    line.className = 'visit-count last-read';
    const date = w.last_read_at && new Date(w.last_read_at.replace(' ', 'T') + 'Z');
    line.textContent = date && Number.isFinite(date.getTime())
      ? `Last read ${date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })}`
      : 'Read date unavailable';
    node.querySelector('.statline').after(line);
  }
  /* Known, but not here. Saying so on the row matters more than it looks:
     otherwise a work opens into an empty reader and the reader assumes the app
     has lost it. */
  if (!w.has_text) {
    const ghost = document.createElement('span');
    ghost.className = 'not-held';
    ghost.textContent = 'not downloaded';
    node.querySelector('.statline')?.append(ghost);
  }
  const by = node.querySelector('.by');
  by.append('by ');
  const authors = authorsOf(w.authors);
  if (!authors.length) by.append('Anonymous');
  authors.forEach((name, i) => {
    if (i) by.append(', ');
    const author = document.createElement('button'); author.className = 'author-link'; author.textContent = name;
    author.onclick = e => { e.stopPropagation(); openAuthor(name); }; by.append(author);
  });
  const description = node.querySelector('.work-description');
  if (description) {
    description.open = libraryDisplay.density !== 'compact';
    // Only the disclosure toggles locally; the description is part of the card.
    description.querySelector('summary').onclick = e => e.stopPropagation();
  }

  const when = whenOf(w);
  if (when) node.querySelector('.work-when').append(...whenParts(when));
  if (w.summary) node.querySelector('.sum').textContent = w.summary;

  const tagrow = node.querySelector('.tagrow');
  for (const t of tags) {
    const pill = document.createElement('button');
    pill.className = 'tagpill';
    pill.textContent = t;
    if (t === w.fandom) {
      const dot = document.createElement('span'); dot.className = 'fandom-dot'; dot.setAttribute('aria-hidden', 'true'); pill.prepend(dot);
    }
    pill.onclick = (e) => { e.stopPropagation(); openTag(t, null); };
    tagrow.append(pill);
  }

  const act = {
    open: () => w.has_text
      ? readWork(w)
      : openWork(w.work_id),
    // the one place the app leaves itself: the work as AO3 has it now
    ao3: () => openOnArchive(`/works/${w.work_id}`),
  };
  for (const b of node.querySelectorAll('.rowactions button')) {
    b.onclick = (e) => { e.stopPropagation(); act[b.dataset.act](); };
  }
  folio.decorateRow(node, w);
  node.onclick = (event) => {
    if (event.target.closest('[data-ff]')) return;
    // Keep long-press/drag selection available for copying a description.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && node.contains(selection.anchorNode)) return;
    folio.tap(w);
  };
  return node;
}

// Paint the first screenful quickly. Later pages can be larger because the
// reader already has rows to interact with while they arrive.
async function loadMore(reset = false, limit = reset ? 16 : 40) {
  if (loading && !reset) return;
  const request = ++libraryRequest;
  loading = true;
  if (reset) { offset = 0; libraryRows = []; $('#works').textContent = ''; }
  $('#more').textContent = 'Loading…';
  try {
    const params = filterParams({ limit: String(limit), offset: String(offset) });
    const { works, total: n } = await api(`/api/works?${params}`);
    if (request !== libraryRequest) return;
    total = n;
    const box = $('#works');
    const rows = document.createDocumentFragment();
    for (const w of works) rows.append(workRow(w, { showHistory: view.collection === 'visited'
      || (view.sort === 'recent' && Boolean(w.last_read_at)) }));
    box.append(rows);
    libraryRows.push(...works.map(w => ({ work_id: String(w.work_id), title: w.title, authors: w.authors })));
    offset += works.length;
    // The sentinel may already be visible while a short first page is loading.
    // Reobserve after insertion so a tall grid can fill another page.
    if (works.length && offset < total) {
      libraryMore.unobserve($('#more'));
      libraryMore.observe($('#more'));
    }
    $('#more').textContent = offset < total
      ? `${fmt(offset)} of ${fmt(total)}`
      : (total ? `${fmt(total)} works` : 'Nothing here yet');
    /* The same number, where it can be read before scrolling rather than
       after: what a filter narrowed to is the first thing worth knowing
       about it, and it was only ever written underneath the results. */
    $('#count').textContent = total
      ? `${fmt(total)} ${total === 1 ? 'work' : 'works'}`
      : '';
    if (!total) {
      box.innerHTML = '<p class="empty">No works match this filter.</p>';
    }
  } catch (e) {
    if (request !== libraryRequest) return;
    $('#more').textContent = '';
    $('#count').textContent = '';
    $('#works').innerHTML = '<p class="empty"></p>';
    $('#works .empty').textContent = e.message;
  } finally {
    if (request === libraryRequest) loading = false;
  }
}

async function restoreLibrary(loaded) {
  let expected = libraryRequest + 1;
  await loadMore(true, Math.min(200, loaded));
  while (libraryRequest === expected && offset < loaded && offset < total) {
    expected++;
    const before = offset;
    await loadMore(false, Math.min(200, loaded - offset));
    if (offset <= before) break;
  }
}

const libraryMore = new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting && offset < total && !loading) loadMore();
}, { rootMargin: '0px 0px 450px' });

/* How much each row says. The choice lived only inside View & filters, so a
   Library showing one work per screen looked like the only Library there was.
   It is one tap on the toolbar now, and the same setting in both places. */
function setLibraryDensity(density) {
  libraryDisplay.density = ['compact', 'grid'].includes(density) ? density : 'expanded';
  document.documentElement.dataset.density = libraryDisplay.density;
  save('archive.library-display', libraryDisplay);
  $('#library-density').value = libraryDisplay.density;
  $('#density-toggle').setAttribute('aria-pressed', String(libraryDisplay.density === 'compact'));
  for (const row of $$('.work-card')) row.dataset.density = libraryDisplay.density;
  for (const description of $$('.work-description')) description.open = libraryDisplay.density !== 'compact';
}
setLibraryDensity(libraryDisplay.density);
$('#library-density').onchange = () => setLibraryDensity($('#library-density').value);
$('#density-toggle').onclick = () => setLibraryDensity(libraryDisplay.density === 'compact' ? 'expanded' : 'compact');
$('#availability').value = view.availability || '';
$('#availability').onchange = () => {
  view.availability = $('#availability').value; save(VIEW_KEY, view);
  refreshAfterFilterChange();
};
$('#sort').value = view.sort;
$('#sort').onchange = () => {
  view.sort = $('#sort').value;
  paintCollections();
  save(VIEW_KEY, view);
  loadMore(true);
};

/* ---------------------------------------------------------------- filters */

/** Lists travel tab-separated: a tab cannot appear in an AO3 tag. */
function filterParams(extra = {}, from = view) {
  const p = new URLSearchParams({ sort: from.sort, state: from.state, availability: from.availability || '', collection: from.collection || '', ...extra });
  for (const key of ['include', 'exclude', 'rating', 'author']) {
    if (from[key]?.length) p.set(key, from[key].join('\t'));
  }
  for (const key of ['complete', 'language', 'wordsMin', 'wordsMax',
                     'chaptersMin', 'chaptersMax',
                     'updatedAfter', 'updatedBefore', 'crossover', 'otp',
                     'bookmarkedBy']) {
    if (from[key]) p.set(key, from[key]);
  }
  if (Array.isArray(from.members)) p.set('jobIds', from.members.join('\t'));
  if (from.jobScope) {
    const job = jobForScope(from.jobScope);
    // Older scopes stored every attempted ID. Only retain verified successes.
    if (job) from.jobScope.downloadedIds = downloadedJobIds(job);
    p.set('jobIds', (from.jobScope.downloadedIds ?? []).join('\t'));
  }
  if (from.showUnrevealed) p.set('showUnrevealed', from.showUnrevealed);
  return p;
}

const activeCount = () =>
  view.include.length + view.exclude.length + view.rating.length + (view.author?.length ?? 0)
  + (view.bookmarkedBy ? 1 : 0)
  + (view.complete ? 1 : 0) + (view.language ? 1 : 0)
  + (view.wordsMin || view.wordsMax ? 1 : 0)
  + (view.chaptersMin || view.chaptersMax ? 1 : 0)
  + (view.updatedAfter || view.updatedBefore ? 1 : 0)
  + (view.collectionName ? 1 : 0) + (view.jobScope ? 1 : 0) + (view.showUnrevealed ? 1 : 0)
  + (view.crossover ? 1 : 0) + (view.otp ? 1 : 0)
  + (view.state !== 'all' && !saidByTab('state') ? 1 : 0) + (view.availability ? 1 : 0)
  + (view.collection && !saidByTab('collection') ? 1 : 0);

/* The tabs above the list already say which collection this is. Saying it
   again as a removable pill, and counting it on the filter button, made the
   plain Reading tab look like a filtered view with one filter on. */
const COLLECTION_TABS = new Set(['reading', 'finished', 'later', 'bookmarked', 'visited']);
function saidByTab(kind) {
  const tab = view.collection || view.state;
  return COLLECTION_TABS.has(tab) && view[kind] === tab;
}

/** Tri-state: off → include → exclude → off. */
function cycleTag(name) {
  if (view.include.includes(name)) {
    view.include = view.include.filter((t) => t !== name);
    view.exclude = [...view.exclude, name];
  } else if (view.exclude.includes(name)) {
    view.exclude = view.exclude.filter((t) => t !== name);
  } else {
    view.include = [...view.include, name];
  }
  save(VIEW_KEY, view);
}

/* Reading states, in the order a reader is likely to want them. A rec is a
   starred bookmark — the strongest signal in the library of what was good. */
const STATE_LABELS = {
  all: 'All',
  reading: 'Reading',
  unread: 'Unread',
  finished: 'Finished',
};

const COLLECTION_LABELS = { '': 'Any collection', later: 'For later', bookmarked: 'AO3 bookmarks', rec: 'Recommended on AO3', history: 'AO3 history', visited: 'Reading history' };
const AVAILABILITY_LABELS = { '': 'Any availability', held: 'Downloaded', known: 'Not downloaded' };

const FILTER_SECTIONS = [
  ['fandom', 'Fandoms'], ['relationship', 'Relationships'], ['character', 'Characters'],
  ['freeform', 'Tags'], ['warning', 'Warnings'], ['category', 'Categories'],
];

const WORD_PRESETS = [
  ['', '', 'Any length'], ['', '5000', 'Under 5k'], ['5000', '20000', '5–20k'],
  ['20000', '80000', '20–80k'], ['80000', '', 'Over 80k'],
];

const CHAPTER_PRESETS = [
  ['', '', 'Any'], ['1', '1', 'One-shot'], ['2', '10', '2–10'],
  ['11', '30', '11–30'], ['31', '', 'Over 30'],
];

/* Relative, because "updated since" is the question, and an absolute date
   would go stale the moment it was saved. Worked out when the panel is drawn. */
const SINCE_PRESETS = [
  ['', 'Any time'], ['7', 'Past week'], ['31', 'Past month'],
  ['186', 'Past 6 months'], ['366', 'Past year'],
];

const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - Number(n));
  return d.toISOString().slice(0, 10);
};

/* Which sections are open. Remembered, so reopening the panel is not a reset. */
const openSections = new Set(['state']);
const sectionSearch = {};
const SHOW_AT_FIRST = 12;
/* What a facet query returns for browsing. A library names far more tags and
   authors than anyone wants to scroll, so the panel shows the most used and
   the search box reaches the rest. */
const FACET_CAP = 40;

/**
 * The filter panel.
 *
 * Sections collapse. A flat list of every fandom, pairing, character and tag
 * is thousands of chips long and answers no question quickly — so each section
 * shows what is selected in its header, opens on demand, and offers a search
 * box and a "show all" once it has more options than anyone wants to scan.
 *
 * Counts come from /api/facets computed against the filters already applied,
 * so every number is what you would actually get.
 */
/*
 * What a section's search box actually searches.
 *
 * The panel shows the busiest handful of each kind — 40 of 1,534 authors, in
 * my library — and typing used to sift only that handful. So every author and
 * every tag outside the top of the list could not be found at all, and the
 * box quietly returned nothing rather than saying it had not looked. It asks
 * the database now, which is the only thing that can answer.
 */
const facetMatches = new Map();          // kind -> items for the needle in hand
let facetSearchAt = 0;

async function searchFacet(kind, needle) {
  const mine = ++facetSearchAt;
  try {
    const params = filterParams({ kind, q: needle });
    const { items } = await api(`/api/facet-search?${params}`);
    if (mine !== facetSearchAt) return null;      // a later keystroke won
    facetMatches.set(kind, items ?? []);
    return items ?? [];
  } catch {
    return null;
  }
}

async function buildFilterPanel(request) {
  const body = $('#filter-body');
  if (!body.dataset.painted) body.innerHTML = '<p class="empty">Counting…</p>';

  let facets;
  try { facets = await api(`/api/facets?${filterParams()}`); }
  catch (e) {
    if (request !== filterPanelRequest) return;
    body.innerHTML = '<p class="empty"></p>';
    body.querySelector('.empty').textContent = e.message;
    return;
  }

  if (request !== filterPanelRequest) return;

  body.textContent = '';
  body.dataset.painted = '1';

  const chip = (label, n, state, onclick) => {
    const b = document.createElement('button');
    b.className = `opt ${state}`;
    b.setAttribute('aria-pressed', state === 'out' ? 'mixed' : String(Boolean(state)));
    if (state === 'out') b.setAttribute('aria-label', `${label}, excluded`);
    b.innerHTML = '<span class="l"></span>' + (n == null ? '' : '<span class="n"></span>');
    b.querySelector('.l').textContent = label;
    if (n != null) b.querySelector('.n').textContent = n;
    b.onclick = async () => { onclick(); await refreshAfterFilterChange(); };
    return b;
  };

  /** One collapsible section. `selected` is what its header should advertise. */
  function section(key, title, selected, fill) {
    const el = document.createElement('section');
    el.className = 'filter-section' + (openSections.has(key) ? ' open' : '');
    el.innerHTML = `<button class="sec-head">
        <span class="sec-title"></span>
        <span class="sec-sel"></span>
        <svg class="ic ic-chev sec-chev" aria-hidden="true"><use href="#i-chevron"/></svg>
      </button><div class="sec-body"></div>`;
    el.querySelector('.sec-title').textContent = title;
    const sel = el.querySelector('.sec-sel');
    if (selected.length) {
      // a count beside the name, the way a filter sheet usually reads
      sel.textContent = selected.length === 1 ? selected[0] : `(${selected.length})`;
      sel.classList.add('has');
    }
    el.querySelector('.sec-head').setAttribute('aria-expanded', String(openSections.has(key)));
    el.querySelector('.sec-head').onclick = () => {
      if (openSections.has(key)) openSections.delete(key); else openSections.add(key);
      el.classList.toggle('open');
      el.querySelector('.sec-head').setAttribute('aria-expanded', String(openSections.has(key)));
    };
    fill(el.querySelector('.sec-body'));
    body.append(el);
  }

  /* --- the short sections: every option fits, so none of them collapse --- */

  section('state', 'Reading', view.state === 'all' ? [] : [STATE_LABELS[view.state] ?? view.state], (box) => {
    const opts = document.createElement('div');
    opts.className = 'opts';
    for (const [key, label] of Object.entries(STATE_LABELS)) {
      opts.append(chip(label, facets.counts?.[key], view.state === key ? 'on' : '', () => {
        view.state = key; save(VIEW_KEY, view);
      }));
    }
    box.append(opts);
  });

  for (const [key, title, labels] of [['availability', 'Offline availability', AVAILABILITY_LABELS], ['collection', 'Collection', COLLECTION_LABELS]]) {
    section(key, title, view[key] ? [labels[view[key]]] : [], box => {
      const opts = document.createElement('div'); opts.className = 'opts';
      for (const [value, label] of Object.entries(labels)) opts.append(chip(label, null, (view[key] || '') === value ? 'on' : '', () => {
        view[key] = value; save(VIEW_KEY, view);
      }));
      box.append(opts);
    });
  }

  section('unrevealed', 'Unavailable placeholders', [view.showUnrevealed ? 'Shown' : 'Hidden'], box => {
    const opts = document.createElement('div'); opts.className = 'opts';
    opts.append(chip('Show unrevealed and empty placeholders', null, view.showUnrevealed ? 'on' : '', () => {
      view.showUnrevealed = view.showUnrevealed ? '' : '1'; save(VIEW_KEY, view);
    }));
    const help = document.createElement('p'); help.className = 'filter-hint';
    help.textContent = 'Unrevealed works and empty, untitled placeholders are hidden by default. Saved chapters and ordinary anonymous works stay visible.';
    box.append(opts, help);
  });

  section('status', 'Archive completion', view.complete ? [view.complete === '1' ? 'Complete' : 'WIP'] : [], (box) => {
    const opts = document.createElement('div');
    opts.className = 'opts';
    for (const [value, label] of [['', 'Any'], ['1', 'Complete'], ['0', 'Work in progress']]) {
      opts.append(chip(label, null, view.complete === value ? 'on' : '', () => {
        view.complete = value; save(VIEW_KEY, view);
      }));
    }
    box.append(opts);
  });

  const lengthLabel = WORD_PRESETS.find(([a, b]) => a === view.wordsMin && b === view.wordsMax);
  section('length', 'Length', view.wordsMin || view.wordsMax ? [lengthLabel?.[2] ?? 'custom'] : [], (box) => {
    const opts = document.createElement('div');
    opts.className = 'opts';
    for (const [min, max, label] of WORD_PRESETS) {
      const on = view.wordsMin === min && view.wordsMax === max ? 'on' : '';
      opts.append(chip(label, null, on, () => {
        view.wordsMin = min; view.wordsMax = max; save(VIEW_KEY, view);
      }));
    }
    box.append(opts);
  });

  section('chapters', 'Chapters',
    view.chaptersMin || view.chaptersMax
      ? [CHAPTER_PRESETS.find(([a, b]) => a === view.chaptersMin && b === view.chaptersMax)?.[2]
         ?? 'custom'] : [], (box) => {
    const opts = document.createElement('div');
    opts.className = 'opts';
    for (const [min, max, label] of CHAPTER_PRESETS) {
      const on = view.chaptersMin === min && view.chaptersMax === max ? 'on' : '';
      opts.append(chip(label, null, on, () => {
        view.chaptersMin = min; view.chaptersMax = max; save(VIEW_KEY, view);
      }));
    }
    box.append(opts);
  });

  /* What the archive calls Date Updated. Relative rather than a pair of dates:
     the question is almost always "anything new", and a date typed in once is
     wrong by the following week. */
  section('updated', 'Updated',
    view.updatedAfter ? [SINCE_PRESETS.find(([d]) => d && daysAgo(d) === view.updatedAfter)?.[1]
                         ?? `since ${view.updatedAfter}`] : [], (box) => {
    const opts = document.createElement('div');
    opts.className = 'opts';
    for (const [days, label] of SINCE_PRESETS) {
      const value = days ? daysAgo(days) : '';
      opts.append(chip(label, null, view.updatedAfter === value ? 'on' : '', () => {
        view.updatedAfter = value; save(VIEW_KEY, view);
      }));
    }
    box.append(opts);
  });

  /* A work in more than one fandom. Not something you can assemble out of the
     fandom chips: asking for two fandoms gives works in both, and what you
     wanted was works in either that are also in some second thing. */
  section('crossover', 'Crossovers',
    view.crossover ? [view.crossover === '1' ? 'Crossovers only' : 'No crossovers'] : [], (box) => {
    const opts = document.createElement('div');
    opts.className = 'opts';
    for (const [value, label] of [['', 'Any'], ['1', 'Crossovers only'], ['0', 'No crossovers']]) {
      opts.append(chip(label, null, view.crossover === value ? 'on' : '', () => {
        view.crossover = value; save(VIEW_KEY, view);
      }));
    }
    box.append(opts);
  });

  if (facets.tags?.language?.length > 1) {
    section('language', 'Language', view.language ? [languageName(view.language) ?? view.language] : [],
      (box) => {
      const opts = document.createElement('div');
      opts.className = 'opts';
      opts.append(chip('Any', null, view.language ? '' : 'on', () => {
        view.language = ''; save(VIEW_KEY, view);
      }));
      for (const l of facets.tags.language) {
        opts.append(chip(languageName(l.name) ?? l.name, l.n,
          view.language === l.name ? 'on' : '', () => {
            view.language = view.language === l.name ? '' : l.name;
            save(VIEW_KEY, view);
          }));
      }
      box.append(opts);
    });
  }

  if (facets.tags?.rating?.length) {
    section('rating', 'Rating', view.rating, (box) => {
      const opts = document.createElement('div');
      opts.className = 'opts';
      for (const r of facets.tags.rating) {
        opts.append(chip(r.name, r.n, view.rating.includes(r.name) ? 'on' : '', () => {
          view.rating = view.rating.includes(r.name)
            ? view.rating.filter((x) => x !== r.name) : [...view.rating, r.name];
          save(VIEW_KEY, view);
        }));
      }
      box.append(opts);
    });
  }

  /*
   * Authors, which could be applied but never chosen: tapping a name on a work
   * set the filter and the pill for it appeared, and the panel had no section
   * for it at all — so it could be removed and never added.
   */
  if (facets.tags?.author?.length) {
    section('author', 'Authors', view.author ?? [], (box) => {
      const items = facets.tags.author;
      const needle = (sectionSearch.author ?? '').toLowerCase();
      if (items.length > SHOW_AT_FIRST) {
        const find = document.createElement('input');
        find.type = 'search';
        find.className = 'sec-find';
        find.placeholder = 'Search authors…';
        find.value = sectionSearch.author ?? '';
        find.oninput = () => {
          sectionSearch.author = find.value;
          clearTimeout(find.timer);
          // asked of the database, not of the handful on screen
          find.timer = setTimeout(async () => {
            await searchFacet('author', find.value);
            const at = find.selectionStart;
            paint();
            const again = box.querySelector('.sec-find');
            if (again) { again.focus(); again.setSelectionRange(at, at); }
          }, 180);
        };
        box.append(find);
      }
      const opts = document.createElement('div');
      opts.className = 'opts';
      box.append(opts);

      let expanded = box.dataset.expanded === '1';
      function paint() {
        const typed = sectionSearch.author ?? '';
        const list_ = typed ? (facetMatches.get('author') ?? []) : items;
        const shown = expanded ? list_ : list_.slice(0, SHOW_AT_FIRST);
        opts.textContent = '';
        for (const a of shown) {
          opts.append(chip(a.name, a.n, (view.author ?? []).includes(a.name) ? 'on' : '', () => {
            const on = (view.author ?? []).includes(a.name);
            view.author = on ? view.author.filter((x) => x !== a.name)
                             : [...(view.author ?? []), a.name];
            save(VIEW_KEY, view);
          }));
        }
        if (list_.length > shown.length) {
          const more = document.createElement('button');
          more.className = 'show-more';
          more.textContent = `Show ${list_.length}`;
          more.onclick = () => { expanded = true; box.dataset.expanded = '1'; paint(); };
          opts.append(more);
        }
        /* Say what is not on the list rather than implying there is nothing
           more: 40 of 1,534 with a button reading "Show all 40" was a claim
           the panel was in no position to make. */
        const total = facets.authorTotal ?? 0;
        if (!typed && total > items.length) {
          const rest = document.createElement('p');
          rest.className = 'filter-hint';
          rest.textContent = `The ${fmt(items.length)} with the most works, of `
            + `${fmt(total)}. Search to find any of the others.`;
          opts.append(rest);
        }
        if (typed && !list_.length) {
          const none = document.createElement('p');
          none.className = 'filter-hint';
          none.textContent = 'No author matches that.';
          opts.append(none);
        }
      }
      paint();
    });
  }

  /* --- the long ones: searchable, and capped until asked otherwise --- */

  for (const [kind, title] of FILTER_SECTIONS) {
    const items = facets.tags?.[kind] ?? [];
    if (!items.length && kind !== 'relationship') continue;
    const chosen = [...view.include, ...view.exclude].filter(
      (t) => items.some((i) => i.name === t));
    if (kind === 'relationship' && view.otp) chosen.unshift('OTP');

    section(kind, title, chosen, (box) => {
      const needle = (sectionSearch[kind] ?? '').toLowerCase();
      const matching = needle
        ? items.filter((t) => t.name.toLowerCase().includes(needle))
        : items;

      if (items.length > SHOW_AT_FIRST) {
        const find = document.createElement('input');
        find.type = 'search';
        find.className = 'sec-find';
        find.placeholder = `Search ${title.toLowerCase()}…`;
        find.value = sectionSearch[kind] ?? '';
        // repaint just this section's chips; refetching facets on every
        // keystroke would be a request per letter for no new information
        find.oninput = () => {
          sectionSearch[kind] = find.value;
          clearTimeout(find.timer);
          /* Asked of the database. Sifting the forty on screen meant a tag
             outside the busiest forty simply could not be found. */
          find.timer = setTimeout(async () => {
            await searchFacet(kind, find.value);
            const at = find.selectionStart;
            paintChips();
            const again = box.querySelector('.sec-find');
            if (again) { again.focus(); again.setSelectionRange(at, at); }
          }, 180);
        };
        box.append(find);
      }

      // OTP is usable on its own, including when no relationship facets
      // remain or the selected relationship falls outside the top forty.
      if (kind === 'relationship') {
        const only = document.createElement('div');
        only.className = 'opts sec-toggle';
        const toggle = chip('OTP · One relationship only', null, view.otp ? 'on' : '', () => {
          view.otp = view.otp ? '' : '1';
          save(VIEW_KEY, view);
        });
        toggle.setAttribute('aria-describedby', 'otp-help');
        only.append(toggle);
        const help = document.createElement('p');
        help.id = 'otp-help';
        help.className = 'filter-hint';
        help.textContent = 'Only works with one relationship tag. Use on its own or choose a relationship below. '
          + 'AO3 merges synonymous tags; saved tags may not include that information.';
        box.append(only, help);
      }

      const opts = document.createElement('div');
      opts.className = 'opts';
      box.append(opts);

      let expanded = box.dataset.expanded === '1';
      function paintChips() {
        const typed = sectionSearch[kind] ?? '';
        const list = typed ? (facetMatches.get(kind) ?? []) : items;
        const shown = expanded ? list : list.slice(0, SHOW_AT_FIRST);
        opts.textContent = '';
        for (const t of shown) {
          const state = view.include.includes(t.name) ? 'in'
            : view.exclude.includes(t.name) ? 'out' : '';
          opts.append(chip(t.name, t.n, state, () => cycleTag(t.name)));
        }
        if (list.length > shown.length) {
          const more = document.createElement('button');
          more.className = 'show-more';
          more.textContent = `Show ${list.length}`;
          more.onclick = () => { expanded = true; box.dataset.expanded = '1'; paintChips(); };
          opts.append(more);
        }
        if (!typed && items.length >= FACET_CAP) {
          const rest = document.createElement('p');
          rest.className = 'filter-hint';
          rest.textContent = 'The most used. Search to find any of the others.';
          opts.append(rest);
        }
        if (!list.length) {
          const none = document.createElement('p');
          none.className = 'filter-hint';
          none.textContent = 'Nothing matches that.';
          opts.append(none);
        }
      }
      paintChips();
      // keep matching visible when the search box is repainted above
      if (needle) box.querySelector('.sec-find')?.setAttribute('value', needle);
    });
  }

  const hint = document.createElement('p');
  hint.className = 'filter-hint';
  hint.textContent = 'Tap once to require a tag, again to exclude it, again to clear.';
  body.append(hint);
}

/** Re-count and repaint after any filter change, keeping the panel open. */
let filterPanelRequest = 0;
async function refreshAfterFilterChange() {
  const request = ++filterPanelRequest;
  const params = filterParams({ limit: '1', offset: '0' });
  try {
    const { total } = await api(`/api/works?${params}`);
    if (request !== filterPanelRequest) return;
    $('#apply-filters').textContent = total
      ? `Apply · ${fmt(total)}` : 'Nothing matches';
    $('#apply-filters').disabled = !total;
  } catch { /* the count is a nicety, not a requirement */ }
  if (request === filterPanelRequest) await buildFilterPanelKeepingScroll(request);
}

let panelScroll = 0;
async function buildFilterPanelKeepingScroll(request) {
  panelScroll = $('#filter-body').scrollTop;
  await buildFilterPanel(request);
  if (request !== filterPanelRequest) return;
  $('#filter-body').scrollTop = panelScroll;
}

/** The filters currently in force, each removable in one tap. */
function paintActiveFilters() {
  paintCollections();
  $('#availability').value = view.availability || '';
  const box = $('#active');
  box.textContent = '';
  const badge = $('#filter-count');
  const n = activeCount();
  badge.hidden = !n;
  badge.textContent = n;

  const pill = (label, cls, remove) => {
    const b = document.createElement('button');
    b.className = `active-pill ${cls}`;
    b.innerHTML = '<span class="l"></span><span class="x">×</span>';
    b.querySelector('.l').textContent = label;
    b.onclick = () => { remove(); save(VIEW_KEY, view); paintActiveFilters(); loadMore(true); };
    box.append(b);
  };

  /* The label the panel uses, not the key it is stored under: the pill said
     "known" while the section that set it said "Not downloaded", so the two
     screens named the same filter differently. */
  if (view.state !== 'all' && !saidByTab('state')) {
    pill(STATE_LABELS[view.state] ?? view.state, 'state', () => { view.state = 'all'; });
  }
  if (view.collectionName) pill(view.collectionName, 'in', () => { view.collectionName = ''; view.members = null; });
  if (view.jobScope) pill(view.jobScope.label, 'in', () => { view.jobScope = null; });
  if (view.showUnrevealed) pill('Including unavailable placeholders', 'in', () => { view.showUnrevealed = ''; });
  if (view.availability) pill(AVAILABILITY_LABELS[view.availability], 'state', () => { view.availability = ''; });
  if (view.collection && !saidByTab('collection')) pill(COLLECTION_LABELS[view.collection], 'state', () => { view.collection = ''; });
  for (const t of view.include) pill(t, 'in', () => { view.include = view.include.filter((x) => x !== t); });
  for (const t of view.exclude) pill(`not ${t}`, 'out', () => { view.exclude = view.exclude.filter((x) => x !== t); });
  for (const r of view.rating) pill(r, 'in', () => { view.rating = view.rating.filter((x) => x !== r); });
  for (const a of view.author ?? []) {
    pill(`by ${a}`, 'in', () => { view.author = view.author.filter((x) => x !== a); });
  }
  /* The other half of looking at a person. Without a pill of its own, going
     from their works to their bookmarks removed one from the row and dropped
     the count by one — the same screen, narrowed just as much, saying it was
     narrowed less, and the page moving under the reader as the row reflowed. */
  if (view.bookmarkedBy) {
    pill(`in ${view.bookmarkedBy}'s bookmarks`, 'in', () => {
      view.bookmarkedBy = '';
      currentAuthor = null;
    });
  }
  if (view.otp) pill('OTP · One relationship only', 'in', () => { view.otp = ''; });
  if (view.crossover) {
    pill(view.crossover === '1' ? 'crossovers' : 'no crossovers', 'in', () => { view.crossover = ''; });
  }
  if (view.updatedAfter) pill(`updated since ${view.updatedAfter}`, 'in', () => { view.updatedAfter = ''; });
  if (view.updatedBefore) pill(`updated before ${view.updatedBefore}`, 'in', () => { view.updatedBefore = ''; });
  if (view.language) pill(languageName(view.language) ?? view.language, 'in', () => { view.language = ''; });
  if (view.chaptersMin || view.chaptersMax) {
    const label = CHAPTER_PRESETS.find(([a, b]) => a === view.chaptersMin && b === view.chaptersMax)?.[2];
    pill(label ? `${label} chapters` : 'chapters', 'in', () => {
      view.chaptersMin = ''; view.chaptersMax = '';
    });
  }
  if (view.complete) pill(view.complete === '1' ? 'complete' : 'WIP', 'in', () => { view.complete = ''; });
  if (view.wordsMin || view.wordsMax) {
    const label = view.wordsMin && view.wordsMax ? `${fmt(view.wordsMin)}–${fmt(view.wordsMax)} words`
      : view.wordsMin ? `over ${fmt(view.wordsMin)}` : `under ${fmt(view.wordsMax)}`;
    pill(label, 'in', () => { view.wordsMin = ''; view.wordsMax = ''; });
  }
}

let filterSheetView = '';
function applyLibraryFilters() {
  save(VIEW_KEY, view);
  paintActiveFilters();
  loadMore(true);
  refillPreviewCollection();
  filterSheetView = JSON.stringify(view);
}

$('#open-filters').onclick = async () => {
  filterSheetView = JSON.stringify(view);
  $('#filter-body').dataset.painted = '';
  openSheet($('#filters'));
  await refreshAfterFilterChange();
};
$('#apply-filters').onclick = () => {
  applyLibraryFilters();
  closeSheet($('#filters'));
};
// Choices are saved as they are made. Every dismissal must display that saved
// selection, including Close, Back, a backdrop tap and a swipe down.
$('#filters').addEventListener('close', () => {
  ++filterPanelRequest;
  if (filterSheetView !== JSON.stringify(view)) applyLibraryFilters();
});
$('#clear-filters').onclick = async () => {
  /* Every filter the panel can set. Miss one and Clear leaves it on, with the
     count in the header disagreeing with the list underneath it. */
  Object.assign(view, {
    state: 'all', availability: '', collection: '', include: [], exclude: [], rating: [], author: [], bookmarkedBy: '',
    complete: '', language: '', wordsMin: '', wordsMax: '',
    chaptersMin: '', chaptersMax: '', updatedAfter: '', updatedBefore: '', crossover: '', otp: '', jobScope: null, members: null, collectionName: '', showUnrevealed: '',
  });
  currentAuthor = null;
  for (const key of Object.keys(sectionSearch)) delete sectionSearch[key];
  facetMatches.clear();
  ++facetSearchAt;
  applyLibraryFilters();
  await refreshAfterFilterChange();
};

/* ------------------------------------------------------------------ rails */

/**
 * Say when a shelf has more on it.
 *
 * A row that hides its scrollbar and ends flush with the screen edge looks
 * like a row that ends. The fade is only ever applied on a side that actually
 * continues — a permanent one would dim the last card of a shelf that fits,
 * announcing content that is not there.
 */
function markOverflow(rail) {
  const more = rail.scrollWidth - rail.clientWidth;
  if (more <= 4) { rail.dataset.overflow = 'none'; return; }
  const atStart = rail.scrollLeft <= 4;
  const atEnd = rail.scrollLeft >= more - 4;
  rail.dataset.overflow = atStart ? 'end' : atEnd ? 'start' : 'both';
}

/** Watch every rail on screen, and any that appear later. */
function watchRails(root = document) {
  for (const rail of root.querySelectorAll?.('.rail') ?? []) {
    if (!rail.dataset.watched) {
      rail.dataset.watched = '1';
      rail.addEventListener('scroll', () => markOverflow(rail), { passive: true });
    }
    /* Re-measured every time, not only when first seen: a rail is watched the
       moment it exists, which is before its cards are in it. Measuring once
       would decide an empty rail has nothing more on it and never look again. */
    markOverflow(rail);
  }
}

/* Shelves are built after their data arrives, so watching once at startup
   would miss all of them. */
new MutationObserver(() => watchRails()).observe(document.body, { childList: true, subtree: true });
addEventListener('resize', () => onScreenResized(), { passive: true });

/* --------------------------------------------------------------- settings */

/**
 * One place for the things that are not reading.
 *
 * The account button used to live inside the reading-settings dialog, between
 * line spacing and text alignment, which is not where anybody would look for
 * it. Backing up had no home at all — the library is a single file assembled
 * over months and there was no way to get a copy of it off the phone.
 */
/* Asked of the shell rather than written down here: a constant in the page is
   a fourth place to remember, and it drifted five releases behind. */
/**
 * Which version this is, read from a file the build writes.
 *
 * It was asked of the package metadata first, and the package reported 0.1
 * however it was stamped — through a manifest attribute, through aapt2's
 * --version-name, through a generated manifest. This is a file with a version
 * in it, written from the tag on every build, and nothing can override it.
 */
let VERSION = 'development build';
fetch('/version.txt')
  .then((r) => (r.ok ? r.text() : null))
  .then((v) => { if (v?.trim()) VERSION = `v${v.trim()}`; })
  .catch(() => {});

/**
 * A tick where something commits — and nowhere else.
 *
 * Haptics reinforce a commitment that is already visible; they are not the
 * feedback. A buzz over a screen that did not move still feels wrong, so this
 * is used only where the interface has already moved: a page that turned, a
 * page that refused to, a sheet pushed away, a filter applied.
 */
function tick(kind = 'tick') {
  if (prefs.haptics === false) return;
  haptic(kind);
}

/**
 * What was deleted on purpose, and the way to take it back.
 *
 * Deleting is the one thing in this app that pressing again does not undo, so
 * there has to be somewhere it is written down. Allowing a work again does
 * not bring it back — the text is gone — it only drops the refusal, so the
 * next walk that names it may fetch it afresh.
 */
function buildRemoved() {
  const box = $('#removed-list');
  if (!box) return;
  box.textContent = '';

  let rows = [];
  if (nativeStatus().hasDatabase) {
    try {
      const out = JSON.parse(window.ArchiveNative.query(
        'SELECT work_id, title, at FROM deleted ORDER BY at DESC LIMIT 200',
        JSON.stringify([])));
      rows = out.rows ?? [];
    } catch { rows = []; }
  }

  if (!rows.length) {
    const none = document.createElement('p');
    none.className = 'setting-note';
    none.textContent = 'Nothing deleted.';
    box.append(none);
    return;
  }

  for (const row of rows) {
    const line = document.createElement('div');
    line.className = 'removed-row';
    const what = document.createElement('span');
    what.className = 'removed-what';
    what.textContent = row.title || `Work ${row.work_id}`;
    const back = document.createElement('button');
    back.className = 'linkish';
    back.textContent = 'Allow again';
    back.onclick = async () => {
      back.disabled = true;
      try {
        await allowAgain(String(row.work_id));
        toast(`“${row.title || row.work_id}” can be fetched again`);
        buildRemoved();
      } catch (e) {
        back.disabled = false;
        toast(e.message);
      }
    };
    line.append(what, back);
    box.append(line);
  }
}

/** Authors whose work is not fetched and not shown, and the way back. */
function buildBlocked() {
  const box = $('#blocked-list');
  if (!box) return;
  box.textContent = '';
  const names = [...blockedNames()].sort((a, b) => a.localeCompare(b));

  if (!names.length) {
    const none = document.createElement('p');
    none.className = 'setting-note';
    none.textContent = 'Nobody blocked.';
    box.append(none);
    return;
  }

  for (const name of names) {
    const line = document.createElement('div');
    line.className = 'removed-row';
    const who = document.createElement('span');
    who.className = 'removed-what';
    who.textContent = name;
    const back = document.createElement('button');
    back.className = 'linkish';
    back.textContent = 'Unblock';
    back.onclick = async () => {
      back.disabled = true;
      try {
        await unblockAuthor(name);
        forgetBlocked();
        /* What is theirs is shown again. Nothing is fetched by this — a work
           deleted when they were blocked stays deleted, and its tombstone is
           what says so. */
        toast(`${name} is no longer blocked`);
        buildBlocked();
        await refresh({ works: true, force: true });
      } catch (e) {
        back.disabled = false;
        toast(e.message);
      }
    };
    line.append(who, back);
    box.append(line);
  }
}

async function buildSettings() {
  buildBlocked();
  buildRemoved();
  const facts = $('#library-facts');
  facts.textContent = '';
  const add = (term, value) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = term;
    dd.textContent = value;
    facts.append(dt, dd);
  };

  try {
    const home = await api('/api/home?part=stats');
    const s = home.stats ?? {};
    $('#library-summary').textContent = `${fmt(s.works ?? 0)} works on this device`;
    add('Works', fmt(s.works ?? 0));
    add('Words', fmt(s.words ?? 0));
    add('Finished', fmt(s.finished ?? 0));
    add('Words read', fmt(s.wordsRead ?? 0));
  } catch (e) {
    add('Library', `could not be read: ${e.message}`);
  }

  const bytes = databaseSize();
  /* A young library is not 0.00 GB. */
  if (bytes) {
    const gb = bytes / 1024 / 1024 / 1024;
    add('Backup size', gb >= 1
      ? `${gb.toFixed(2)} GB`
      : `${Math.max(1, Math.round(bytes / 1024 / 1024))} MB`);
  }

  const haptics = $('#haptics');
  haptics.checked = prefs.haptics !== false;
  haptics.onchange = () => {
    prefs.haptics = haptics.checked;
    save(PREFS_KEY, prefs);
    if (haptics.checked) tick('commit');    // show what was just turned on
  };

  const proxy = $('#imgur-proxy');
  proxy.checked = prefs.imgurProxy !== false;
  proxy.onchange = () => { prefs.imgurProxy = proxy.checked; save(PREFS_KEY, prefs); };

  paintReadingControls();
  paintActivityBadge();
  const backup = load('archive.backup', {});
  if (backup.at) {
    $('#backup-state').hidden = false;
    $('#backup-state').textContent = `Last backed up ${new Date(backup.at).toLocaleString()}`;
  }
  $('#version').textContent = `Fan Folio ${VERSION}`;
  paintAccount();
}

/** What the app is doing, and what it has done. */
function buildActivity() {
  paintJobs();
  paintStubs();
  scheduleAutoDownloads();
  paintSyncButtons();
}


/**
 * Works read off somebody's index and never fetched.
 *
 * These cost nothing to know about — a listing names a hundred works in one
 * request — and after an import they are most of what a library holds. They
 * were only reachable by opening each author in turn, which is a lot of taps
 * to say something simple.
 */
const STUBS_JOB = { author: 'Your library', part: 'not downloaded' };

/* What this job used to be called. A queue record is written down and read
   back weeks later, and a job is identified by the two words it is named
   with — so renaming it silently turned every saved record into one nothing
   could act on: Ask for this again would fall through to the author path and
   look for a person called Your library. */
const STUBS_PARTS = new Set([STUBS_JOB.part, 'described but not held']);
const isStubsJob = (job) => job.author === STUBS_JOB.author && STUBS_PARTS.has(job.part);

/* Newest first, because a run this long will not finish in one sitting and
   the recent ones are the likelier want. Capped, because a queue is a list in
   memory and a library can name more works than anyone will sit through —
   pressing the button again picks up whatever the cap left behind. */
const STUBS_AT_ONCE = 2000;

function stubIds(limit = STUBS_AT_ONCE) {
  if (!nativeStatus().hasDatabase) return [];
  try {
    const out = JSON.parse(window.ArchiveNative.query(
      `SELECT work_id FROM works w WHERE ${shown('1=1')}
        AND NOT EXISTS (SELECT 1 FROM chapters c WHERE c.work_id = w.work_id)
        ORDER BY COALESCE(updated, published) DESC, work_id DESC LIMIT ${Number(limit) || STUBS_AT_ONCE}`,
      JSON.stringify([])));
    return (out.rows ?? []).map((r) => String(r.work_id));
  } catch {
    return [];
  }
}

/** How many there are altogether, which is not always how many can be queued. */
function stubTotal() {
  if (!nativeStatus().hasDatabase) return 0;
  try {
    const out = JSON.parse(window.ArchiveNative.query(
      `SELECT count(*) AS n FROM works w WHERE ${shown('1=1')}
        AND NOT EXISTS (SELECT 1 FROM chapters c WHERE c.work_id = w.work_id)`, JSON.stringify([])));
    return Number(out.rows?.[0]?.n ?? 0);
  } catch {
    return 0;
  }
}

function paintStubs() {
  const note = $('#stub-count');
  const button = $('#fetch-stubs');
  const toggle = $('#auto-download-known');
  toggle.checked = autoDownloads.state().enabled;
  toggle.disabled = !isNative;
  if (!note || !button) return;
  if (!isNative) {
    note.textContent = 'Only in the app.';
    button.hidden = true;
    return;
  }
  const total = stubTotal();
  button.hidden = total === 0;
  /* Half a minute between requests is the whole cost of this, so it is said in
     hours rather than left to be discovered. */
  const hours = Math.round((total * 28) / 3600);
  note.textContent = total
    ? `${fmt(total)} work${total === 1 ? '' : 's'} the library knows about but has not `
      + `downloaded — about ${hours} hour${hours === 1 ? '' : 's'} of asking, newest first.`
      + (total > STUBS_AT_ONCE ? ` ${fmt(STUBS_AT_ONCE)} at a time.` : '')
    : 'Everything the library knows about has been downloaded.';
  button.textContent = total > STUBS_AT_ONCE
    ? `Download the next ${fmt(STUBS_AT_ONCE)}` : 'Download them all';
  button.onclick = () => {
    if (!signedIn()) { showAccountForDownloads(); return; }
    // read again rather than reusing the painted list: some may have arrived
    const queued = stubIds();
    if (!queued.length) { paintStubs(); return; }
    jobs.add({ ...STUBS_JOB, workIds: queued });
    toast(`Queued ${fmt(queued.length)} works`);
    paintJobs();
  };
}

$('#auto-download-known').onchange = (event) => {
  if (event.target.checked && !signedIn()) {
    event.target.checked = false;
    showAccountForDownloads();
    return;
  }
  autoDownloads.setEnabled(event.target.checked);
  paintStubs();
  paintJobs();
};

$('#open-settings').onclick = () => { go('settings'); buildSettings(); };
$('#nav-settings').onclick = () => { go('settings'); buildSettings(); };
for (const button of $$('[data-settings-page]')) button.onclick = () => {
  go(`settings-${button.dataset.settingsPage}`); buildSettings();
};
for (const button of $$('[data-settings-home]')) button.onclick = () => {
  const { popped } = stack.up(here(), { route: 'settings', params: {} });
  if (popped) renderPlace(popped, 'back'); else show('settings', 'back');
  buildSettings();
};
for (const input of $$('[data-reading-pref]')) input.oninput = () => {
  const key = input.dataset.readingPref;
  prefs[key] = input.type === 'range' ? Number(input.value) : input.value;
  if (key === 'bg' || key === 'fg') prefs.theme = 'custom';
  applyPrefs();
};

/* Settings keeps a shortcut to the same Downloads destination. */
$('#open-activity').onclick = () => { go('activity'); buildActivity(); };
function openReadingSettings() {
  const dialog = $('#typography');
  dialog.classList.toggle('from-reader', showing() === 'reader');
  openSheet(dialog);
  dialog.scrollTop = 0;
}
$('#open-typo').onclick = openReadingSettings;
$('#reader-type').onclick = openReadingSettings;
$('#reader-archive').onclick = () => { closeSheet($('#reader-menu')); $('#on-archive').click(); };

/* The setup screen has its own import button; this is the same action reached
   from a library that already exists, so it warns rather than simply doing it. */
$('#import-replace').onclick = () => {
  if (!isNative) { toast('Import is only available in the app'); return; }
  importDatabase();
};

if (isNative && window.ArchiveNative.rebuildChapterSearch) {
  $('#chapter-search-repair').hidden = false;
  $('#rebuild-chapter-search').onclick = () => {
    if (readingEpubs || jobs.list().some(j => ['queued', 'listing', 'running', 'pausing'].includes(j.state))) {
      toast('Finish importing books and pause downloads before rebuilding search.');
      return;
    }
    window.ArchiveNative.rebuildChapterSearch();
  };
}

$('#import-epubs').onclick = () => {
  if (!isNative) { toast('Bringing in books needs the app'); return; }
  if (readingEpubs) { goToTab('activity'); return; }
  try { pickEpubs(); } catch (e) { toast(e.message); }
};

/* The shell calls back once the picker has closed, with how many were
   chosen — the reading itself happens here, where the parser is. */
window.__epubsPicked = (count) => { bringInEpubs(Number(count) || 0); };

$('#backup').onclick = () => {
  const state = $('#backup-state');
  if (!exportDatabase()) { toast('Backing up needs the app'); return; }
  state.hidden = false;
  state.textContent = 'Choose where to put it…';
  $('#backup').classList.add('is-busy');
};

/* The shell tells the page how the copy went; it cannot report from inside the
   file picker, and a backup that silently did nothing is worse than none. */
/* The shell could find nothing able to open a web link, which on a phone with
   a browser means it was not allowed to look. */
window.__noBrowser = () => toast('No browser available to open the archive');

function endBackupPicker(message) {
  $('#backup').classList.remove('is-busy');
  const state = $('#backup-state');
  const previous = load('archive.backup', {}).at;
  state.hidden = false;
  state.textContent = previous ? message + ' Last backed up ' + new Date(previous).toLocaleString() : message;
}
window.__backupCancelled = () => endBackupPicker('Backup cancelled.');
window.__pickerUnavailable = (saving) => {
  const message = 'Android could not open the file picker.';
  if (saving) endBackupPicker(message);
  else toast(message);
};
window.__backupDone = () => {
  save('archive.backup', { at: Date.now() });
  $('#backup').classList.remove('is-busy');
  const state = $('#backup-state');
  state.hidden = false;
  state.textContent = 'Backed up. Keep it somewhere that is not this phone.';
  toast('Library backed up');
};

window.__backupFailed = () => {
  $('#backup').classList.remove('is-busy');
  const state = $('#backup-state');
  state.hidden = false;
  state.textContent = 'That did not save. There may not be room for it.';
};

/**
 * What can be done to a work on the archive itself.
 *
 * These leave the phone: kudos are permanent, a comment notifies the author,
 * and a bookmark appears on a public profile unless it is marked private. So
 * each one says what it is about to do, and the two that take text ask before
 * sending rather than firing on a tap.
 */
/**
 * Leave kudos, and say what happened.
 *
 * Shared, because kudos belong wherever the reader is when they decide a work
 * deserves them — which is usually somewhere in the middle of it, not back on
 * a page they left an hour ago.
 */
async function giveKudos(workId, button) {
  if (!workId) return;
  button?.classList.add('is-busy');
  try {
    const out = await leaveKudos(workId);
    if (button) button.disabled = true;
    tick('commit');
    toast(out.already ? 'You had already left kudos' : 'Kudos left');
  } catch (e) {
    toast(e.message);
  } finally {
    button?.classList.remove('is-busy');
  }
}

function archiveActions(w) {
  const row = document.createElement('div');
  row.className = 'actions archive-actions';

  const kudos = document.createElement('button');
  const already = Boolean(w.kudos_given);
  kudos.className = 'archive-act';
  kudos.disabled = already;
  kudos.append(icon('star', 'ic ic-inline'), document.createTextNode(already ? 'Kudos left' : 'Kudos'));
  kudos.onclick = async () => {
    await giveKudos(w.work_id, kudos);
    if (kudos.disabled) {
      kudos.textContent = '';
      kudos.append(icon('star', 'ic ic-inline'), document.createTextNode('Kudos left'));
    }
  };

  const bookmark = document.createElement('button');
  bookmark.className = 'archive-act';
  /*
   * Bookmarked is a state, and it was behaving as an instruction.
   *
   * The label changed to say the work was already bookmarked, and pressing it
   * opened the same empty form and posted it down the same make-a-bookmark
   * route — so a word describing how things are was wired to an action that
   * assumed they were not. What the archive did with a second new bookmark for
   * the same work was anybody's guess.
   *
   * Making one is done here. Changing one is done on the archive, which is
   * where the notes and tags being edited actually live.
   */
  const bookmarked = Boolean(w.in_bookmarks);
  bookmark.append(icon('bookmark', 'ic ic-inline'),
    document.createTextNode(bookmarked ? 'Bookmarked · edit' : 'Bookmark'));
  bookmark.title = bookmarked
    ? 'Already bookmarked. Opens the archive, where the bookmark can be changed.'
    : 'Bookmark this on the archive';
  bookmark.onclick = () => {
    if (bookmarked) { openOnArchive(String(w.work_id)); return; }
    $('#bm-notes').value = '';
    $('#bm-tags').value = '';
    $('#bm-private').checked = false;
    $('#bm-rec').checked = false;
    $('#bm-status').hidden = true;
    bookmarkTarget = w;
    openSheet($('#bookmark-dialog'));
  };

  const comment = document.createElement('button');
  comment.className = 'archive-act';
  comment.append(icon('comment', 'ic ic-inline'), document.createTextNode('Comment'));
  comment.onclick = () => {
    $('#cm-text').value = '';
    $('#cm-status').hidden = true;
    commentTarget = w;
    openSheet($('#comment-dialog'));
  };

  /**
   * Fetch this work again.
   *
   * Some works came in from EPUBs and carry the exporter's marks rather than
   * the archive's — a table of contents counted as a first chapter, an empty
   * last one. Repairing that in the database means guessing at what the
   * archive meant; asking the archive is not a guess.
   *
   * Safe by construction: a replaced chapter is archived before the new one
   * lands, so the copy on screen now is still readable afterwards.
   */
  const refetch = document.createElement('button');
  refetch.className = 'archive-act';
  refetch.append(icon('external', 'ic ic-inline'), document.createTextNode('Fetch again'));
  refetch.onclick = async () => {
    refetch.classList.add('is-busy');
    toast('Fetching from the archive…');
    try {
      const before = w.chapters?.length ?? 0;
      const out = await addWork(String(w.work_id));
      tick('commit');
      /* An author who consolidates forty-four chapters into one has not
         deleted anything, but the shape of the work changes under the reader
         and the place they had kept stops meaning what it did. Said plainly,
         with where the old copy went. */
      toast(before && out.chapters !== before
        ? `Now ${out.chapters} chapter${out.chapters === 1 ? '' : 's'}, was ${before}. `
          + 'The earlier copy is under Earlier versions.'
        : `Updated “${out.title}” — ${out.chapters} chapters`);
      openWork(w.work_id);
    } catch (e) {
      toast(e.message);
    } finally {
      refetch.classList.remove('is-busy');
    }
  };

  const onArchive = document.createElement('button');
  onArchive.className = 'archive-act';
  onArchive.append(icon('external', 'ic ic-inline'), document.createTextNode('On the archive'));
  onArchive.onclick = () => openOnArchive(`/works/${w.work_id}`);

  /* Only when there is something to look at. A control offering nothing is a
     control that teaches you to ignore it. */
  /*
   * Two rows, because these are not peers.
   *
   * Leaving kudos, bookmarking and commenting are things done because of the
   * work. Opening it on the archive, fetching it again and looking at older
   * copies are upkeep — done because of the app. Six buttons of equal weight
   * made Fetch again, which is a repair, look like as ordinary a thing to do
   * as leaving kudos.
   */
  row.append(kudos, bookmark, comment);

  /*
   * Getting rid of it.
   *
   * Upkeep rather than a peer of leaving kudos, and marked as the one thing
   * here that cannot be undone by pressing it again. A library that can only
   * grow is not a library somebody tidies; it is one they eventually abandon.
   */
  const remove = document.createElement('button');
  remove.className = 'archive-act archive-danger';
  remove.append(icon('trash', 'ic ic-inline'), document.createTextNode('Delete'));
  remove.onclick = () => askToDelete(w);

  const upkeep = document.createElement('div');
  upkeep.className = 'actions archive-upkeep';
  /* Earlier versions are about the copy that is kept, like fetching it again
     and deleting it, so they sit with those rather than beside Read. */
  upkeep.append(onArchive, refetch, earlierVersionsButton(w), remove);


  const both = document.createDocumentFragment();
  both.append(row, upkeep);
  return both;
}

function earlierVersionsButton(w) {
  const button = document.createElement('button');
  button.className = 'archive-act';
  button.append(icon('chapters', 'ic ic-inline'), document.createTextNode(`Earlier versions (${Number(w.versions) || 0})`));
  button.onclick = () => showVersions(w.work_id);
  return button;
}

/**
 * Deleting is asked about, once, naming what will go.
 *
 * Everything else on this screen can be pressed again to undo it. This
 * cannot: the text is gone and getting it back means asking the archive for
 * it again, which for a work that has since been taken down means never. So
 * it says what it is about to remove, in the terms somebody would miss it in
 * — a title and a length, not a work id.
 */
let deleteTarget = null;

function askToDelete(w) {
  deleteTarget = w;
  const words = Number(w.words) || 0;
  $('#del-what').textContent = `“${w.title ?? 'Untitled'}”`
    + (words ? `, ${fmt(words)} words` : '')
    + (w.chapters?.length ? ` in ${fmt(w.chapters.length)} chapter${w.chapters.length === 1 ? '' : 's'}` : '');
  openSheet($('#delete-dialog'));
}

$('#del-go').onclick = async () => {
  const w = deleteTarget;
  if (!w) return;
  const button = $('#del-go');
  button.classList.add('is-busy');
  try {
    await deleteWork(String(w.work_id));
    folio.forget(w.work_id);
    closeSheet($('#delete-dialog'));
    deleteTarget = null;
    currentWork = null;
    toast(`Deleted “${w.title ?? 'that work'}”`);
    tick('commit');
    await refresh({ works: true, force: true });
    /* Back to wherever the work was opened from. Staying on the page of a
       work that no longer exists is the app insisting on a place that is not
       there any more. */
    if (!goBack()) goToTab('library');
  } catch (e) {
    toast(e.message);
  } finally {
    button.classList.remove('is-busy');
  }
};

let bookmarkTarget = null;
let commentTarget = null;

/** Report into the sheet that asked, rather than over the screen behind it. */
function sheetStatus(id, message, ok) {
  const el = $(id);
  el.hidden = false;
  el.className = `addwork-status ${ok ? 'ok' : 'bad'}`;
  el.textContent = message;
}

$('#bm-go').onclick = async () => {
  if (!bookmarkTarget) return;
  const button = $('#bm-go');
  button.disabled = true;
  sheetStatus('#bm-status', 'Sending…', true);
  try {
    await bookmarkWork(bookmarkTarget.work_id, {
      notes: $('#bm-notes').value.trim(),
      tags: $('#bm-tags').value.trim(),
      isPrivate: $('#bm-private').checked,
      rec: $('#bm-rec').checked,
    });
    sheetStatus('#bm-status', 'Bookmarked on the archive', true);
    tick('commit');
    setTimeout(() => { closeSheet($('#bookmark-dialog')); openWork(bookmarkTarget.work_id); }, 800);
  } catch (e) {
    sheetStatus('#bm-status', e.message, false);
  } finally {
    button.disabled = false;
  }
};

$('#cm-go').onclick = async () => {
  if (!commentTarget) return;
  const button = $('#cm-go');
  button.disabled = true;
  sheetStatus('#cm-status', 'Posting…', true);
  try {
    await commentOnWork(commentTarget.work_id, $('#cm-text').value);
    sheetStatus('#cm-status', 'Posted', true);
    tick('commit');
    setTimeout(() => closeSheet($('#comment-dialog')), 800);
  } catch (e) {
    sheetStatus('#cm-status', e.message, false);
  } finally {
    button.disabled = false;
  }
};

/* ---------------------------------------------------------------- versions */

/**
 * Earlier copies of a chapter, and a way to read one.
 *
 * Authors revise, rewrite and occasionally delete. Every chapter replaced
 * since versioning went in has been kept, and none of it was reachable — which
 * makes keeping it a gesture rather than a feature. These are not on the
 * archive any more: this is the only place they exist.
 */
let viewingArchive = false;

async function showVersions(workId) {
  const list = $('#versions-list');
  list.replaceChildren(skeleton('line', 'line', 'line'));
  openSheet($('#versions-dialog'));

  let versions;
  try {
    ({ versions } = await api(`/api/works/${workId}/versions`));
  } catch (e) {
    list.replaceChildren(failure(e.message, () => showVersions(workId)));
    return;
  }

  list.textContent = '';
  if (!versions.length) {
    const none = document.createElement('p');
    none.className = 'empty';
    none.textContent = 'Nothing has changed since this work was first kept.';
    list.append(none);
    return;
  }

  /* Grouped by when they were archived: an author who rewrites a work changes
     forty chapters in one afternoon, and forty separate rows say less about
     what happened than one date with forty chapters under it. */
  const byDate = new Map();
  for (const v of versions) {
    const day = String(v.archived_at ?? '').slice(0, 10);
    if (!byDate.has(day)) byDate.set(day, []);
    byDate.get(day).push(v);
  }

  for (const [day, group] of byDate) {
    const head = document.createElement('h3');
    head.className = 'group';
    head.textContent = `${dateLabel(day)} · ${group.length} chapter${group.length === 1 ? '' : 's'}`;
    list.append(head);

    for (const v of group) {
      const row = document.createElement('button');
      row.className = 'version-row';
      row.innerHTML = '<span class="num"></span><span class="name"></span><span class="len"></span>';
      row.querySelector('.num').textContent = v.number;
      row.querySelector('.name').textContent = v.title || `Chapter ${v.number}`;
      row.querySelector('.len').textContent = v.reason === 'removed'
        ? 'removed' : `${fmt(v.words)}w`;
      row.onclick = () => { closeSheet($('#versions-dialog')); openVersion(workId, v.id); };
      list.append(row);
    }
  }
}

const dateLabel = (day) => {
  if (!day) return 'at some point';
  const d = new Date(`${day}T00:00:00`);
  return Number.isNaN(d.valueOf()) ? day
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
};

/**
 * What a chapter is called, once its number has been taken out of it.
 *
 * AO3's chapter heading carries both: "Chapter 4" on its own when the author
 * named nothing, "Chapter 4: The Wedding" when they did, and — because some
 * authors write the number into the name as well — "Chapter 4: Chapter 4,
 * Part 1". The number is already on screen wherever this is used.
 */
function chapterName(title, number) {
  if (!title) return '';
  const rest = String(title)
    .replace(new RegExp(`^\\s*chapter\\s*${number}\\s*[:.\u2013\u2014-]?\\s*`, 'i'), '');
  return rest.trim();
}

/**
 * Read an archived chapter.
 *
 * Deliberately a dead end: it does not move the reader's place, and the page
 * turns are disabled, because the chapters either side of this one are the
 * current text and stepping from an old copy into a new one without noticing
 * would be worse than not offering it at all.
 */
async function openVersion(workId, versionId) {
  capturePlace();
  folio.reader.stop();
  chapterLoading = true;
  $('#chapter-ending').hidden = true;
  $('#archive-banner').hidden = true;
  const token = ++pending;
  go('reader');
  $('#workskin').replaceChildren(skeleton('line', 'line', 'line', 'line'));
  $('#reader-head').hidden = true;

  let v; let work;
  try {
    [v, work] = await Promise.all([api(`/api/works/${workId}/versions/${versionId}`), api(`/api/works/${workId}`)]);
  } catch (e) {
    if (token === pending) $('#workskin').replaceChildren(failure(e.message, () => {}));
    return;
  }
  if (token !== pending) return;

  clearTimeout(posTimer);
  currentWork = work;
  paintSearchPlaceholder();
  viewingArchive = true;
  /* An old copy of the text: an offset into it does not point at the same
     words in the copy you have now, so this one never expires. */
  readingIsTransient = true;
  transientForever = true;
  current = { workId, chapter: v.number, count: v.number, versionId };
  $('#reader-context').textContent = `Earlier copy · chapter ${v.number}`;
  $('#reader-context').title = work.title || 'Earlier copy';

  $('#workskin').classList.toggle('plain-prose', !v.css);
  $('#workskin-css').textContent = v.css || '';
  $('#workskin').innerHTML = `<div class="userstuff">${v.html}</div>`;
  chapterLoading = false;
  folio.reader.entered(work, v.number, { transient: true, archived: true });
  $('#endnotes').hidden = true;

  const banner = $('#archive-banner');
  banner.hidden = false;
  $('#ab-text').textContent =
    `An earlier copy of chapter ${v.number}, kept on ${dateLabel(String(v.archived_at).slice(0, 10))}`;

  $('#prev').disabled = true;
  $('#next').disabled = true;
  const pos = $('#chappos');
  pos.textContent = '';
  pos.append(icon('chapters', 'ic ic-chev'), document.createTextNode(`${v.number} · archived`));

  window.scrollTo(0, 0);
}

/** Leaving the archived copy behind, back to what the work says now. */
function leaveArchive() {
  const workId = current.workId;
  viewingArchive = false;
  $('#archive-banner').hidden = true;
  if (workId) openChapter(workId, current.chapter);
}

$('#ab-current').onclick = leaveArchive;

/* -------------------------------------------------------------------- jobs */

/**
 * Work the app owes the archive, done in the background.
 *
 * Fetching an author's catalogue is hundreds of requests over an hour. It runs
 * while the reader does something else, reports as it goes, and can be
 * stopped or brought forward — which matters because the alternative to
 * showing it is an app that is quietly busy for an hour and never says so.
 */
const JOBS_KEY = 'fanfolio.jobs';

/* The last thing that went wrong in the background, shown in settings. */
let jobError = null;
let jobErrorKey = null;
function setJobError(message, id = null) {
  jobError = message;
  jobErrorKey = jobs.details(id)?.key ?? null;
}

/*
 * Redraw what the new work has changed, without pulling the rug.
 *
 * Rebuilding the home screen replaces its shelves, which resets where their
 * rails were scrolled to; reloading the library sends its list back to the
 * top. Neither is acceptable underneath somebody who is reading, so a screen
 * being looked at is only rebuilt while it is still at the top, and one that
 * is out of sight is rebuilt freely — it will be right when they return to it.
 *
 * Throttled because a work lands about every half minute and there is nothing
 * to be gained by rebuilding twice for two that arrive together.
 */
const FRESHEN_EVERY_MS = 20000;
let freshenAt = 0;
let freshenTimer = null;

/**
 * Put the screens back in step with the library. One way to do it.
 *
 * There were six of these, written one at a time as each was needed, and no
 * two of them agreed. Three rebuilt the shelves and forgot the tiles above
 * them, so Surprise me and Never opened went stale on some routes and not
 * others. Two reloaded the library list unconditionally and one would not.
 * Every one of them was individually reasonable and together they are why the
 * app behaves differently depending on how you got somewhere.
 *
 *   works  the set of works has changed, so the library list is stale too
 *   force  redraw even a screen being looked at, because what is on it is
 *          now wrong — a filter changed, or a work was just added
 *
 * Without `force` a screen is only rebuilt while it is still at the top or
 * out of sight: replacing shelves resets where their rails were scrolled to,
 * and reloading the list sends it back to its first row, neither of which is
 * worth doing underneath somebody mid-scroll.
 */
async function refresh({ works = false, force = false } = {}) {
  const settled = (view_) => force || $(`#${view_}`).hidden || window.scrollY < 40;
  const painting = [];
  if (works) {
    browseGeneration++;
    if (showing() === 'explore') loadBrowse();
  }
  if (settled('home')) painting.push(buildHome(), buildStartHere());
  if (works && settled('library') && !loading) { offset = 0; painting.push(loadMore(true)); }
  await Promise.allSettled(painting);
}

function freshen() {
  freshenAt = Date.now();
  clearTimeout(freshenTimer);
  freshenTimer = null;
  refresh({ works: true });
  scheduleAutoDownloads();
}

function freshenSoon() {
  if (freshenTimer) return;
  const due = Math.max(0, FRESHEN_EVERY_MS - (Date.now() - freshenAt));
  freshenTimer = setTimeout(freshen, due);
}

let lastDownloadProgress = Date.now();
let nextDownloadAt = 0;
function showDownloadWait(due) {
  nextDownloadAt = due;
  if (showing() === 'activity') paintDownloadStatus();
}
// A preceding job may have saved this work while it was waiting in the queue.
// Local hits and cancelled requests must not spend a network turn.
function localDownloadResult(workId, job) {
  if (jobs.state(job.id) !== 'running') return { deferred: true };
  if (isNative && (isAutoDownload(job) || ['post', 'works', 'saved'].includes(job.source.kind))) {
    const out = JSON.parse(window.ArchiveNative.query(
      'SELECT 1 FROM chapters WHERE work_id = ? LIMIT 1', JSON.stringify([String(workId)])));
    if (out.rows?.length) return { unchanged: true };
  }
}
const jobs = createQueue({
  runTask: (workId, job) => paced(() => {
    const check = job.source?.kind === 'wips' ? {
      shouldSave: meta => needsUpdate(savedWorkStats([workId]).get(String(workId)), meta),
    } : undefined;
    return addWork(String(workId), check).catch((e) => {
      if (/answered 429|rate limit|too many requests/i.test(String(e?.message))) slowDown();
      throw e;
    });
  }, showDownloadWait, null, () => localDownloadResult(workId, job)),
  wait: (ms) => untilDue(ms),
  shouldRetry: isTransient,
  retryWait: (attempt) => retryDelay(attempt),
  /*
   * What the database still does not hold, asked at the end of a run.
   *
   * A job used to call itself finished because the fetch did not throw, which
   * is a different statement from the work being here — a fetch can end having
   * stored a description and no text. So jobs reported themselves complete
   * while the works they had queued were still stubs. This asks the only
   * question that settles it, and whatever comes back is gone round again.
   */
  verify: async (workIds) => {
    const ids = workIds.map(String);
    const held = heldWithText(ids);
    return ids.filter((id) => !held.has(id));
  },
  onEvent: (e) => {
    autoDownloads.event(e);
    if (['queued', 'grew', 'finished', 'stopped', 'removed', 'resumed'].includes(e.type)) scheduleAutoDownloads();
    lastDownloadProgress = Date.now();
    try { downloadDiagnostic('queue_progress', diagnosticProgress(e.job)); } catch { /* diagnostic only */ }
    if (e.type === 'progress') {
      toast(`${e.job.author} · ${e.job.part}: ${e.job.done} of ${e.job.total}`
        + (e.job.failed ? ` (${e.job.failed} unavailable)` : ''));
      /* A download of an author's catalogue runs for an hour, and the shelves
         it is filling were only redrawn when the whole thing ended — so the
         library grew all afternoon while the home screen said what it had
         said at breakfast. */
      freshenSoon();
    }
    if (e.type === 'finished') {
      // Refill before reporting completion to Android: a batch boundary must
      // not stop the foreground service while more automatic work is owed.
      autoDownloads.refresh();
      /*
       * What the job says about itself, where it has said anything.
       *
       * "added" counts works pulled through the queue's own runner, which is
       * the right number for a download and no number at all for work that
       * does not go through it. A shelf of EPUBs that had quietly filed
       * every book as a version of one already held reported "finished, 0
       * added", which reads as nothing having happened.
       */
      toast(`${e.job.author} · ${e.job.part}: `
        + (e.job.say || resultCounts(e.job)));
      if (e.job.failed && e.job.lastError) {
        setJobError(`${e.job.author} · ${e.job.part}: ${e.job.failed} skipped — ${e.job.lastError}`, e.job.id);
      }
      freshen();
    }
    keepQueue();
    sayWhatIsHappening();
    paintActivityBadge();
    /* Stopping a bookmark sync from the Activity screen, or pausing it from
       the notification, is not something the settings screen would otherwise
       hear about — and it is where the buttons that started it live. */
    paintSyncButtons();
    /* Same reason: the buttons on a person's page are about jobs, and a job
       started, paused, finished or cleared anywhere else is news to them. */
    if (!$('#author').hidden) paintAuthor();
    if (!$('#activity').hidden) { paintJobs(); paintStubs(); }
    if (showing() === 'download-job') paintJobDetail();
    if (view.jobScope && view.jobScope.key === e.job?.key) {
      paintJobCollection();
      if (['grew', 'item', 'progress'].includes(e.type)) freshenSoon();
    }
  },
});

const AUTO_DOWNLOAD_KEY = 'auto-download-known';
const autoDownloads = createAutoDownloads({
  queue: jobs,
  missing: () => stubIds(-1),
  canRun: () => isNative && nativeStatus().hasDatabase && signedIn(),
  read: () => {
    try { return JSON.parse(readMeta(AUTO_DOWNLOAD_KEY)) ?? load(AUTO_DOWNLOAD_KEY, {}); }
    catch { return load(AUTO_DOWNLOAD_KEY, {}); }
  },
  write: state => {
    if (!isNative || !saveMeta(AUTO_DOWNLOAD_KEY, JSON.stringify(state))) save(AUTO_DOWNLOAD_KEY, state);
  },
});
let autoDownloadScheduled = false;
function scheduleAutoDownloads() {
  if (autoDownloadScheduled) return;
  autoDownloadScheduled = true;
  queueMicrotask(() => {
    autoDownloadScheduled = false;
    autoDownloads.refresh();
  });
}

/** "just now", "3h ago", "yesterday" — enough to place a finished job. */
function whenShort(at) {
  const mins = Math.max(0, Math.round((Date.now() - Number(at)) / 60000));
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days}d ago`;
}

/**
 * A tab that says whether anything is going on behind it.
 *
 * A download of a catalogue runs for an hour, and while it does the Activity
 * tab looked exactly like a tab nobody had ever pressed. Three states are
 * worth a glance: work happening, work stopped and waiting for a decision,
 * and work that ended badly.
 */
function paintActivityBadge() {
  const dot = $('#activity-dot');
  if (!dot) return;
  const list = jobs.list();
  const busy = list.some((j) => ['running', 'queued', 'listing'].includes(j.state));
  const held = list.some((j) => ['paused', 'pausing'].includes(j.state));
  const failed = list.some((j) => j.state === 'done' && (j.unfinished?.length || j.lastError));
  const state = busy ? 'busy' : held ? 'held' : failed ? 'failed' : '';
  const summary = $('#downloads-summary');
  if (summary) {
    const active = list.filter(j => ['running', 'queued', 'listing', 'paused', 'pausing'].includes(j.state)).length;
    summary.textContent = busy ? `${active} download job${active === 1 ? '' : 's'} in progress`
      : held ? `${active} download job${active === 1 ? '' : 's'} paused`
      : failed ? 'Some downloads need attention' : 'Nothing waiting';
  }
  $('#desk-downloads').hidden = !state;
  $('#desk-downloads').textContent = `${summary?.textContent || 'Downloads'} →`;
  dot.hidden = !state;
  dot.dataset.state = state;
  dot.setAttribute('aria-label', state === 'busy' ? 'Downloading'
    : state === 'held' ? 'Paused' : state === 'failed' ? 'Needs attention' : '');

  /* The Settings shortcut mirrors the Downloads tab. */
  const here = $('#activity-here');
  if (here) {
    here.hidden = !state;
    here.dataset.state = state;
  }
}

function paintCollections() {
  paintJobCollection();
  $('#visits-help').hidden = view.sort !== 'visits';
  $('#history-help').hidden = view.collection !== 'visited';
  for (const button of $$('#library-collections [data-collection]')) {
    const selected = button.dataset.collection === (view.collection || view.state);
    button.classList.toggle('on', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  $('#library-sync').hidden = view.collection !== 'bookmarked';
}

for (const button of $$('#library-collections [data-collection]')) {
  button.onclick = () => {
    const key = button.dataset.collection;
    const patch = ['later', 'bookmarked', 'visited'].includes(key) ? { collection: key } : { state: key };
    /* What you are reading is asked for by when you last read it, not by
       title. The order chosen for everything else is kept, and comes back on
       the way out. */
    const wasReading = view.state === 'reading';
    if (key === 'reading' && !wasReading) {
      patch.sortElsewhere = view.sort;
      patch.sort = 'recent';
    } else if (key !== 'reading' && wasReading && view.sortElsewhere) {
      patch.sort = view.sortElsewhere;
      patch.sortElsewhere = '';
    }
    if (key === 'visited') patch.sort = 'recent';
    openLibraryAs(patch);
  };
}

function showAccountForDownloads() {
  go('settings-account'); buildSettings();
  $('#account').focus();
  toast('Sign in to the archive to start this download.');
}

function openBookmarkSync() {
  goToTab('activity');
  $('#bookmark-sync').scrollIntoView({ block: 'start' });
}
$('#library-sync').onclick = openBookmarkSync;
$('#library-history-sync').onclick = () => { goToTab('activity'); $('#history-sync').scrollIntoView({ block: 'start' }); };
$('#history-refresh').onclick = () => $('#library-history-sync').click();
$('#view-history').onclick = () => openLibraryAs({ collection: 'visited', sort: 'recent' });

/**
 * Land in the library, narrowed to one thing about yourself.
 *
 * A fresh view rather than one more condition on the last one, which is how
 * every other way into the library works.
 */
function openLibraryAs(patch) {
  const source = here();
  if (['later', 'bookmarked', 'rec', 'history'].includes(patch.state)) patch = { ...patch, collection: patch.state, state: 'all' };
  if (['held', 'known'].includes(patch.state)) patch = { ...patch, availability: patch.state, state: 'all' };
  Object.assign(view, {
    state: 'all', availability: '', collection: '', include: [], exclude: [], rating: [], author: [],
    bookmarkedBy: '', complete: '', language: '', wordsMin: '', wordsMax: '',
    chaptersMin: '', chaptersMax: '', updatedAfter: '', updatedBefore: '', crossover: '', otp: '', jobScope: null, members: null, collectionName: '', showUnrevealed: '',
  }, patch);
  save(VIEW_KEY, view);
  paintActiveFilters();
  offset = 0;
  loadMore(true);
  if (!restoring) stack.go(source, { route: 'library', params: { filters: JSON.parse(JSON.stringify(view)) } });
  show('library', 'forward');
  $('#sort').value = view.sort;
  paintCollections();
}

/**
 * Do a finished job over.
 *
 * Whatever it could not get, if the ids are still to hand. Otherwise it is
 * worked out again from what the job was, because a record that cannot be
 * acted on is only half a record.
 */
async function runAgain(job) {
  const source = jobSource(job);
  if (source.kind === 'wips' || source.kind === 'subscriptions') return startUpdateCheck(source.kind);
  if (source.kind === 'post') { startPost(source.postId); return; }
  if (source.kind === 'epub') { $('#import-epubs').click(); return; }
  if (isStubsJob(job) || ['saved', 'saved-auto'].includes(source.kind)) {
    const queued = stubIds();
    if (!queued.length) { toast('Everything described has been downloaded'); paintStubs(); return; }
    jobs.add({ ...STUBS_JOB, workIds: queued });
    toast(`Queued ${fmt(queued.length)} works`);
    return;
  }
  if (source.kind === 'works') {
    const ids = jobs.details(job.id)?.items.map(i => i.workId) ?? [];
    if (!ids.length) { toast('This older job did not keep its work list. Add its link again.'); return; }
    jobs.add({ author: job.author || 'Selected works', part: job.part || 'downloads', source, workIds: ids });
    return;
  }
  if (!isNative || !signedIn()) { showAccountForDownloads(); return; }
  try {
    if (source.kind === 'history') { await syncHistory(); return; }
    if (source.kind === 'bookmark-list') { startBookmarkList(source); return; }
    if (source.kind === 'bookmarks-new') { await syncBookmarks(); return; }
    if (source.kind === 'bookmarks-all') { await reconcileAllBookmarks(); return; }
    if (source.kind === 'series') {
      const id = jobs.add({ author: `Series ${source.seriesId}`, part: 'works', source, workIds: [], open: true });
      try {
        const plan = await addWork(`${AO3}/series/${source.seriesId}`);
        if (!queueSeries(plan)) jobs.note(id, { say: 'The available works in this series are already saved' });
      } catch (error) { jobs.note(id, { issue: error.message }); throw error; }
      finally { jobs.seal(id); }
      return;
    }
    const id = jobs.add({ author: source.author, part: source.part, source, workIds: [], open: true });
    toast(`Reading ${source.author}'s ${source.part} again`);
    await walkAuthor(source.author, { listing: source.part, jobId: id }).finally(() => jobs.seal(id));
  } catch (error) { toast(error.message); }
}

function retryJobItems(id, workIds = null) {
  const selected = workIds ?? jobs.details(id)?.items.filter(i => ['failed', 'stopped'].includes(i.state)).map(i => i.workId) ?? [];
  if (!selected.length) { toast('This job has no recorded failures to retry'); return; }
  if (jobs.retry(id, selected)) toast(`Queued ${fmt(selected.length)} work${selected.length === 1 ? '' : 's'} to retry`);
  else toast('Wait for the current request to finish, then try again');
}

/*
 * What the shell should be telling Android.
 *
 * A download is hours of paced requests and all of it used to stop when the
 * app went away, which the settings screen admitted to rather than fixed.
 * While there is something to do the app says so, with an ongoing notification
 * and a wake lock so the page's own timers keep firing; when there is nothing
 * left it says that too, because a notification that outlives its work is
 * worse than none.
 */
let lastSaid = '';

window.__wakeDownloads = () => {
  window.__queueSharedPosts();
  lastSaid = '';
  sayWhatIsHappening();
  downloadsReady(window.__downloadsPending());
};

/* How a single job describes itself. A job still reading a list has nothing
   to count towards, and a bookmark reconciliation never will — reported as
   "0 of ?" for the tens of minutes it takes, which is saying nothing. */
function resultCounts(job) {
  return `${job.added} downloaded` + (job.unchanged ? ` · ${job.unchanged} unchanged` : '');
}

const oneJobSaid = (j) => `${j.author} · ${j.part} — ` + (
  j.open && j.source.kind === 'subscriptions' ? j.say || 'reading subscriptions'
    : j.total ? `${j.done} of ${j.total}`
    : j.page ? `page ${j.page}${j.pages ? ` of ${j.pages}` : ''}`
    : 'reading the list');

/* Which jobs this run of the notification has been about, so that when it all
   settles there is something true to say about what happened. */
let runJobs = new Set();

function sayWhatIsHappening() {
  if (!isNative) return;
  const list = jobs.list();
  const busy = list.filter((j) => ['running', 'queued', 'listing'].includes(j.state));
  const held = list.filter((j) => j.state === 'paused' || j.state === 'pausing');

  /*
   * Paused is a state the notification can be in, not the absence of one.
   *
   * Pressing Pause took the whole notification down, so the only sign the app
   * had stopped mid-catalogue was the absence of something — and the only way
   * back was to open the app and find the Activity screen. It stays now, and
   * carries Resume.
   */
  if (!busy.length && held.length) {
    const said = held.length === 1
      ? `Paused · ${oneJobSaid(held[0])}`
      : `Paused · ${held.length} jobs waiting`;
    if (said !== lastSaid) { lastSaid = said; keepWorking(said, 'paused'); }
    return;
  }

  if (!busy.length) {
    if (lastSaid) {
      lastSaid = '';
      /*
       * An hour of work ending in silence is indistinguishable from an hour
       * of work being killed. What the run came to is worth one notification
       * that can be dismissed, and if anything never arrived it says so —
       * that is the only moment somebody would think to ask for it again.
       */
      const mine = list.filter((j) => runJobs.has(j.id));
      const added = mine.reduce((n, j) => n + (Number(j.added) || 0), 0);
      const missing = mine.reduce((n, j) => n + Math.max(Number(j.failed) || 0, Number(j.unfinished) || 0) + (Number(j.stopped) || 0), 0);
      const outcome = mine.map((j) => j.unchanged ? resultCounts(j) : j.say).filter(Boolean).at(-1);
      runJobs = new Set();
      if (mine.some(j => j.issue)) {
        workFinished(`${fmt(added)} downloaded · a listing could not be completed`, true);
      } else if (missing) {
        workFinished(`${fmt(added)} downloaded · ${fmt(missing)} never arrived`, true);
      } else if (added) {
        workFinished(`Finished — ${fmt(added)} downloaded`, false);
      } else if (outcome) {
        workFinished(outcome, false);
      } else {
        stopWorking();
      }
    }
    return;
  }

  for (const j of busy) runJobs.add(j.id);
  const left = busy.reduce((n, j) => n + j.waiting, 0);
  /* Why nothing appears to be happening, when nothing is. A job waiting out a
     cool-off looks identical to a job that has died. */
  const waiting = busy.some((j) => j.retrying) ? ' · archive busy, trying again'
    : coolUntil > Date.now() ? ' · waiting out a rate limit'
    : '';
  const said = (busy.length === 1
    ? oneJobSaid(busy[0])
    : `${busy.length} jobs, about ${fmt(left)} works to go`) + waiting;
  if (said === lastSaid) return;
  lastSaid = said;
  keepWorking(said, 'working');
}

/* The notification's Resume: back to where it was, one job at a time. */
window.__downloadsPending = () => jobs.list().some(j => ['running', 'queued', 'listing', 'paused', 'pausing'].includes(j.state));

window.__resumeAll = () => {
  for (const job of jobs.list()) {
    if (isAutoDownload(job) && !autoDownloads.state().enabled) continue;
    if (job.state === 'paused' || job.state === 'pausing') jobs.resume(job.id);
  }
  autoDownloads.resume();
  keepQueue();
  sayWhatIsHappening();
};

/*
 * The notification's Stop. Everything ends; the record of it does not.
 *
 * A stopped job stays on the Activity list with what it managed and what it
 * never got, and Ask for this again puts it back — so this is recoverable
 * from a lock screen, which is the only reason to offer it there.
 */
window.__stopAll = () => {
  autoDownloads.stop();
  for (const job of jobs.list()) {
    if (['running', 'queued', 'listing', 'paused', 'pausing'].includes(job.state)) {
      jobs.stop(job.id);
    }
  }
  keepQueue();
  sayWhatIsHappening();
};

/* The notification's Pause. Everything stops; nothing is thrown away. */
window.__pauseAll = () => {
  autoDownloads.pause();
  for (const job of jobs.list()) {
    /* Including one still reading an index. Leaving that out meant Pause on
       the notification stopped the downloading and left the app asking the
       archive for page after page. */
    if (job.state === 'running' || job.state === 'queued' || job.state === 'listing') {
      jobs.pause(job.id);
    }
  }
  keepQueue();
  sayWhatIsHappening();
};

/**
 * A series, put through the queue rather than downloaded on the spot.
 *
 * Sequential is not paced: fetching each work the moment the last one finished
 * walked straight through the rate the rest of the app keeps to. As a job it
 * takes its turns with everything else, and can be watched and paused.
 */
function queueSeries(plan) {
  const ids = (plan.workIds ?? []).map(String);
  const held = heldWithText(ids, { unknownIsHeld: false });
  put('series:' + plan.seriesId, { title: plan.title || 'Series ' + plan.seriesId,
    ids, held: [...held], names: plan.names });
  const missing = ids.filter((id) => !held.has(id));
  if (!missing.length) return false;
  jobs.add({ author: `Series ${plan.seriesId}`, part: 'works', workIds: missing });
  paintJobs();
  return true;
}

let jobShowing = { id: null, filter: 'all', page: 0 };
let jobDetailRequest = 0;
const JOB_PAGE_SIZE = 50;
const jobItemGroup = item => item.state === 'unchanged' ? 'unchanged'
  : ['downloaded', 'version'].includes(item.state) ? 'downloaded'
  : ['failed', 'stopped'].includes(item.state) ? 'failed' : 'waiting';

function jobForScope(scope) {
  const match = jobs.list().find(job => job.key === scope?.key);
  return match ? jobs.details(match.id) : null;
}

function downloadedJobIds(job) {
  return job.items.filter(item => jobItemGroup(item) === 'downloaded').map(item => item.workId);
}

function openJobCollection(id) {
  const job = jobs.details(id);
  if (!job) return;
  openLibraryAs({ sort: 'title', availability: 'held', jobScope: {
    key: job.key, label: `${job.author || 'Download job'} · ${job.part || 'works'}`,
    downloadedIds: downloadedJobIds(job),
  } });
}

function paintJobCollection() {
  const scope = view.jobScope;
  $('#job-collection').hidden = !scope;
  if (!scope) return;
  const job = jobForScope(scope);
  $('#job-collection').setAttribute('aria-label', scope.label);
  $('#job-collection-details').hidden = !job;
  const counts = { downloaded: 0, unchanged: 0, waiting: 0, failed: 0 };
  for (const item of job?.items ?? []) counts[jobItemGroup(item)]++;
  $('#job-collection-summary').textContent = !job
    ? scope.downloadedIds
      ? 'Job record removed. Showing the recorded downloads saved when you last viewed it.'
      : 'Job record removed. Its exact downloaded-work list is unavailable.'
    : !job.historyComplete && !counts.downloaded
      ? 'This older job did not retain its downloaded-work IDs. Its exact downloaded-work list is unavailable. Open Details & retry for any remaining records.'
      : `${resultCounts(job)} · ${counts.waiting} pending · ${counts.failed} need attention.`
        + (job.historyComplete ? '' : ' This older job’s history is incomplete; only recorded downloads are shown.');
  $('#job-collection-details').onclick = () => openJob(job.id);
}
$('#job-browse').onclick = () => openJobCollection(jobShowing.id);

function openJob(id) {
  go('download-job', { id });
  jobShowing = { id, filter: 'all', page: 0 };
  return paintJobDetail();
}

async function paintJobDetail() {
  const request = ++jobDetailRequest;
  const job = jobs.details(jobShowing.id);
  const box = $('#job-works');
  const controls = $('#job-controls');
  if (!job) {
    $('#job-title').textContent = 'Job removed';
    $('#job-summary').textContent = 'Its saved works remain in your library.';
    controls.textContent = ''; box.textContent = '';
    $('#job-history-note').hidden = true; $('#job-pages').hidden = true; $('#job-filters').hidden = true;
    return;
  }
  $('#job-filters').hidden = false;
  $('#job-title').textContent = `${job.author || 'Download job'} · ${job.part || 'works'}`;
  const counts = { downloaded: 0, unchanged: 0, waiting: 0, failed: 0 };
  for (const item of job.items) counts[jobItemGroup(item)]++;
  const status = downloadStatus([job], { coolUntil });
  $('#job-summary').textContent = isEpubJob(job) && job.say ? job.say
    : `${status.title} · ${resultCounts(job)} · ${counts.waiting} pending · ${counts.failed} need attention`;
  if (job.issue) $('#job-summary').textContent += ` · ${job.issue}`;
  $('#job-history-note').hidden = job.historyComplete;
  $('#job-history-note').textContent = 'This older job did not retain its complete work list. Only recorded works can be shown; the summary on Downloads still has its original counts.';
  controls.textContent = '';
  const action = (label, fn) => {
    const b = document.createElement('button'); b.className = 'linkish'; b.textContent = label;
    b.onclick = () => { fn(); paintJobDetail(); }; controls.append(b);
  };
  if (['running', 'listing', 'queued'].includes(job.state)) action('Pause job', () => jobs.pause(job.id));
  if (['paused', 'pausing'].includes(job.state)) action('Resume job', () => jobs.resume(job.id));
  if (counts.failed && !isEpubJob(job)) action('Retry unfinished works', () => retryJobItems(job.id));
  if (['done', 'cancelled'].includes(job.state)) action(isEpubJob(job) ? 'Choose EPUBs again' : 'Run again', () => runAgain(job));
  if (!['done', 'cancelled'].includes(job.state)) action('Stop job', () => jobs.stop(job.id));
  const filtered = job.items.filter(item => jobShowing.filter === 'all' || jobItemGroup(item) === jobShowing.filter);
  jobShowing.page = Math.min(jobShowing.page, Math.max(0, Math.ceil(filtered.length / JOB_PAGE_SIZE) - 1));
  for (const button of $$('#job-filters button')) {
    const selected = button.dataset.jobFilter === jobShowing.filter;
    button.setAttribute('aria-pressed', String(selected)); button.classList.toggle('on', selected);
    const filter = button.dataset.jobFilter;
    if (filter === 'unchanged') button.hidden = !counts.unchanged;
    const labels = { all: 'All', unchanged: 'Unchanged', downloaded: 'Downloaded', waiting: 'Pending', failed: 'Needs attention' };
    button.textContent = `${labels[filter]} (${filter === 'all' ? job.items.length : counts[filter]})`;
  }
  const start = jobShowing.page * JOB_PAGE_SIZE;
  const items = filtered.slice(start, start + JOB_PAGE_SIZE);
  const viewKey = `${job.id}:${jobShowing.filter}:${jobShowing.page}`;
  if (box.dataset.view !== viewKey) { box.textContent = 'Loading works…'; box.dataset.view = viewKey; }
  box.setAttribute('aria-busy', 'true');
  $('#job-pages').hidden = filtered.length <= JOB_PAGE_SIZE;
  $('#job-previous').disabled = !jobShowing.page;
  $('#job-next').disabled = start + JOB_PAGE_SIZE >= filtered.length;
  $('#job-page').textContent = `${start + 1}–${Math.min(start + JOB_PAGE_SIZE, filtered.length)} of ${filtered.length}`;
  try {
    const params = new URLSearchParams({ ids: items.map(item => item.workId).join('\t'), showUnrevealed: '1', limit: String(JOB_PAGE_SIZE) });
    const out = items.length ? await api(`/api/works?${params}`) : { works: [] };
    if (request !== jobDetailRequest || showing() !== 'download-job') return;
    if (out.error) throw new Error(out.error);
    const works = new Map((out.works ?? []).map(work => [String(work.work_id), work]));
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const work = works.get(String(item.workId));
      const row = document.createElement('article'); row.className = 'job-work'; row.dataset.workId = item.workId;
      const identity = downloadIdentity(work, item);
      const head = document.createElement('h2'); head.textContent = identity.title;
      const by = document.createElement('p'); by.className = 'by';
      by.textContent = identity.by;
      const state = document.createElement('p'); state.className = 'job-work-state';
      state.textContent = item.state === 'version' ? 'Imported as an earlier version'
        : item.state === 'unchanged' ? 'Already up to date'
        : item.state === 'downloaded' ? (work?.has_text ? 'Downloaded · available to read' : 'Downloaded in this job · no current copy in your visible library')
        : item.state === 'stopped' ? 'Stopped before downloading'
        : item.state === 'failed' ? `${downloadFailure(item.error)}${work?.has_text ? ' · your saved copy is still available' : ''}`
        : item.state === 'retrying' ? 'Waiting to retry'
        : item.state === 'downloading' ? 'Downloading'
        : ['paused', 'pausing'].includes(job.state) ? 'Paused'
        : job.state === 'cancelled' ? 'Stopped before downloading' : 'Waiting to download';
      row.append(head, by, state);
      if (item.lastAttemptAt) {
        const when = document.createElement('p'); when.className = 'job-attempt';
        when.textContent = `Attempt ${item.attempts || 1} · ${new Date(item.lastAttemptAt).toLocaleString()}`;
        if (item.state === 'retrying' && item.nextRetryAt) when.textContent += ` · retry after ${new Date(item.nextRetryAt).toLocaleTimeString()}`;
        row.append(when);
      }
      if (['failed', 'stopped'].includes(item.state) && !isEpubJob(job)) {
        const retry = document.createElement('button'); retry.className = 'secondary job-retry';
        retry.textContent = item.state === 'stopped' ? 'Queue this work' : 'Retry this work';
        retry.onclick = () => retryJobItems(job.id, [item.workId]);
        row.append(retry);
      }
      if (item.error) { const error = document.createElement('p'); error.className = 'job-error-detail'; error.textContent = item.error; row.append(error); }
      if (work?.has_text) {
        const actions = document.createElement('div'); actions.className = 'actions';
        const read = document.createElement('button'); read.className = 'primary'; read.textContent = readingAction(work);
        read.onclick = () => readWork(work);
        const detail = document.createElement('button'); detail.className = 'linkish'; detail.textContent = 'Work details'; detail.onclick = () => openWork(work.work_id);
        actions.append(read, detail); row.append(actions);
      }
      fragment.append(row);
    }
    if (!items.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = job.open ? 'Reading the list. Works will appear here as they are found.' : 'No recorded works in this view.'; fragment.append(empty); }
    box.replaceChildren(fragment);
  } catch (error) {
    if (request !== jobDetailRequest || showing() !== 'download-job') return;
    box.textContent = `Could not read this job’s works: ${error.message}`;
  } finally {
    if (request === jobDetailRequest) box.setAttribute('aria-busy', 'false');
  }
}
for (const button of $$('#job-filters button')) button.onclick = () => {
  jobShowing.filter = button.dataset.jobFilter; jobShowing.page = 0; paintJobDetail();
};
$('#job-previous').onclick = () => { jobShowing.page--; paintJobDetail(); };
$('#job-next').onclick = () => { jobShowing.page++; paintJobDetail(); };

let downloadStatusTimer;
function paintDownloadStatus() {
  const status = downloadStatus(jobs.list(), { coolUntil, nextDownloadAt });
  const auto = autoDownloads.state();
  const held = auto.enabled && auto.paused;
  $('#download-state').textContent = !status.active && held ? 'Automatic downloads paused' : status.title;
  $('#download-detail').textContent = !status.active && held ? 'Resume to download newly discovered works too.' : status.detail;
  $('#downloads-pause').hidden = !status.active && !(auto.enabled && !auto.paused);
  $('#downloads-resume').hidden = !status.paused && !held;
  clearTimeout(downloadStatusTimer);
  if (status.active && Math.max(nextDownloadAt, coolUntil) > Date.now()) {
    downloadStatusTimer = setTimeout(() => {
      if (showing() === 'activity') paintDownloadStatus();
    }, coolUntil > Date.now() ? 15000 : 1000);
  }
}
$('#downloads-pause').onclick = () => { window.__pauseAll(); paintJobs(); };
$('#downloads-resume').onclick = () => { window.__resumeAll(); paintJobs(); };
$('#downloads-library').onclick = () => openLibraryAs({ availability: 'held', sort: 'added' });
for (const kind of ['wips', 'subscriptions']) {
  const button = $('#check-' + kind);
  button.hidden = !isNative;
  button.onclick = () => startUpdateCheck(kind);
}

let startingSubscriptions = false;
async function startUpdateCheck(kind) {
  if (!isNative) return;
  if (jobs.list().some(j => j.source.kind === kind && !['done', 'cancelled'].includes(j.state))) {
    toast('This check is already in Downloads');
    return;
  }
  if (kind === 'wips') {
    try {
      const workIds = knownWips((sql, args) => {
        const out = JSON.parse(window.ArchiveNative.query(sql, JSON.stringify(args)));
        if (out.error) throw new Error(out.error);
        return out.rows;
      });
      if (!workIds.length) { toast('No known works in progress'); return; }
      jobs.add({ author: 'Works in progress', part: 'updates', source: { kind }, workIds });
    } catch (error) { toast(error.message); }
    return;
  }
  if (!signedIn()) { showAccountForDownloads(); return; }
  if (startingSubscriptions) return;
  startingSubscriptions = true;
  try {
    if (!prefs.archiveUser) toast('Checking your AO3 account…');
    const user = await whoAmI();
    const id = jobs.add({ author: 'Subscribed authors', part: 'works', source: { kind, user }, open: true });
    void runSubscriptions(id);
  } catch (error) { toast(error.message); }
  finally { startingSubscriptions = false; }
}

async function runSubscriptions(id) {
  try {
    if (!await jobs.waitUntilRunnable(id)) return;
    const job = jobs.list().find(j => j.id === id);
    if (!signedIn() || job.source.user !== await whoAmI()) throw new Error('Sign in to the original AO3 account to check subscriptions.');
    const count = await walkSubscriptions({
      user: job.source.user, cursor: job.cursor,
      read: url => archivePage(url, { jobId: id, onWait: showDownloadWait }), runnable: () => jobs.waitUntilRunnable(id),
      blocked: name => blockedNames().has(name),
      note: info => jobs.note(id, info),
      keep: works => {
        const ids = needsFetching(works);
        if (!ids.length) return;
        const wanted = new Set(ids);
        saveStubs(asStubs(works.filter(w => wanted.has(String(w.workId)))));
        jobs.append(id, ids);
      },
    });
    if (jobs.isStopped(id)) return;
    const checked = jobs.list().find(j => j.id === id);
    const say = !count ? 'No subscribed authors to check'
      : checked.total || checked.issue ? null : 'All subscribed authors are up to date';
    jobs.note(id, { cursor: null, say: say || '' });
  } catch (error) {
    if (!jobs.isStopped(id)) jobs.note(id, { issue: error.message, say: 'Author check incomplete' });
  } finally {
    jobs.seal(id);
    keepQueue();
  }
}

const diagnosticsExport = $('#downloads-diagnostics-export');
$('#download-diagnostics').hidden = !isNative;
diagnosticsExport.onclick = () => {
  sampleDownloads();
  try {
    if (!exportDownloadDiagnostics()) toast('Download diagnostics need the updated Android app.');
  } catch { toast('Could not open the save dialog. Please try again.'); }
};
window.__diagnosticsExported = (result) => {
  const message = result === 1 ? 'Diagnostics saved. Share the file when reporting the download problem.'
    : result === 0 ? 'Export cancelled. Diagnostics are still saved in the app.'
    : 'Could not save diagnostics. Please try another location.';
  $('#downloads-diagnostics-status').textContent = message;
  toast(message);
};

$('#downloads-add').onclick = () => $('#add').click();

function paintJobs() {
  paintDownloadStatus();
  const box = $('#job-list');
  box.textContent = '';
  /* A job that reached the end of its list without getting everything is not
     finished with, whatever its state says. It used to leave the screen the
     moment it stopped — reporting nothing downloaded and then disappearing,
     with no sign that the works were still owed. */
  /* Finished jobs stay on the list. A job that has been and gone is the only
     record of what was asked for, and with nowhere to see it there was no way
     to tell a job that got everything from one that quietly got none of it —
     or to ask for it again. */
  /* What is happening, then what happened. A finished job below the running
     ones is a record; above them it is in the way. */
  const RANK = { running: 0, queued: 1, listing: 1, paused: 2, pausing: 2, done: 3, cancelled: 3 };
  const list = jobs.list()
    .map((j, i) => [j, i])
    .sort((a, b) => (RANK[a[0].state] ?? 9) - (RANK[b[0].state] ?? 9) || a[1] - b[1])
    .map(([j]) => j);

  if (jobError) {
    /* Failures from background work belong here, next to the thing that
       failed — not over the library, where the reader is doing something
       else and cannot act on it anyway. */
    const failedJob = list.find(job => job.key === jobErrorKey);
    const bad = document.createElement(failedJob ? 'button' : 'p');
    bad.className = `job-error${failedJob ? ' job-error-link' : ''}`;
    bad.textContent = jobError;
    if (failedJob) {
      bad.type = 'button';
      bad.setAttribute('aria-label', `View saved works in ${failedJob.author} · ${failedJob.part}: ${jobError}`);
      bad.onclick = () => openJobCollection(failedJob.id);
      const caption = document.createElement('span');
      caption.className = 'job-link-caption';
      caption.textContent = ' View saved works ›';
      bad.append(caption);
    }
    box.append(bad);
  }

  if (!list.length) {
    const idle = document.createElement('p');
    idle.className = 'setting-note';
    idle.textContent = 'Nothing waiting, and nothing has run yet.';
    box.append(idle);
    return;
  }

  const panel = document.createElement('div');
  panel.className = 'job-panel';
  box.append(panel);

  for (const job of list) {
    const row = document.createElement('div');
    row.className = 'job-row';
    row.onclick = event => {
      if (event.target.closest('button, a, input, select, textarea, .job-acts') || window.getSelection()?.toString()) return;
      openJobCollection(job.id);
    };

    const text = document.createElement('button');
    text.className = 'job-text job-open';
    text.setAttribute('aria-label', `View saved works in ${job.author} · ${job.part}`);
    text.onclick = () => openJobCollection(job.id);
    const who = document.createElement('span');
    who.className = 'job-who';
    who.textContent = `${job.author || 'Download job'} · ${job.part || 'works'}`;
    const how = document.createElement('span');
    how.className = 'job-how';
    /* "unavailable" said nothing about what happened or whether it would
       happen again. A work only counts here once retrying has been given up
       on, so what is left is deleted, locked to members, or an archive that
       stayed broken — and the last reason is shown when the job ends. */
    /* Until the index has been read there is no total to count towards, and
       inventing one — "0 of 0", or a number that grows as pages land and makes
       the bar slide backwards — is worse than saying plainly that the list is
       still being read. */
    /*
     * Three separate things, each said or not on its own: how much, what went
     * wrong, and where it stands. They were one chained expression, so making
     * the count read differently for a record with no total silently took the
     * skipped count, the state and the time down with it — a finished job
     * became the words "36 downloaded" and nothing else.
     */
    /* Unless it has said something of its own. A walk of an index has only a
       page number to report, so the generic line is the best there is; a job
       naming the book it is reading has something better, and being told
       "reading their bookmarks…" over the top of it is the screen guessing
       against evidence. */
    const counting = job.state === 'listing' && !job.total && !job.say;
    /* Where a walk has got to. A job reading an index has no works to count
       yet, and a bookmark reconciliation never has any at all — it reads the
       list and changes what is marked. "0 of 0" was what that looked like. */
    const walking = job.page
      ? `page ${fmt(job.page)}${job.pages ? ` of ${fmt(job.pages)}` : ''}`
      : null;
    /* A total lost by the older fault cannot come back, and "36 of 0" reads as
       a job asked for nothing that did thirty-six anyway. */
    const count = job.source.kind === 'post' && job.open
      ? (job.say || 'Checking thread links…') + (job.total ? ' · ' + resultCounts(job) : '')
      : job.source.kind === 'wips' ? `${job.done} of ${job.total} checked · ${resultCounts(job)}`
      : job.source.kind === 'subscriptions' && job.open
      ? (job.say || (job.state === 'queued' ? 'Subscription check' : 'Reading subscriptions…'))
        + (job.total ? ` · ${fmt(job.waiting)} pending · ${resultCounts(job)}` : '')
      : isEpubJob(job) && job.say ? job.say : counting
      ? (walking ? `reading ${walking}…`
        : job.part === 'works' ? 'reading their works…' : 'reading their bookmarks…')
      /* Work whose outcome is not a number of downloads says what it was. */
      : !job.total && job.say ? job.say
      : !job.total && (job.added || job.failed)
      ? `${job.added} downloaded`
      : `${job.added} of ${job.total}${job.open ? '+' : ''}`;

    const trouble = job.retrying ? ' · archive busy, trying again'
      : job.failed ? ` · ${job.failed} skipped` : '';

    const standing = counting ? ''
      : job.state === 'running' ? (job.parallel ? ' · running now' : ' · downloading')
      : job.state === 'pausing' ? ' · pausing after this request'
      : job.state === 'paused' ? ' · paused'
      : job.state === 'cancelled' ? ' · stopped'
      : job.state === 'listing' ? ' · still reading the list'
      : job.state === 'done' && job.issue ? ' · list incomplete'
      : job.state === 'done' && (job.failed || job.unfinished || job.stopped) ? ` · ${Math.max(job.failed, job.unfinished) + (job.stopped || 0)} need attention`
      : job.state === 'done' ? ` · finished${job.at ? ` ${whenShort(job.at)}` : ''}`
      : job.unfinished ? ` · ${job.unfinished} still to get, will try again`
      : ' · waiting';

    how.textContent = count + trouble + standing + (job.issue ? ` · ${job.issue}` : '');

    /* How far along, as a bar rather than a badge. A pill saying "downloading"
       spends a third of the row restating a word already in the line above it
       and shows nothing about progress; a bar under the text costs two pixels
       of height and answers the actual question at a glance. */
    const track = document.createElement('div');
    track.className = 'job-bar';
    const fill = document.createElement('div');
    if (counting) {
      /* Nothing is known about how far along this is, so the bar says that
         rather than sitting at zero looking stalled. */
      track.classList.add('job-bar-waiting');
    } else {
      fill.style.width = `${job.total ? Math.round((job.done / job.total) * 100) : 0}%`;
      if (job.state !== 'running') fill.classList.add('idle');
    }
    track.append(fill);

    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', `${job.author}: ${job.part}`);
    track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', '100');
    if (!counting && job.total) track.setAttribute('aria-valuenow', String(Math.min(100, Math.round(job.done / job.total * 100))));
    text.append(who, how, track);
    if (job.lastError) {
      const error = document.createElement('p'); error.className = 'job-error-detail';
      error.textContent = `Last error: ${job.lastError}`; text.append(error);
    }
    row.append(text);

    const acts = document.createElement('div');
    acts.className = 'job-acts';
    /* Icons, because these repeat on every row: six words per job would make
       each row three times as wide as the thing it describes. Every one keeps
       its name for anything that is not looking at it. */
    const act = (icon_, label, fn, danger = false) => {
      const b = document.createElement('button');
      b.className = `job-act${danger ? ' job-danger' : ''}`;
      b.setAttribute('aria-label', label);
      b.title = label;
      b.append(icon(icon_, 'ic'));
      if (['Pause', 'Resume', 'Stop'].includes(label) || icon_ === 'play') {
        const caption = document.createElement('span');
        caption.textContent = label.startsWith('Try ') ? 'Retry' : label === 'Ask for this again' ? 'Run again' : label; b.append(caption);
      }
      b.onclick = () => { fn(); paintJobs(); };
      acts.append(b);
    };

    if (job.state === 'running' || job.state === 'listing') {
      act('pause', 'Pause', () => jobs.pause(job.id));
      act('stop', 'Stop', () => jobs.stop(job.id));
    } else if (job.state === 'paused') {
      act('play', 'Resume', () => jobs.resume(job.id));
      act('stop', 'Stop', () => jobs.stop(job.id));
    } else if (job.state === 'queued') {
      act('bolt', 'Prioritise: run this alongside what is going', () => jobs.startNow(job.id));
      act('prev', 'Move up', () => jobs.moveUp(job.id));
      act('next', 'Move down', () => jobs.moveDown(job.id));
    } else if (job.state === 'done' || job.state === 'cancelled') {
      /*
       * Ask for it again.
       *
       * A finished job has emptied its list, so there is usually nothing left
       * to hand back to the runner — which is not a reason to offer nothing.
       * What the job was is enough to work out how to do it again: an author
       * is walked, and the library's own backlog is read off the database.
       */
      if (!isEpubJob(job) && (job.failed || job.unfinished || job.stopped)) {
        act('play', `Try the ${Math.max(job.failed, job.unfinished) + (job.stopped || 0)} that never arrived again`, () => retryJobItems(job.id));
      } else act('play', isEpubJob(job) ? 'Choose EPUBs again' : 'Ask for this again', () => runAgain(job));
    }
    act('trash', 'Delete', () => jobs.remove(job.id), true);
    row.append(acts);
    panel.append(row);
  }
}

/** Whatever was left when the app last closed, minus anything since fetched. */
/*
 * Where the queue lives.
 *
 * It was in web storage, which is where a preference goes. This is not a
 * preference — it is a record of work owed and work done — so it sits beside
 * the works instead: it survives site data being cleared, it travels in a
 * backup, and nothing rebuilds it from a summary on the way back in.
 *
 * Web storage is still read once, so a queue saved by an older version is
 * carried over rather than dropped on the floor.
 */
const QUEUE_KEY = 'queue';
let restoringQueue = false;

function keepQueue() {
  if (restoringQueue) return;
  const list = jobs.save();
  if (isNative && saveMeta(QUEUE_KEY, JSON.stringify(list))) return true;
  save(JOBS_KEY, list);            // no library open, or not the app at all
  return false;
}

function storedQueue() {
  if (isNative) {
    const kept = readMeta(QUEUE_KEY);
    if (kept) {
      try {
        const list = JSON.parse(kept);
        if (Array.isArray(list)) return list;
      } catch { /* unreadable: fall through to what the browser has */ }
    }
  }
  const older = load(JOBS_KEY, []);
  if (older.length && isNative) saveMeta(QUEUE_KEY, JSON.stringify(older));
  return older;
}

function resumeJobs(hold = false) {
  restoringQueue = true;
  try {
  for (const job of storedQueue()) {
    if (job.state === 'done' || job.state === 'cancelled') {
      jobs.restore(job);
      continue;
    }
    const ids = (job.workIds ?? []).map(String);
    /*
     * Which of these are actually downloaded — text and all.
     *
     * This asked whether there was a row for the work, and a listing writes a
     * row for every work it names. So every work still queued, which is a
     * stub by definition, looked like one already held: the remaining list
     * emptied on every launch, the job became a record of nothing with a
     * total of zero, and it never ran again. That is the queue disappearing.
     */
    let left = ids;
    try {
      // A saved copy is precisely what may need updating after a restart.
      if (!['wips', 'subscriptions'].includes(jobSource(job).kind)) {
        const held = heldWithText(ids, { unknownIsHeld: false });
        left = ids.filter((id) => !held.has(id));
      }
    } catch {
      /* Asking is an optimisation; failing to ask is not a reason to abandon
         somebody's queue. The worst it costs is fetching something twice. */
    }
    const originallyPending = new Set(ids), stillPending = new Set(left);
    const items = (job.items ?? []).map(item => originallyPending.has(String(item.workId)) && !stillPending.has(String(item.workId))
      ? { ...item, state: 'downloaded', error: null } : item);
    /*
     * A shelf of books cannot be picked up where it was put down.
     *
     * The loop that reads them lives in the page and dies with it, and the
     * files were chosen through a picker whose permission died with it too.
     * Restored as a live job it would sit there for ever looking busy — and,
     * being open and not a bookmark walk, would be handed to walkAuthor,
     * which would go and ask the archive for the works of somebody called
     * Your EPUBs. It comes back as a record of what it did, and nothing else.
     */
    if (isEpubJob(job)) {
      const says = (Number(job.added) || 0) + (Number(job.failed) || 0);
      if (says > 0 || job.say) {
        jobs.restore({ ...job, items, workIds: [], open: false, state: 'done' });
      }
      continue;
    }

    /* A job with nothing left is a record of one that finished. It goes back
       on the list so the app can still say what it did, rather than opening
       with Nothing waiting and no account of yesterday. */
    if (!left.length && !job.open) {
      /* A record that says nothing is worse than no record: an earlier
         version did not keep the totals, so those rows come back reading
         0 of 0 and then save their zeros back over what they had done. */
      const says = (Number(job.total) || 0) + (Number(job.added) || 0)
        + (Number(job.failed) || 0);
      if (says > 0 || items.length) jobs.restore({ ...job, items, workIds: [], state: 'done' });
      continue;
    }

    const autoHeld = isAutoDownload(job) && (!autoDownloads.state().enabled || autoDownloads.state().paused);
    const id = jobs.restore({ ...job, items, workIds: left, open: Boolean(job.open), ...(hold || autoHeld ? { state: 'paused' } : {}) });

    /*
     * A job that was still reading an index goes back to reading it, from the
     * page after the last one it finished. Closing the app used to lose the
     * walk entirely: what it had already queued was kept, and the pages it
     * had not reached yet were simply forgotten.
     */
    if (job.open && isNative && jobSource(job).kind === 'subscriptions') {
      void runSubscriptions(id);
    } else if (job.open && isNative && jobSource(job).kind === 'post') {
      void readPostLinks(id, job.source.postId);
    } else if (job.open && isNative && signedIn() && jobSource(job).kind === 'history') {
      runHistorySync(id).catch(() => {});
    } else if (job.open && isNative && signedIn() && isBookmarkJob(job)) {
      /* A bookmark walk goes back to the first page rather than the one it
         had reached. Catching up with what is new is a page or two, and
         reading the whole list is the only way the other one can say what has
         been removed — resumed halfway it would decide that everything on the
         pages it never read had been unbookmarked. */
      const again = job.part === BOOKMARKS_ALL.part ? runReconcile : runNewBookmarks;
      again(id).catch(() => {});
    } else if (job.open && isNative && signedIn()) {
      walkAuthor(job.author, {
        listing: job.part, jobId: id,
        fromPage: Math.max(1, Number(job.page) || 0),
        knownPages: job.pages ?? null,
      }).catch(() => {}).finally(() => jobs.seal(id));
    } else if (job.open) {
      jobs.seal(id);          // nothing can carry the walk on, so close it
    }
  }
  } finally { restoringQueue = false; }
  keepQueue();
}

/** Saved image arrivals update the page in place, preserving the reading position. */
const imageCollector = createImageCollector({
  fetchNext: fetchNextImage,
  isCurrent: (workId, chapter) => showing() === 'reader' && !viewingArchive
    && current.workId === workId && current.chapter === chapter,
  proxy: () => prefs.imgurProxy !== false,
  wait: untilDue,
  onImage(out) {
    for (const img of $$('#workskin img[data-remote-src]')) {
      if (img.dataset.remoteSrc !== out.url) continue;
      img.src = `/img/${out.sha256}?recovered=${Date.now()}`;
      img.dataset.stored = '1';
      img.classList.remove('ar-missing-image');
    }
  },
  onProgress(result) {
    $('#reader-images-status').textContent = imageResult(result);
  },
});
async function collectImages(workId) {
  if (!isNative || viewingArchive) return { saved: 0, failed: 0 };
  return imageCollector.start(workId, current.chapter);
}
$('#reader-images').onclick = async () => {
  closeSheet($('#reader-menu'));
  const workId = current.workId, chapter = current.chapter;
  const button = $('#reader-images');
  button.disabled = true;
  try {
    await imageCollector.cancel();
    if (showing() !== 'reader' || current.workId !== workId || current.chapter !== chapter || viewingArchive) return;
    const broken = brokenStoredImages($$('#workskin img'));
    await retryImages(workId, chapter, broken);
    toast('Retrying missing images…');
    const result = await collectImages(workId);
    if (!result.cancelled) {
      toast(imageRetryStatus(result, $$('#workskin img')));
    }
  } catch (e) { toast(e.message); }
  finally { button.disabled = false; }
};

/* ------------------------------------------------------------------ author */

/**
 * Opening a person queues what they have written and what they kept.
 *
 * No buttons: choosing between "their works" and "their bookmarks" is a
 * decision nobody wants to make on the way to reading something, and the
 * answer is always both. Settings is where a download is stopped.
 *
 * What each person had last time is remembered, so opening them again is not
 * a reason to walk their whole index over. The archive prints the totals on
 * their own page — one request answers "has anything changed", where finding
 * out by walking is a page for every twenty works.
 */
const AUTHORS_KEY = 'fanfolio.authors';
const seenAuthors = load(AUTHORS_KEY, {});

let currentAuthor = null;

/**
 * Opening an author shows the author.
 *
 * It used to also start reading their whole index and downloading everything
 * they had written and everything they had bookmarked — for a prolific person,
 * hours of archive, begun by tapping a name. Looking at somebody is not the
 * same as asking for all of them.
 *
 * The work is still one tap and still both halves, because choosing between
 * their works and their bookmarks is a decision nobody wants to make. It is
 * simply a tap that says so.
 */
function openAuthor(name) {
  currentAuthor = name;
  showAuthorAs(name, 'works');
}

/** How many works are recorded as being in one person's bookmark list. */
function bookmarkedByCount(name) {
  if (!nativeStatus().hasDatabase) return 0;
  try {
    const out = JSON.parse(window.ArchiveNative.query(
      'SELECT count(*) AS n FROM bookmarked_by WHERE person = ?', JSON.stringify([String(name)])));
    return Number(out.rows?.[0]?.n ?? 0);
  } catch {
    return 0;
  }
}

/**
 * One person, two ways: what they wrote, or what they liked.
 *
 * A screen rather than the library wearing a hat. The two are the same
 * question asked about the same person, so they are two tabs on one place,
 * and the way to go and read their pages is on both in plain sight.
 */
let authorShowing = { name: null, which: 'works', offset: 0, total: 0 };

function showAuthorAs(name, which) {
  currentAuthor = name;
  go('author', { author: name, which });
  authorShowing = { name, which, offset: 0, total: 0 };
  $('#author-management').open = false;
  paintAuthor();
  loadAuthorWorks(true);
}

/** The name, the two tabs, and what going to the archive would cost. */
function paintAuthor() {
  const { name, which } = authorShowing;
  if (!name) return;
  $('#author-name').textContent = name;
  $('#author-downloads').onclick = () => goToTab('activity');
  paintAuthorCounts(name, which);

  const onBookmarks = which === 'bookmarks';
  $('#author-view-works').classList.toggle('on', !onBookmarks);
  $('#author-view-bookmarks').classList.toggle('on', onBookmarks);
  $('#author-view-works').setAttribute('aria-pressed', String(!onBookmarks));
  $('#author-view-bookmarks').setAttribute('aria-pressed', String(onBookmarks));
  $('#author-view-works').onclick = () => showAuthorAs(name, 'works');
  $('#author-view-bookmarks').onclick = () => showAuthorAs(name, 'bookmarks');

  $('#author-see-all').onclick = () => {
    if (onBookmarks) filterBy('bookmarkedBy', name);
    else filterBy('author', name);
  };

  $('#author-known').textContent ||= 'Nothing recorded yet. Checking this library…';

  /*
   * This half, or both.
   *
   * Both is the usual want. But somebody who follows a writer for their own
   * fic and not their reading — or the other way round — was made to fetch
   * twice as much archive as they asked for, and it is hours either way. The
   * two halves are already separate jobs, so offering them separately costs
   * nothing but two words.
   */
  const asking = [
    [$('#author-sync-this'), [which],
      onBookmarks ? 'Sync their bookmarks' : 'Sync their works'],
    [$('#author-sync-both'), ['works', 'bookmarks'], 'Sync both'],
  ];
  for (const [button, parts, label] of asking) {
    /*
     * The button follows the job, not a flag set when it was pressed.
     *
     * It used to disable itself in its own click handler, which meant the
     * state lived nowhere: switching to the other tab and back repainted the
     * screen, the handler had not run this time, and a sync already queued
     * offered itself again as though nothing had happened.
     */
    const going = parts.map((part) => authorJob(name, part)).filter(Boolean);
    button.disabled = going.length > 0;
    button.textContent = going.length ? sayJob(going) : label;
    button.onclick = () => {
      if (!signedIn()) { showAccountForDownloads(); return; }
      catchUpOn(name, parts);
      toast(`Reading ${name}'s ${parts.join(' and ')}`);
      paintAuthor();
    };
  }

  /* The other direction: somebody you do not want to read at all. */
  const rid = $('#author-block');
  rid.disabled = false;
  rid.textContent = 'Delete works and block author';
  rid.onclick = () => askToBlock(name);
}

let authorCountsRequest = 0;
async function paintAuthorCounts(name, which) {
  const request = ++authorCountsRequest;
  const params = new URLSearchParams({ limit: '1', state: 'all' });
  params.set(which === 'bookmarks' ? 'bookmarkedBy' : 'author', name);
  try {
    const [known, held] = await Promise.all([
      api(`/api/works?${params}`), api(`/api/works?${params}&availability=held`),
    ]);
    if (request !== authorCountsRequest || authorShowing.name !== name || authorShowing.which !== which) return;
    $('#author-known').textContent = `${fmt(known.total)} ${which === 'bookmarks' ? 'bookmarked works recorded' : 'works known'} · ${fmt(held.total)} downloaded.`;
    if (!known.total) $('#author-known').textContent += ' Sync to discover their archive list.';
  } catch {
    if (request === authorCountsRequest) $('#author-known').textContent = 'Could not count local works. You can still browse or sync.';
  }
}

/**
 * A walk of this person's pages that is already in the queue.
 *
 * Done and cancelled do not count: a job that has finished is a receipt
 * rather than work in hand, and refusing to read somebody's index again
 * because it was read once is not a queue, it is a lock.
 */
const authorJob = (name, part) => jobs.list().find(
  (j) => j.author === name && j.part === part
    && j.state !== 'done' && j.state !== 'cancelled');

/** What a queued walk is doing, in the words the Activity screen uses. */
function sayJob(going) {
  const job = going[0];
  if (going.length > 1) return 'Both are queued';
  if (job.state === 'paused' || job.state === 'pausing') return 'Paused';
  if (job.open) return 'Reading their index…';
  if (job.total) return `Downloading ${job.added ?? 0} of ${job.total}`;
  return 'Queued';
}

/**
 * The shelf itself, asked for directly rather than by moving the library.
 *
 * The library's own filters are left exactly as they were: opening a person
 * is not a reason to throw away what somebody had narrowed to, and going back
 * should find the library as they left it.
 */
let loadingAuthor = false;
let authorRequest = 0;

async function loadAuthorWorks(reset = false) {
  const { name, which } = authorShowing;
  if (!name || (loadingAuthor && !reset)) return;
  const request = ++authorRequest;
  loadingAuthor = true;
  if (reset) { authorShowing.offset = 0; $('#author-works').textContent = ''; }
  $('#author-more').textContent = 'Loading…';
  try {
    const params = new URLSearchParams({
      sort: which === 'bookmarks' ? 'added' : 'updated',
      state: 'all',
      limit: '50',
      offset: String(authorShowing.offset),
    });
    if (which === 'bookmarks') params.set('bookmarkedBy', name);
    else params.set('author', name);

    const { works, total: n } = await api(`/api/works?${params}`);
    if (request !== authorRequest) return;
    authorShowing.total = n;
    const box = $('#author-works');
    for (const w of works) box.append(workRow(w));
    authorShowing.offset += works.length;

    if (authorShowing.offset < n) {
      $('#author-more').textContent = '';
      const more = document.createElement('button');
      more.className = 'ghost';
      more.textContent = `Show more (${fmt(n - authorShowing.offset)} left)`;
      more.onclick = () => loadAuthorWorks();
      $('#author-more').append(more);
    } else {
      $('#author-more').textContent = n
        ? `${fmt(n)} in all`
        : (which === 'bookmarks'
          ? 'Nothing of theirs listed here yet.'
          : 'Nothing of theirs here yet.');
    }
  } catch (e) {
    if (request === authorRequest) $('#author-more').textContent = String(e.message ?? e);
  } finally {
    if (request === authorRequest) loadingAuthor = false;
  }
}

/**
 * Everything solely by one person.
 *
 * Solely, because a work with somebody else's name on it is not only theirs
 * to remove — the same rule that decides what blocking hides. Read as rows
 * and filtered by the shared test rather than matched in SQL, so the answer
 * does not depend on how the JSON happened to be spaced when it was written.
 */
function worksSolelyBy(name) {
  if (!nativeStatus().hasDatabase) return [];
  const only = new Set([String(name)]);
  try {
    const out = JSON.parse(window.ArchiveNative.query(
      "SELECT work_id, title, authors, words FROM works WHERE authors LIKE ? ESCAPE '\\'",
      JSON.stringify([worksByPattern(name)])));
    return (out.rows ?? []).filter((r) => isHidden(r.authors, only));
  } catch {
    return [];
  }
}

/**
 * Getting rid of somebody, asked about once and plainly.
 *
 * The two halves are one act because they answer one want: not this person.
 * Blocking alone leaves their work in the library; deleting alone leaves the
 * next sync free to fetch it all back. Said with a count and a length,
 * because "47 works" is a number somebody can weigh and a name is not.
 */
let blockTarget = null;

function askToBlock(name) {
  blockTarget = { name, works: worksSolelyBy(name) };
  const n = blockTarget.works.length;
  const words = blockTarget.works.reduce((sum, w) => sum + (Number(w.words) || 0), 0);
  $('#block-who').textContent = name;
  $('#block-what').textContent = n
    ? `${fmt(n)} work${n === 1 ? '' : 's'} solely theirs`
      + (words ? `, ${fmt(words)} words` : '') + ', will be deleted.'
    : 'Nothing of theirs is downloaded, so nothing will be deleted.';
  openSheet($('#block-dialog'));
}

$('#block-go').onclick = async () => {
  const target = blockTarget;
  if (!target) return;
  const button = $('#block-go');
  button.classList.add('is-busy');
  try {
    if (target.works.length) await deleteWorks(target.works.map((w) => w.work_id));
    for (const w of target.works) folio.forget(w.work_id);
    await blockAuthor(target.name);
    forgetBlocked();
    closeSheet($('#block-dialog'));
    blockTarget = null;
    toast(target.works.length
      ? `${fmt(target.works.length)} deleted. ${target.name} is blocked.`
      : `${target.name} is blocked.`);
    tick('commit');
    /* The library was filtered to a person who is no longer shown, so it
       would be an empty screen with their name on it. */
    view.author = [];
    currentAuthor = null;
    save(VIEW_KEY, view);
    paintActiveFilters();
    await refresh({ works: true, force: true });
    loadMore(true);
  } catch (e) {
    toast(e.message);
  } finally {
    button.classList.remove('is-busy');
  }
};

async function catchUpOn(name, parts = ['works', 'bookmarks']) {
  /* Orphaning keeps the work and loses the author on purpose: the pseud page
     404s even though the byline still links to it. Queueing a walk here would
     spend a request to be told no, every time one of these is opened. */
  if (isOrphan(name)) {
    setJobError(`${name}: this work was orphaned, so there is no author page to read`);
    paintJobs();
    return;
  }

  /*
   * Both jobs go up before anything is asked of the archive.
   *
   * Knowing what is in them takes two paced requests — the profile, then the
   * first page of the index — and a queue that shows nothing until then looks
   * like a tap that did not register, at exactly the moment somebody is
   * watching to see whether it did. They stand there saying they are reading
   * the list, and fill in as it is read.
   */
  const opened = {};
  for (const part of parts) {
    opened[part] = jobs.add({ author: name, part, workIds: [], open: true });
  }
  const closeAll = () => { for (const id of Object.values(opened)) jobs.seal(id); };

  let counts;
  try {
    counts = parseUserCounts(await archivePage(authorProfileUrl(name)));
  } catch (e) {
    setJobError(`${name}: ${e.message}`, opened[parts[0]]);
    for (const id of Object.values(opened)) jobs.note(id, { issue: e.message });
    closeAll();
    return;
  }

  const seen = seenAuthors[name] ?? {};
  for (const part of parts) {
    /* Whose page is on screen has nothing to say about a job somebody asked
       for. It used to end the walk here, so browsing to anyone else abandoned
       the download you had just started. */
    if (jobs.isStopped(opened[part])) { closeAll(); return; }
    const total = counts[part];
    /*
     * A count is a cheap first question and a poor last one.
     *
     * Remembering only how many there were meant an author who deleted one
     * work and posted another still had the number the app remembered, so it
     * concluded nothing had changed and never saw the new one. The same for
     * bookmarks: remove one, add one, same total, invisible.
     *
     * So the count decides whether to walk the whole index, and the first
     * page — one request — decides whether even that is needed, by comparing
     * the newest thing on it with the newest thing last time.
     */
    const before = seen[part];
    const knownCount = typeof before === 'number' ? before : before?.n;
    const knownTop = typeof before === 'number' ? null : before?.top ?? null;
    const unchangedCount = total != null && knownCount === total;

    try {
      const walked = await walkAuthor(name, {
        listing: part, jobId: opened[part],
        stopIfTopIs: unchangedCount ? knownTop : null,
        /* Where an interrupted walk left off, so this one carries on. */
        fromPage: Math.max(1, Number(before?.nextPage) || 1),
        knownPages: before?.pages ?? null,
      });
      /*
       * Only a walk that reached the end may say the listing was checked. An
       * interrupted one records how far it got instead, so opening the author
       * again carries on rather than trusting a fingerprint for pages nobody
       * read.
       */
      seenAuthors[name] = {
        ...(seenAuthors[name] ?? {}),
        [part]: walked?.complete
          ? { n: total, top: walked?.top ?? knownTop ?? null }
          : { n: null, top: null, nextPage: (walked?.reached ?? 0) + 1,
              pages: walked?.pages ?? null },
      };
      save(AUTHORS_KEY, seenAuthors);
    } catch {
      // recorded for settings; the other half still gets its turn
    }
    jobs.seal(opened[part]);
  }
}

/**
 * Read one of a person's indexes and queue whatever is missing.
 *
 * Queued as each page lands rather than after the whole walk: an index is read
 * a page at a time with a pause between, so waiting for the end means minutes
 * of an app that looks like it has done nothing.
 */
async function walkAuthor(name, { listing = 'works', jobId = null,
                                  fromPage = 1, knownPages = null,
                                  stopIfTopIs = null } = {}) {
  /* Blocking means never fetching them again, and a walk is the largest way
     of fetching somebody there is. Refused here rather than only at the
     button, because a job restored after a restart comes back through this. */
  if (blockedNames().has(String(name))) {
    setJobError(`${name} is blocked, so nothing of theirs was read`);
    return { complete: false, reached: 0, pages: null, top: null };
  }
  const source = jobId === null ? null : jobSource(jobs.details(jobId) ?? {});
  const url = source?.kind === 'bookmark-list'
    ? (_name, page) => bookmarkListPage(source, page)
    : listing === 'works' ? authorWorksUrl : authorBookmarksUrl;

  const keep = (works) => {
    saveStubs(asStubs(works));
    /* Whose list this is, in the same pass that saves the descriptions. The
       fact was always on the page being read and was simply thrown away, so
       "ann's bookmarks" could not be asked of the library at all. No extra
       requests, and nothing about what downloads or when. */
    if (listing === 'bookmarks') {
      noteBookmarkedBy(name, works.map((w) => String(w.workId)).filter(Boolean))
        .catch(() => { /* a record of taste is not worth failing a walk over */ });
    }
    const missing = needsFetching(works);
    if (!missing.length) return;
    if (jobId === null) jobId = jobs.add({ author: name, part: listing, workIds: missing });
    else jobs.append(jobId, missing);
  };

  try {
    /* Resuming: the total was written down last time, so the first page does
       not have to be read again just to learn it. */
    if (jobId !== null && !(await jobs.waitUntilRunnable(jobId))) {
      return { complete: false, reached: Math.max(0, fromPage - 1), pages: knownPages, top: null };
    }
    let pages = knownPages;
    let top = null;
    if (fromPage <= 1 || pages == null) {
      const first = parseListing(await archivePage(url(name, fromPage), { jobId, onWait: showDownloadWait }));
      pages = first.pagination?.total ?? 1;
      top = first.works?.[0]?.workId != null ? String(first.works[0].workId) : null;
      /* The count said nothing had changed and the newest one agrees, so the
         rest of the index is what it was. One request rather than none, and
         far fewer than walking all of it. */
      if (stopIfTopIs && top && top === stopIfTopIs) return { complete: true, top, pages };
      keep(first.works);
      if (jobId !== null) jobs.note(jobId, { page: fromPage, pages });
      // Reading the next page should never wait on the library UI.
      freshenSoon();
    }

    /* A page that will not come after several tries is one page. Carrying on
       collects the rest, and the author's totals are deliberately not recorded
       unless every page was read, so opening them again finishes the job
       rather than believing it is already done. */
    /*
     * Whether the whole index was read, which is not the same as the loop
     * ending. Walking away stopped it and it returned like any other success,
     * so the count and the newest work were written down as current — and the
     * seventy-seven pages nobody had looked at were never asked for again,
     * because next time the fingerprint would match.
     */
    let complete = true;
    let missed = 0;
    let reached = Math.max(1, fromPage);
    for (let page = Math.max(2, fromPage + 1); page <= pages; page++) {
      /* The job decides, and Pause is honoured here as it is in the
         downloading — reading an index is the most network of all, so it is
         the last thing that should be exempt from being told to stop. */
      if (jobId !== null && !(await jobs.waitUntilRunnable(jobId))) {
        complete = false;
        break;
      }
      try {
        keep(parseListing(await archivePage(url(name, page), { jobId, onWait: showDownloadWait })).works);
        reached = page;
        if (jobId !== null) jobs.note(jobId, { page, pages });
      } catch (e) {
        complete = false;
        missed++;
        setJobError(`${name} · ${listing}: page ${page} of ${pages} — ${e.message}`, jobId);
      }
    }
    if (missed) throw new Error(`${missed} of ${pages} pages could not be read`);
    return { complete, top, pages, reached };
  } catch (e) {
    /* Kept for settings. "The archive answered 500" over a shelf is a sentence
       the reader cannot act on while doing something else. */
    setJobError(`${name} · ${listing}: ${e.message}`, jobId);
    if (jobId !== null) jobs.note(jobId, { issue: e.message });
    throw e;
  }
}

const asStubs = (works) => works.map((w) => ({
  workId: w.workId,
  title: w.title ?? null,
  authors: JSON.stringify(w.authors ?? []),
  summary: w.summary ?? null,
  rating: w.rating ?? null,
  language: w.language ?? null,
  complete: Boolean(w.complete),
  words: w.words ?? 0,
  chapters: w.chapters ?? 0,
  chaptersPlanned: w.chaptersPlanned ?? null,
  kudos: w.kudos ?? 0,
  bookmarkCount: w.bookmarkCount ?? 0,
  hits: w.hits ?? 0,
  tags: {
    fandom: w.fandoms ?? [], relationship: w.relationships ?? [],
    character: w.characters ?? [], freeform: w.freeform ?? [],
    warning: w.warnings ?? [], category: w.categories ?? [],
  },
}));



/* -------------------------------------------------------------------- sync */

/**
 * Bring the library up to date with the archive, from here.
 *
 * This only ever existed as a script on a laptop, so a bookmark made on the
 * archive stayed invisible until somebody ran a tool and carried a database
 * across. It walks the bookmark pages until they stop saying anything new —
 * they are listed newest first, so that is usually one page — and fetches
 * whatever is missing.
 *
 * Slow on purpose. Everything goes through one pacer, because an app that
 * walks somebody's bookmarks impatiently gets their account limited and they
 * will not know why.
 */
/*
 * A bookmark sync is a job like any other.
 *
 * It was two module flags and a line of status text on the settings screen.
 * So it could not be paused, it did not survive closing the app, it left no
 * record of what it had done, and — because the notification that keeps
 * Android from killing this app is driven by the queue — a bookmark walk
 * running on its own told the system nothing at all. A full reconciliation
 * is tens of minutes of paced requests. That is exactly the work the
 * notification exists for, and it was the one kind that never raised it.
 *
 * Two jobs, because they are two different undertakings: catching up with
 * what is new, and reading the whole list to find what is gone.
 */
/**
 * A shelf of books read off files, as a job like any other.
 *
 * It is work with a beginning and an end that somebody wants to watch, which
 * is what the Activity screen is for — and reading two hundred EPUBs takes
 * long enough that a button which simply goes quiet is a button nobody trusts.
 */
const EPUB_JOB = { author: 'Your EPUBs', part: 'reading them in' };

const isEpubJob = (j) => j.author === EPUB_JOB.author;

/**
 * Whether books are being read in *now*, in this run of the app.
 *
 * Not whether a job looks live. The queue drives downloads, and this is not
 * one — the loop that reads the files is here, in the page, and dies with it.
 * A job left behind by a previous run therefore looks live for ever, which is
 * how the button that opens the picker turned into a button that goes to
 * Activity and nothing else.
 */
let readingEpubs = false;
let personalReady;

async function repairEdition(old, book) {
  // Home is interactive while a large library is still loading annotations.
  // A failed or incomplete restore must never turn into a partial merge.
  await personalReady;
  const id = book.workId;
  const shift = book.frontMatter.length;
  const [target] = await sqlAsync(`SELECT w.has_text,w.chapter_count,r.chapter FROM works w
    LEFT JOIN reading r ON r.work_id=w.work_id WHERE w.work_id=?`, [id]);
  const count = (target?.has_text && target.chapter_count) || book.chapters.length;
  // Opening a title page must never reset progress in an existing archive copy.
  const localChapter = positions[old]?.chapter ?? (await sqlAsync(
    'SELECT chapter FROM reading WHERE work_id=?', [old]))[0]?.chapter;
  const useLocal = !target?.chapter || (localChapter > shift && localChapter - shift > target.chapter);
  const rebased = remapEpubRecords(old, id, shift, count, workspace, positions, records, useLocal, target?.chapter);
  const result = saveEpub({ ...payloadFromEpub(book, book.title), legacyId: old,
    readerCount: count, hasClosingPage: book.hasClosingPage, useLocal, frontMatter: book.frontMatter, rebased });

  // Only update the live reader after the database transaction commits.
  for (const [key, value] of Object.entries(rebased)) {
    if (key === 'workspace') Object.assign(workspace, value);
    else if (key === 'anchor:' + id) positions[id] = value;
    else if (records.has(key)) Object.assign(records.get(key), value);
  }
  delete positions[old];
  save(POS_KEY, positions);
  if (records.delete('custom:' + old)) records.set('custom:' + id, { id });
  if (currentWork?.work_id === old) currentWork = null;
  for (const place of [nowReading, current, ...stack.entries.map(e => e.params)]) {
    if (place?.workId !== old) continue;
    place.workId = id;
    if (place.chapter) place.chapter = Math.min(count, Math.max(1, useLocal ? place.chapter - shift : target.chapter));
  }
  if (rebased.workspace) folio.refreshTabs();
  paintNowReading();
  return result;
}

$('#repair-epubs').onclick = async () => {
  if (!isNative) { toast('EPUB repair needs the app'); return; }
  if (readingEpubs) { toast('Already processing books'); return; }
  readingEpubs = true;
  const button = $('#repair-epubs');
  const status = $('#repair-state');
  button.disabled = true;
  status.hidden = false;
  status.textContent = 'Checking imported books…';
  let fixed = 0, merged = 0, failed = 0, checked = 0, after = '';
  try {
    for (;;) {
      const batch = await sqlAsync(`SELECT w.work_id FROM works w JOIN chapters c ON c.work_id=w.work_id
        AND c.number=1 WHERE w.work_id GLOB 'epub-*' AND w.work_id>? AND w.source='epub'
        AND substr(c.html,1,1024) LIKE '%archiveofourown.org/works/%' ORDER BY w.work_id LIMIT 50`, [after]);
      if (!batch.length) break;
      for (const { work_id: old } of batch) {
        after = old;
        status.textContent = 'Checking book ' + (++checked) + ' · ' + fixed + ' repaired';
        await wait(0);
        try {
          const book = await storedEdition(sqlAsync, old);
          if (!book) continue;
          const result = await repairEdition(old, book);
          fixed++;
          if (result.kept === 'version') merged++;
        } catch (e) {
          failed++;
          console.warn('EPUB repair failed', e.message);
        }
      }
    }
    status.textContent = fixed || failed
      ? fixed + ' repaired · ' + merged + ' merged with saved copies' + (failed ? ' · ' + failed + ' failed' : '')
      : 'No matching EPUBs need repair.';
    if (fixed) await refresh({ works: true, force: true });
  } catch (e) {
    status.textContent = 'Could not finish checking books. ' + e.message;
  } finally {
    readingEpubs = false;
    button.disabled = false;
  }
};

/**
 * Bring in a shelf of EPUBs.
 *
 * Nothing is asked of the archive. Where the library already holds the work
 * from the archive, the book is kept as a version of it — the archive's copy
 * has the chaptering, the tags and the notes an exporter drops. Where it does
 * not, the book is the work, marked as having come from a file, and the first
 * time that work is fetched the ordinary refetch archives the EPUB as a
 * version without being asked to.
 */
async function bringInEpubs(count) {
  if (!count) { toast('No books chosen'); return; }
  if (readingEpubs) { toast('Already reading books in'); return; }

  readingEpubs = true;
  /* Whatever happens in here, this run of the app stops thinking books are
     being read in. A flag left true is a picker that can never be opened
     again until the app is restarted. */
  try {
    const job = jobs.add({ ...EPUB_JOB, workIds: [], open: true });
    goToTab('activity');

    let added = 0;
    let versioned = 0;
    const failed = [];

    for (let at = 0; at < count; at++) {
      if (jobs.isStopped(job)) break;
      const name = pickedEpubName(at) || `book ${at + 1}`;
      const where = `${at + 1} of ${count}`;

      /* A file name first, because that is all there is to go on until the
         book has been opened — and on a cloud drive it is "Copy of
         Afterthought.epub", which says very little. */
      jobs.note(job, { say: `${where} · reading ${name}` });
      /* A breath, so the line is on the screen before the book is opened.
         Reading a long one is a second or two of held page otherwise, and the
         indicator would always be a book behind. */
      await wait(0);
      try {
        const bytes = readPickedEpub(at);
        if (!bytes) throw new Error('could not be read');
        const book = await parseEpub(bytes);

        /* And what the book turns out to be, as soon as it is known. Watching
           a shelf go in should say which work is going in, not which file. */
        jobs.note(job, { say: `${where} · ${saidOf(book, name)}` });

        const payload = payloadFromEpub(book, name);
        const localId = 'epub-' + localIdFor(book, name);
        const old = book.frontMatter && await storedEdition(sqlAsync, localId);
        const repaired = old && old.workId === book.workId && await repairEdition(localId, old);
        const identical = repaired && old.chapters.length === book.chapters.length
          && old.chapters.every((c, i) => c.html === book.chapters[i].html && c.title === book.chapters[i].title);
        const out = identical ? repaired : saveEpub(payload);
        if (book.cover && !records.has('custom:' + payload.workId)) {
          try { await customCover(payload.workId, new Blob([book.cover.bytes], { type: book.cover.type })); }
          catch { /* Keep the illustrated fallback for invalid embedded images. */ }
        }
        jobs.record(job, { workId: payload.workId, title: book.title || name,
          state: out.kept === 'version' ? 'version' : 'downloaded' });
        if (out.kept === 'version') versioned++; else added++;
        jobs.note(job, {
          say: `${where} · ${saidOf(book, name)} — `
            + (out.kept === 'version' ? 'kept as a version' : 'added'),
        });
      } catch (e) {
        failed.push(`${name}: ${e.message ?? e}`);
        jobs.note(job, { say: `${where} · ${name} — could not be read` });
      }
      /* Between books, so a long shelf does not hold the page still. The
         archive is not involved, so there is nothing to pace — this is only
         room for the screen to draw. */
      await wait(0);
    }

    /* Said as a sentence rather than as three numbers, because two of them are
       nearly always nought and "0 added" on its own reads as failure when what
       happened was the library already having every one of them. */
    const said = [];
    if (added) said.push(`${added} added`);
    if (versioned) {
      said.push(`${versioned} kept as ${versioned === 1 ? 'a version' : 'versions'}`);
    }
    if (failed.length) said.push(`${failed.length} could not be read`);
    jobs.note(job, { say: said.length ? said.join(', ') : 'nothing to bring in' });
    jobs.seal(job);
    if (failed.length) setJobError(`${EPUB_JOB.author}: ${failed[0]}`, job);
    await refresh({ works: true, force: true });
    paintJobs();
  } finally {
    readingEpubs = false;
  }
}

/** A book, as a person would name it: what it is called and who wrote it. */
function saidOf(book, name) {
  const title = book.title || String(name).replace(/\.epub$/i, '');
  const by = (book.authors ?? []).join(', ');
  return by ? `${title} — ${by}` : title;
}

/**
 * What an EPUB becomes on its way into the library.
 *
 * The same shape a fetched work takes, so the library writes it with the same
 * statements. A book with no work id in it was not exported from the archive
 * — a gift, something written elsewhere — and is given one of its own, marked
 * so nothing later mistakes it for an archive work that has gone missing.
 */
function payloadFromEpub(book, name) {
  const tags = {};
  if (book.fandoms?.length) tags.fandom = book.fandoms;
  if (book.relationships?.length) tags.relationship = book.relationships;
  if (book.characters?.length) tags.character = book.characters;
  if (book.freeform?.length) tags.freeform = book.freeform;
  if (book.warnings?.length) tags.warning = book.warnings;
  if (book.categories?.length) tags.category = book.categories;
  if (book.series?.length) tags.series = book.series;
  if (!Object.keys(tags).length && book.subjects?.length) tags.freeform = book.subjects;

  return {
    workId: String(book.workId ?? `epub-${localIdFor(book, name)}`),
    title: book.title ?? name.replace(/\.epub$/i, ''),
    authors: JSON.stringify(book.authors ?? []),
    summary: book.summary ?? null,
    rating: book.rating ?? null,
    language: book.language ?? null,
    published: book.published ?? null,
    updated: book.updated ?? null,
    complete: Boolean(book.complete),
    words: book.words ?? 0,
    chaptersPlanned: book.chaptersPlanned ?? null,
    skin_css: null,
    kudos: book.kudos ?? null,
    bookmarkCount: book.bookmarkCount ?? null,
    hits: book.hits ?? null,
    /* When this copy was taken, which the book knows and today does not.
       A sync compares it against the date the archive says the work last
       changed — so stamping an export from March with today's date says the
       copy is current and quietly stops the work ever being fetched again. */
    downloadedAt: book.downloadedAt ?? null,
    /* The author's last word. There is a column for it and nothing was
       putting anything in it. */
    endNotesHtml: book.endNotesHtml ?? null,
    tags,
    chapters: (book.chapters ?? []).map((c) => ({
      title: c.title ?? null,
      html: c.html ?? '',
      text: c.text ?? '',
      words: c.words ?? 0,
    })),
  };
}

/**
 * An id for a book the archive never had.
 *
 * From what the book says it is rather than from what the file is called.
 * A shelf downloaded from a cloud drive arrives as "Copy of Afterthought.epub"
 * and the same shelf downloaded again arrives as "Copy of Afterthought (1)",
 * which by the file's name are two different works and by any other reading
 * are one. Title and author are what the book claims to be, and two books
 * claiming the same are the same book.
 */
function localIdFor(book, name) {
  const said = `${book.title ?? name}|${(book.authors ?? []).join(',')}`;
  let hash = 0;
  for (const ch of said) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash.toString(36);
}

const runningHistory = new Set();
async function syncHistory() {
  if (!isNative) { toast('History syncing needs the Android app'); return; }
  if (!signedIn()) { showAccountForDownloads(); return; }
  if (jobs.list().some(j => jobSource(j).kind === 'history' && j.open && !['done', 'cancelled'].includes(j.state))) {
    toast('History sync is already queued'); goToTab('activity'); return;
  }
  try {
    const user = await whoAmI();
    const previous = readMeta('history-user');
    if (previous && previous !== user) throw new Error(`This library has AO3 history for ${previous}. Sign in to that account to update it.`);
    saveMeta('history-user', user);
    const id = jobs.add({ author: 'Your AO3 history', part: 'visit counts', source: { kind: 'history', user }, workIds: [], open: true });
    goToTab('activity');
    await runHistorySync(id);
  } catch (e) { toast(e.message); }
}

async function runHistorySync(id) {
  if (runningHistory.has(id)) return;
  runningHistory.add(id);
  const status = $('#history-sync-status');
  try {
    if (!(await jobs.waitUntilRunnable(id))) return;
    const job = jobs.list().find(j => j.id === id);
    const user = await whoAmI();
    if (jobSource(job).user !== user) throw new Error('Sign in to the AO3 account that started this history sync.');
    const out = await walkHistory({
      fromPage: Math.max(1, Number(job.page || 0) + 1),
      waitUntilRunnable: () => jobs.waitUntilRunnable(id),
      fetchPage: async page => {
        const html = await archivePage(historyUrl(user, page));
        if (signedInUser(html) !== user) throw new Error('AO3 history needs your signed-in session. Sign in again and retry.');
        const listing = parseListing(html);
        if (listing.works.length && listing.works.every(w => w.visits == null)) throw new Error('AO3 did not provide visit counts on this history page. Counts already saved were kept.');
        return listing;
      },
      savePage: works => {
        const gone = deletedAmong(works.map(w => w.workId));
        const allowed = works.filter(w => !gone.has(String(w.workId)) && !isHidden(w.authors, blockedNames()));
        saveStubs(asStubs(allowed));
        return saveHistory(allowed, new Date().toISOString());
      },
      onProgress: ({ page, pages, checked }) => {
        const say = `History page ${page} of ${pages} · ${fmt(checked)} visit counts updated this run`;
        jobs.note(id, { page, pages, say }); status.textContent = say;
      },
    });
    const say = out.complete ? `AO3 history synced · ${fmt(out.checked)} visit counts updated this run` : 'History sync stopped. Counts already saved were kept.';
    jobs.note(id, { say }); status.textContent = say;
    if (out.complete) saveMeta('history-synced-at', new Date().toISOString());
    await refresh({ works: true, force: true });
  } catch (e) {
    jobs.note(id, { issue: e.message, say: e.message }); status.textContent = e.message;
  } finally { runningHistory.delete(id); jobs.seal(id); keepQueue(); }
}
$('#sync-history').onclick = syncHistory;

const BOOKMARKS_NEW = { author: 'Your bookmarks', part: 'new ones' };
const BOOKMARKS_ALL = { author: 'Your bookmarks', part: 'the whole list' };

const isBookmarkJob = (j) => j.author === BOOKMARKS_NEW.author;

/** The bookmark job now going, if there is one. */
const liveBookmarkJob = () => jobs.list().find(
  (j) => isBookmarkJob(j) && j.state !== 'done' && j.state !== 'cancelled');

/**
 * A bookmark list being read right now.
 *
 * What has to be prevented is two walks at once, not two of anything. A sync
 * that has found four hundred new bookmarks spends the next few hours
 * downloading them, and greying out "check for new bookmarks" for all of it
 * would be the app refusing a perfectly reasonable question because it is
 * busy with the answer to the last one. `open` is true exactly while a list
 * is being read, pause included, and false the moment the walk seals it.
 */
const walkingBookmarks = () => jobs.list().find(
  (j) => isBookmarkJob(j) && j.open && j.state !== 'done' && j.state !== 'cancelled');

/* The buttons follow the job rather than a flag, so they are right after a
   restart, after a pause from the notification, and after a stop from the
   Activity screen — none of which the settings screen knows about. */
function paintSyncButtons() {
  const walking = walkingBookmarks();
  $('#sync-now').disabled = Boolean(walking);
  $('#sync-all').disabled = Boolean(walking);
  $('#sync-stop').hidden = !liveBookmarkJob();
}

const syncSay = (text) => {
  const el = $('#sync-status');
  el.hidden = false;
  el.textContent = text;
};

const wait = (ms) => untilDue(ms);

/*
 * One page from the archive, asked for again if the archive was the problem.
 *
 * A 5xx here is Cloudflare reporting that the archive's own origin did not
 * answer it, and it is common enough to see on a first request and gone on
 * the next — checked directly: the same address, seconds apart, answered 200
 * and then 525. Treating that as a refusal was costing whole walks. An
 * author with 44 works is three pages, and a listing page that threw took the
 * pages after it with it, so the queue was quietly short by twenty works and
 * nothing said so.
 *
 * A 4xx is the archive answering, and is not asked again.
 */
/*
 * One pace for everything the app asks of the archive.
 *
 * There were five clocks. A walk reading somebody's index, a job downloading
 * works, a bookmark sync, and any job told to start now alongside the others
 * each waited its own half minute — so four things running together made a
 * request every seven seconds while every one of them believed it was making
 * one every twenty-eight. Nothing coordinated them, and the archive sees the
 * total, not the intent.
 *
 * So: one queue for turns, one memory of when the last request went, and a
 * cool-off that everything honours when the archive says to slow down.
 */
let archiveTurn = Promise.resolve();
const savedPacing = load('archive.pacing', {});
let lastArchiveAt = Number(savedPacing.lastArchiveAt) || 0;
let coolUntil = Number(savedPacing.coolUntil) || 0;
const keepPacing = () => save('archive.pacing', { lastArchiveAt, coolUntil });

/** The archive asked for room. Everything waits, not just whoever was told. */
function slowDown(ms = 5 * 60_000) {
  coolUntil = Math.max(coolUntil, Date.now() + ms);
  keepPacing();
  if (showing() === 'activity') paintDownloadStatus();
}

// This also catches single-work reads outside a background job. The adapter
// publishes the server's wait before resolving the failed request.
window.addEventListener('archive-rate-limit', event => slowDown(event.detail));

/*
 * The one wait that everything asked of the archive passes through — and the
 * one place a backgrounded page goes quiet.
 *
 * A wake lock keeps the processor awake; it says nothing about the browser
 * engine, which throttles a page's own timers once it is not being looked at.
 * So the queue did not die when the app went away. It went to sleep on this
 * line and was never woken, which looks exactly like dying and is worse,
 * because the notification sits there claiming work is happening.
 *
 * The shell is awake and holding a service open, so the shell keeps the time:
 * a tick from outside resolves any wait that is already due. The page's own
 * timer still does the job whenever it is allowed to, and the tick is only
 * ever a second opinion — nothing runs early because of it.
 */
function sampleDownloads() {
  try {
    downloadDiagnostic('queue', diagnosticQueue(jobs.list(), waitingOnTheArchive,
      coolUntil, lastDownloadProgress, document.hidden));
  } catch { /* Diagnostic sampling must not interrupt the native tick. */ }
}
window.addEventListener('error', (event) => downloadDiagnostic('js_error', diagnosticError(event)));
window.addEventListener('unhandledrejection', (event) => downloadDiagnostic('js_rejection', diagnosticError(event)));
document.addEventListener('visibilitychange', () => {
  downloadDiagnostic('visibility', { hidden: document.hidden });
  sampleDownloads();
});

const waitingOnTheArchive = new Set();

function untilDue(ms) {
  return new Promise((resolve) => {
    const entry = { due: Date.now() + ms, resolve, timer: null };
    entry.timer = setTimeout(() => { waitingOnTheArchive.delete(entry); resolve(); }, ms);
    waitingOnTheArchive.add(entry);
  });
}

/** The shell, saying time has passed. Only what is already owed goes. */
let lastDiagnosticSample = 0;
window.__tick = () => {
  pollArchiveRequests();
  const now = Date.now();
  if (now - lastDiagnosticSample >= 60000) { lastDiagnosticSample = now; sampleDownloads(); }
  for (const entry of [...waitingOnTheArchive]) {
    if (now < entry.due) continue;
    clearTimeout(entry.timer);
    waitingOnTheArchive.delete(entry);
    entry.resolve();
  }
  return true; // Android can distinguish a live runner from an unresponsive page.
};

function paced(run, onWait, isCurrent, localResult) {
  const turn = archiveTurn;
  let release;
  archiveTurn = new Promise((r) => { release = r; });
  return (async () => {
    await turn;
    try {
      const ready = localResult?.();
      if (ready) return ready;
      const gap = nextGap();
      // Another response may extend the shared cooldown while this turn waits.
      // Recheck it on waking, including a wake from the native clock.
      for (;;) {
        const now = Date.now();
        const owed = Math.max(coolUntil - now, gap - (now - lastArchiveAt), 0);
        if (owed <= 0) break;
        onWait?.(now + owed);
        await untilDue(owed);
        if (localResult) {
          onWait?.(0);
          const result = localResult();
          if (result) return result;
        }
      }
      // A cleared search has made no request. Leave the slot open for the
      // next caller once the existing cooldown has been honoured.
      if (isCurrent && !isCurrent()) throw new Error('Stopped');
      onWait?.(0);
      lastArchiveAt = Date.now();
      keepPacing();
      return await run();
    } finally {
      release();
    }
  })();
}

async function archivePage(url, { attempts = 4, jobId = null, onWait, isCurrent } = {}) {
  let failure;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await wait(retryDelay(attempt));
    try {
      const response = await paced(async () => {
        if (jobId !== null && jobs.isStopped(jobId)) throw new Error('Stopped');
        if (jobId !== null && ['paused', 'pausing'].includes(jobs.state(jobId))) return null;
        const res = await archiveRequest(url);
        const body = await res.text();
        // Publish a rate-limit cooldown before releasing the next request's turn.
        if (res.status === 429) slowDown();
        return { res, body };
      }, onWait, isCurrent);
      // Release the pacing lock while paused, including between retry attempts.
      if (!response) {
        if (!await jobs.waitUntilRunnable(jobId)) throw new Error('Stopped');
        attempt--;
        continue;
      }
      if (response.res.ok) return response.body;
      failure = new Error(`the archive answered ${response.res.status}`);
    } catch (e) {
      failure = e;
    }
    if (!isTransient(failure.message)) throw failure;
  }
  throw failure;
}

/**
 * Whose bookmarks. Read from the archive rather than asked for.
 *
 * The name was cached and never let go of, which is fine while one person is
 * signed in and wrong the moment that changes: signing out left it, signing in
 * as somebody else did not replace it, and the next sync went looking for the
 * previous account's bookmark pages. Whatever that returned — a stranger's
 * public bookmarks, or nothing, or a confident "up to date" — was not an
 * answer about the person actually signed in.
 *
 * It is still cached, because asking on every sync is a request spent to be
 * told something that rarely changes. It is dropped whenever the account
 * might have.
 */
async function whoAmI() {
  if (prefs.archiveUser) return prefs.archiveUser;
  const name = signedInUser(await archivePage(`${AO3}/`));
  if (!name) throw new Error('the archive did not say who is signed in — sign in again');
  prefs.archiveUser = name;
  save(PREFS_KEY, prefs);
  return name;
}

/** The account may not be the same one. Ask again before trusting the name. */
function forgetArchiveUser() {
  folio.resetDiscovery();
  if (!prefs.archiveUser) return;
  delete prefs.archiveUser;
  save(PREFS_KEY, prefs);
}

/**
 * Read the whole bookmark list and make the library agree with it.
 *
 * Checking for new ones reads the newest pages and stops where they stop being
 * new. That is quick and it can only add — removing a bookmark on the archive
 * is the absence of something, and an absence cannot be noticed by looking at
 * what is there. So the local idea of "bookmarked" only ever grew, until the
 * filter meant "has ever been bookmarked" rather than "is".
 *
 * This reads all of it, which is slow enough to be its own deliberate act, and
 * changes only which works are marked. A work you unbookmarked is not a work
 * you asked to lose.
 */
async function reconcileAllBookmarks() {
  if (walkingBookmarks()) { toast('A bookmark list is already being read'); go('activity'); return; }
  if (!isNative) { toast('Syncing needs the app'); return; }
  if (!signedIn()) { showAccountForDownloads(); return; }

  const id = jobs.add({ ...BOOKMARKS_ALL, workIds: [], open: true });
  paintSyncButtons();
  await runReconcile(id);
}

/**
 * The walk itself, so a restart can start it again.
 *
 * Always from the first page, whatever page it had reached. This one decides
 * what is no longer bookmarked, and it can only do that from the whole list —
 * a walk resumed halfway would conclude that everything on the pages it never
 * read had been unbookmarked, and quietly drop it.
 */
async function runReconcile(id) {
  syncSay('Asking the archive who you are…');
  let stopped = false;
  try {
    if (!(await jobs.waitUntilRunnable(id))) return;
    const user = await whoAmI();
    const all = [];
    let pages = null;
    for (let page = 1; page <= 200; page++) {
      /* Pause and Stop, from the Activity screen or the notification. The
         walk is the longest-running thing this app does and it was the one
         thing with no way to interrupt it. */
      if (!await jobs.waitUntilRunnable(id)) { stopped = true; break; }
      const listing = parseListing(await archivePage(bookmarksUrl(user, page)));
      pages = listing.pagination?.total ?? pages;
      for (const w of listing.works) if (w.workId) all.push(String(w.workId));
      jobs.note(id, { page, pages });
      syncSay(`Page ${page}${pages ? ` of ${pages}` : ''} — ${all.length} bookmarks read`);
      if (pages && page >= pages) break;
      if (!listing.works.length) break;
    }

    if (stopped || jobs.isStopped(id)) {
      /* A partial list would read as "everything else was unbookmarked". */
      const say = `stopped after ${fmt(all.length)} — nothing changed, `
        + 'a half-read list cannot say what was removed';
      jobs.note(id, { say });
      syncSay(`Stopped after ${fmt(all.length)}. Nothing changed — a half-read list `
        + 'cannot say what was removed.');
      return;
    }

    const { kept, dropped } = reconcileBookmarks(all);
    await refresh({ works: true, force: true });
    tick('commit');
    const say = `${fmt(kept)} bookmark${kept === 1 ? '' : 's'}`
      + (dropped ? `, ${fmt(dropped)} no longer bookmarked` : ', nothing removed');
    jobs.note(id, { say });
    syncSay(`${say}. Works already downloaded were kept.`);
  } catch (e) {
    jobs.note(id, { say: e.message, issue: e.message });
    syncSay(e.message);
  } finally {
    jobs.seal(id);
    paintSyncButtons();
    keepQueue();
  }
}

async function syncBookmarks() {
  if (walkingBookmarks()) { toast('A bookmark list is already being read'); go('activity'); return; }
  if (!isNative) { toast('Syncing needs the app'); return; }
  if (!signedIn()) { showAccountForDownloads(); return; }

  const id = jobs.add({ ...BOOKMARKS_NEW, workIds: [], open: true });
  paintSyncButtons();
  await runNewBookmarks(id);
}

/**
 * Catching up with what is new, as a job.
 *
 * The walk finds them and the same job fetches them, rather than a walk here
 * handing a fresh job a list at the end. One job is what somebody asked for —
 * "check my bookmarks" — and it can be paused, stopped, put back after a
 * restart and counted towards the notification from the moment it starts
 * rather than from whenever the walk happened to finish.
 */
async function runNewBookmarks(id) {
  syncSay('Asking the archive who you are…');
  try {
    if (!(await jobs.waitUntilRunnable(id))) return;
    const user = await whoAmI();
    /*
     * Where the sync stops walking backwards.
     *
     * It stops at the bookmarks it already has, and it decided that by asking
     * whether there was a row — so a work described by some listing and never
     * downloaded counted as one it had. With thousands of those in a library,
     * the walk stopped at the first one it met and reported itself up to
     * date, leaving every bookmark past that point unseen.
     */
    const known = new Map();
    const isHeld = (id) => {
      const key = String(id);
      if (!known.has(key)) {
        known.set(key, heldWithText([key], { unknownIsHeld: false }).has(key));
      }
      return known.get(key);
    };

    /* Whether the library already lists it as one of yours, which is what
       says where the new bookmarks stop — not whether its text is here. */
    const bookmarked = new Map();
    const isBookmarked = (id) => {
      const key = String(id);
      if (!bookmarked.has(key)) {
        let yes = false;
        try {
          yes = JSON.parse(window.ArchiveNative.query(
            'SELECT 1 FROM works WHERE work_id = ? AND in_bookmarks = 1',
            JSON.stringify([key]))).rows?.length > 0;
        } catch { yes = false; }
        bookmarked.set(key, yes);
      }
      return bookmarked.get(key);
    };

    const { workIds, seen } = await findNewBookmarks({
      fetchPage: async (page) => {
        /* Pause and Stop reach the walk, not only the downloading that
           follows it. Nothing waits on a clock of its own here: archivePage
           goes through the one pacer, and the half-minute this used to add on
           top of it was a second schedule for the same requests. */
        if (!await jobs.waitUntilRunnable(id)) return { works: [], pagination: null };
        return parseListing(await archivePage(bookmarksUrl(user, page)));
      },
      isHeld,
      isBookmarked,
      shouldStop: () => jobs.isStopped(id),
      onProgress: ({ page, totalPages, found }) => {
        jobs.note(id, { page, pages: totalPages ?? null });
        syncSay(`Page ${page} — ${found} new bookmark${found === 1 ? '' : 's'} so far`);
      },
    });

    if (jobs.isStopped(id)) { syncSay('Stopped.'); return; }

    /* Something you bookmarked and later deleted is still bookmarked on the
       archive, and this walk will name it on every sync for ever. The
       deletion is the more recent statement of what you want. */
    const gone = deletedAmong(workIds);
    if (gone.size) for (let i = workIds.length - 1; i >= 0; i--) {
      if (gone.has(String(workIds[i]))) workIds.splice(i, 1);
    }

    /* Every bookmark the walk saw is one of yours, whether or not its text
       needed fetching. Recording that is the point of a bookmark sync; the
       downloading is a consequence of it. */
    let noted = 0;
    for (const workId of seen ?? []) if (markBookmarked(workId)) noted += 1;

    if (!workIds.length) {
      const say = noted
        ? `${fmt(noted)} bookmark${noted === 1 ? '' : 's'} checked, all already here`
        : 'nothing new';
      jobs.note(id, { say });
      syncSay(noted
        ? `Up to date. ${say}.`
        : 'Nothing new. The library already has everything you have bookmarked.');
      await refresh({ works: true, force: true });
      return;
    }

    /*
     * The works go to this same job rather than a new one.
     *
     * The downloading had its own loop with its own half-minute clock, which
     * is the very thing the shared pacer was built to stop: an author job and
     * a bookmark sync running together made requests twice as fast as either
     * believed. Then it was a second job, which is honest about the pacing
     * and dishonest about what happened — "check my bookmarks" is one thing
     * somebody asked for, and it should be one row that walks, then fetches,
     * then says how it went.
     */
    jobs.append(id, workIds);
    await refresh({ works: true, force: true });
    tick('commit');
    syncSay(`${fmt(workIds.length)} work${workIds.length === 1 ? '' : 's'} to fetch, `
      + 'queued below. They arrive one at a time, and carry on if you go elsewhere.');
  } catch (e) {
    jobs.note(id, { say: e.message, issue: e.message });
    syncSay(e.message);
  } finally {
    /* The list is complete however it ended, so the job stops saying it is
       still reading one. What it found, if anything, is now ordinary queued
       work and finishes on its own. */
    jobs.seal(id);
    paintSyncButtons();
    keepQueue();
  }
}

/** One work, straight from the database — cheaper than holding the whole library. */
/**
 * Which of these the app actually has to ask the archive for.
 *
 * "Do we have a row for it" was the wrong question, and it was being asked
 * after the stubs for that very page had just been written — so every work in
 * an index looked like one the app already had. It also meant the 2,753 works
 * described from listings and never downloaded could not be fetched by
 * opening their author, because a description counts as a row.
 *
 * Two things make a work worth a request:
 *
 *   there is no text, only a description of it
 *   the index says it changed after the copy on disk
 *
 * Both are answered from the page that named it and one query against what is
 * already stored, so checking costs nothing. Everything else is left alone,
 * which is the point: an author of ninety works whose ninety are current
 * should cost the pages of their index and not one request more.
 */
/**
 * Everyone currently blocked.
 *
 * A handful of names, read whole and kept until it changes, because it is
 * asked on every page of every walk — once per listing rather than once per
 * work, and never on the archive's side of anything.
 */
let blockedCache = null;

function blockedNames() {
  if (blockedCache) return blockedCache;
  const names = new Set();
  if (nativeStatus().hasDatabase) {
    try {
      const out = JSON.parse(window.ArchiveNative.query(
        'SELECT name FROM blocked', JSON.stringify([])));
      for (const r of out.rows ?? []) names.add(String(r.name));
    } catch {
      /* No such table on a library from before this existed: nobody is
         blocked, so nothing is refused and nothing is hidden. */
    }
  }
  blockedCache = names;
  return names;
}

const forgetBlocked = () => { blockedCache = null; };

/**
 * Which of these were deleted on purpose.
 *
 * The rows of a deleted work are easy to remove; keeping it gone is the hard
 * half, because every listing this app reads describes it again — an author's
 * index, your own bookmarks, somebody else's. Without this a work deleted on
 * Monday is back by Tuesday and nothing said why.
 */
function deletedAmong(ids) {
  const gone = new Set();
  if (!nativeStatus().hasDatabase || !ids.length) return gone;
  for (let i = 0; i < ids.length; i += 400) {
    const block = ids.slice(i, i + 400).map(String);
    const marks = block.map(() => '?').join(',');
    try {
      const out = JSON.parse(window.ArchiveNative.query(
        `SELECT work_id FROM deleted WHERE work_id IN (${marks})`, JSON.stringify(block)));
      for (const r of out.rows ?? []) gone.add(String(r.work_id));
    } catch {
      /* A library from before this existed has no such table, so nothing has
         been deleted and nothing is refused. */
    }
  }
  return gone;
}

function savedWorkStats(ids) {
  const known = new Map();
  if (!nativeStatus().hasDatabase) return known;
  for (let i = 0; i < ids.length; i += 400) {
    const block = ids.slice(i, i + 400);
    const marks = block.map(() => '?').join(',');
    const out = JSON.parse(window.ArchiveNative.query(
      `SELECT w.work_id, w.updated, w.published, w.downloaded_at, w.words, w.complete,
        w.chapters_planned, w.hidden,
        (SELECT count(*) FROM chapters c WHERE c.work_id = w.work_id) AS saved_chapters
       FROM works w WHERE w.work_id IN (${marks})`, JSON.stringify(block.map(String))));
    if (out.error) throw new Error(out.error);
    for (const row of out.rows ?? []) known.set(String(row.work_id), row);
  }
  return known;
}

function needsFetching(works) {
  const ids = works.map((w) => String(w.workId));
  const known = savedWorkStats(ids);

  /* A deleted work has no row, so "never seen" would be true of it and every
     walk would fetch it back. This is where that is stopped, once, for every
     listing the app reads. */
  const gone = deletedAmong(ids);

  /* Somebody blocked can still be reached through another person's bookmarks,
     or through a collaboration's byline. Refusing at the author page alone
     would leave the one route in that nobody thinks about. */
  const unwanted = blockedNames();

  return works.filter((w) => {
    if (gone.has(String(w.workId))) return false;
    if (isHidden(w.authors, unwanted)) return false;
    const held = known.get(String(w.workId));
    return !held?.hidden && needsUpdate(held, { ...w, updated: blurbDate(w) });
  }).map((w) => String(w.workId));
}

/**
 * Which of these are downloaded, text and all.
 *
 * Not "is there a row": a listing writes a row for every work it names, so a
 * row is a description. This asks for the ones that actually have chapters
 * behind them, which is what a job is for.
 */
function heldWithText(ids, { unknownIsHeld = true } = {}) {
  const held = new Set();
  if (!nativeStatus().hasDatabase) return unknownIsHeld ? new Set(ids) : held;
  for (let i = 0; i < ids.length; i += 400) {
    const block = ids.slice(i, i + 400);
    const marks = block.map(() => '?').join(',');
    try {
      const out = JSON.parse(window.ArchiveNative.query(
        `SELECT DISTINCT work_id FROM chapters WHERE work_id IN (${marks})`,
        JSON.stringify(block.map(String))));
      for (const r of out.rows ?? []) held.add(String(r.work_id));
    } catch {
      /* Which way to lean depends on what the answer is for. Deciding a job
         has finished: treat what cannot be checked as held, or it goes round
         for ever. Deciding what is still owed on the way in: treat it as
         missing, or the queue throws away work it has not done. */
      if (unknownIsHeld) for (const id of block) held.add(String(id));
    }
  }
  return held;
}


$('#sync-now').onclick = syncBookmarks;
$('#sync-all').onclick = reconcileAllBookmarks;
$('#sync-stop').onclick = () => {
  const live = liveBookmarkJob();
  if (!live) { paintSyncButtons(); return; }
  jobs.stop(live.id);
  syncSay('Stopping after this one…');
  paintSyncButtons();
};

/* ------------------------------------------------------------------ sheets */

/**
 * Dialogs that behave like surfaces rather than boxes whose CSS changed.
 *
 * These were `<dialog>` elements opened and closed outright: no entrance, no
 * exit, no way to push one away. A sheet that simply appears reads as a web
 * modal, and one that vanishes gives no sense that it went back where it came
 * from. They rise from the bottom now, can be dragged down to dismiss, and
 * leave the way they arrived.
 *
 * `close()` is immediate and cannot be animated, so the exit is played first
 * and the dialog closed at the end of it.
 */
const SHEET_OUT = DURATION.base;

function sheetHandle(d) {
  if (d.querySelector('.sheet-grab')) return;
  const grab = document.createElement('div');
  grab.className = 'sheet-grab';
  // decoration to a screen reader: the dialog is already dismissible
  grab.setAttribute('aria-hidden', 'true');
  d.prepend(grab);
}

/*
 * Pressing the dimmed part of the screen puts a sheet away.
 *
 * A modal dialog fills the window and paints its backdrop through a
 * pseudo-element, so a press on what looks like the page behind is really a
 * press on the dialog itself — which is why nothing happened. What separates
 * the two is where it landed: outside the box the sheet actually occupies.
 *
 * Measured on pointerdown rather than acted on at click, because a drag that
 * starts inside the sheet and ends outside it is a drag, not a dismissal.
 */
function dismissOnBackdrop(d) {
  if (d.dataset.backdropClose) return;
  d.dataset.backdropClose = '1';
  let startedOutside = false;
  d.addEventListener('pointerdown', (e) => {
    if (e.target !== d) { startedOutside = false; return; }
    const box = d.getBoundingClientRect();
    startedOutside = e.clientX < box.left || e.clientX > box.right
      || e.clientY < box.top || e.clientY > box.bottom;
  });
  d.addEventListener('click', (e) => {
    if (e.target === d && startedOutside) closeSheet(d);
    startedOutside = false;
  });
}

const sheetClosures = new WeakMap();
function openSheet(d) {
  // A second link can arrive during the previous sheet's exit animation.
  // Its old timer must not close the new download.
  if (sheetClosures.has(d)) {
    clearTimeout(sheetClosures.get(d));
    sheetClosures.delete(d);
    d.classList.remove('sheet-out');
    d.style.removeProperty('--sheet-y');
  }
  if (d.open) return;
  sheetHandle(d);
  dismissOnBackdrop(d);
  d.classList.remove('sheet-out');
  const opener = document.activeElement;
  const openedAt = navigationGeneration;
  d.addEventListener('close', () => {
    if (navigationGeneration === openedAt && opener?.isConnected && opener.getClientRects().length && !document.querySelector('dialog[open]')) opener.focus({ preventScroll: true });
  }, { once: true });
  d.showModal();
  d.classList.add('sheet-in');
  d.addEventListener('animationend', () => d.classList.remove('sheet-in'), { once: true });
}

function closeSheet(d) {
  if (!d.open || d.classList.contains('sheet-out')) return;
  if (reduceMotion()) { d.close(); return; }
  d.classList.add('sheet-out');
  sheetClosures.set(d, setTimeout(() => {
    sheetClosures.delete(d);
    d.classList.remove('sheet-out');
    d.style.removeProperty('--sheet-y');
    d.close();
  }, SHEET_OUT));
}

/**
 * Drag a sheet down to push it away.
 *
 * Only from the sheet's own furniture — the handle and the heading. Starting
 * anywhere would fight every list inside it: dragging down a chapter list is
 * scrolling it, and a sheet that closes when you scroll is a sheet you cannot
 * use.
 */
function draggableSheet(d) {
  let y0 = 0; let t0 = 0; let dragging = false;

  d.addEventListener('pointerdown', (e) => {
    const onFurniture = e.target.closest('.sheet-grab, h2');
    if (!onFurniture) return;
    y0 = e.clientY; t0 = performance.now(); dragging = true;
    d.classList.add('sheet-dragging');
  }, { passive: true });

  d.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    // upward is someone reaching for content, and the sheet stays put
    d.style.setProperty('--sheet-y', `${Math.max(0, e.clientY - y0)}px`);
  }, { passive: true });

  const release = (e) => {
    if (!dragging) return;
    dragging = false;
    d.classList.remove('sheet-dragging');
    const dy = e.clientY - y0;
    const speed = dy / Math.max(1, performance.now() - t0);   // px per ms
    if (dismisses(dy, d.getBoundingClientRect().height, { velocity: speed })) {
      tick('commit');
      closeSheet(d);
    } else {
      d.classList.add('sheet-settling');
      d.style.setProperty('--sheet-y', '0px');
      setTimeout(() => d.classList.remove('sheet-settling'), DURATION.base);
    }
  };
  d.addEventListener('pointerup', release, { passive: true });
  d.addEventListener('pointercancel', release, { passive: true });
}

for (const d of $$('dialog')) draggableSheet(d);

/* ----------------------------------------------------------------- search */

let searchTimer;
let searchRequest = 0;
let searchChoice = null;
let searchWorkId = '';
let searchWorkTitle = '';
let searchFilters = [];

$('#search-scope').onchange = () => {
  const scope = $('#search-scope').value;
  if (showing() === 'results') searchInScope = scope;
  else searchChoice = scope;
  paintSearchPlaceholder();
  clearTimeout(searchTimer);
  if ($('#q').value.trim()) runSearch($('#q').value.trim());
  else $('#q').focus();
};
$('#q').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchRequest++; // Older responses cannot repaint while a newer query is being typed.
  const q = e.target.value.trim();
  // a keystroke is not a query; 42 million words deserve a moment's patience
  searchTimer = setTimeout(() => (q ? runSearch(q) : leaveSearch()), 250);
});

/**
 * What this search box means, where it is standing.
 *
 * The same box used to run the same query everywhere: every word of every
 * chapter, always. Typing an author into the library returned the fourteen
 * chapters that mention them instead of their works, and typing a phrase you
 * remembered while reading searched the other nine hundred works too. Where
 * the reader is says what they are looking for, so the box asks accordingly.
 */
function searchScope() {
  const here = VIEWS.find((v) => !$(`#${v}`).hidden) ?? searchOrigin;
  if (here === 'results') return searchInScope;
  if (searchChoice) return searchChoice;
  if (here === 'reader' || here === 'detail') return currentWork ? 'work' : 'text';
  if (here === 'library') return 'meta';
  if (here === 'home' || here === 'browse' || here === 'author') return 'everything';
  return searchInScope;
}

const SCOPE_PLACEHOLDER = {
  everything: 'Search works, tags and text…',
  meta: 'Search this library…',
  text: 'Search every word held…',
  work: 'Search within this work…',
};

/** The scope the current results were fetched in, so leaving one view for the
    results does not silently re-scope the search the reader already ran. */
let searchInScope = 'text';

function paintSearchPlaceholder() {
  const scope = searchScope();
  $('#q').placeholder = SCOPE_PLACEHOLDER[scope] ?? SCOPE_PLACEHOLDER.text;
  $('#search-scope').value = scope;
  const workAvailable = showing() === 'results' ? Boolean(searchWorkId)
    : ['reader', 'detail'].includes(showing()) && Boolean(currentWork);
  $('#search-scope option[value="work"]').disabled = !workAvailable;
}

/**
 * Leave the results, back to wherever searching began.
 *
 * Emptying the box is the same movement as pressing Back: it returns to the
 * place the search was typed from, at the offset it was typed from. This used
 * to clear the stack and go Home, throwing away the reader's filters, their
 * scroll position and their sense of place for the ordinary act of emptying a
 * text field.
 */
let searchOrigin = 'home';

function leaveSearch() {
  if (showing() !== 'results') return;
  if (!goBack()) show(searchOrigin);
}

/* ------------------------------------------------------------------- home */

/**
 * A colour per fandom, so cards on a shelf are distinguishable at a glance.
 * Fic has no cover art; this is the nearest honest equivalent to a spine.
 */
function spineColour(seed) {
  let hash = 0;
  for (const ch of String(seed ?? '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 55% 52%)`;
}

/** Compact metadata shared by Home shelves, Continue reading and discovery cards. */
function cardMetadata(w) {
  const box = document.createElement('div');
  box.className = 'card-metadata';
  for (const field of ['rating', 'relationship']) {
    if (!w[field]) continue;
    const line = document.createElement('div');
    line.className = `card-${field}`;
    line.textContent = w[field];
    box.append(line);
  }
  const visits = visitLabel(w);
  if (visits) { const line = document.createElement('div'); line.className = 'visit-count'; line.textContent = visits; line.title = visitBreakdown(w); box.append(line); }
  return box;
}

function workCard(w) {
  const card = document.createElement('button');
  card.className = 'card';
  card.style.setProperty('--spine', spineColour(w.fandom || w.title));
  const p = progressOf(w);
  /* A title and an author name are not much to go on when a shelf is mostly
     works you have never opened. The space was already there — the card had a
     gap in the middle of it holding nothing. */
  card.innerHTML = `<div class="card-title"></div><div class="card-by"></div>
    ${w.summary ? '<p class="card-sum"></p>' : ''}
    <div class="card-fandom"></div>
    <div class="card-foot">${fmt(w.words)} words${w.complete ? '' : ' · WIP'}</div>
    <div class="card-when"></div>
    ${p ? `<div class="bar"><div style="width:${p.pct}%"></div></div>` : ''}`;
  const cardTitle = card.querySelector('.card-title');
  cardTitle.textContent = w.title ?? '(untitled)';
  cardTitle.prepend(...marks(w));
  card.querySelector('.card-by').textContent = authorsOf(w.authors)[0] ?? 'Anonymous';
  // author-written, so textContent rather than innerHTML, as everywhere else
  if (w.summary) card.querySelector('.card-sum').textContent = w.summary;
  const cardWhen = whenOf(w);
  if (cardWhen) card.querySelector('.card-when').append(...whenParts(cardWhen));
  card.querySelector('.card-fandom').textContent = w.fandom ?? '';
  card.querySelector('.card-fandom').after(cardMetadata(w));
  /*
   * Tapping a work shows the work.
   *
   * This card used to go straight into the reader when there was progress and
   * to the summary when there was not, so the same tap did two different
   * things depending on whether you had read it — and a different thing again
   * from tapping the same work in the library, which has always shown the
   * summary. Continue and Read are the ways into the reader, and they say so.
   */
  card.onclick = () => openWork(w.work_id);
  return card;
}

function resumeCard(w) {
  const card = document.createElement('article');
  card.className = 'card resume-card';
  card.style.setProperty('--spine', spineColour(w.fandom || w.title));
  const fandom = document.createElement('p');
  fandom.className = 'resume-fandom';
  fandom.textContent = w.fandom || 'Your library';
  const title = document.createElement('button');
  title.className = 'work-title-link';
  title.textContent = w.title || '(untitled)';
  title.onclick = () => openWork(w.work_id);
  const by = document.createElement('p');
  by.className = 'by';
  by.textContent = authorsOf(w.authors).join(', ') || 'Anonymous';
  const footer = document.createElement('div'); footer.className = 'resume-footer';
  const position = document.createElement('p');
  position.className = 'resume-position';
  position.textContent = readingLabel(w);
  const resume = document.createElement('button');
  resume.className = 'resume-action';
  resume.textContent = w.has_text ? 'Resume →' : 'Download to resume';
  resume.onclick = () => w.has_text ? readWork(w) : openWork(w.work_id);
  footer.append(position, resume);
  const progress = readingStatus(w);
  const bar = document.createElement('div'); bar.className = 'bar';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Chapters read');
  bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', String(progress.total));
  bar.setAttribute('aria-valuenow', String(Math.min(progress.total, progress.read)));
  const fill = document.createElement('div'); fill.style.width = `${progress.pct}%`; bar.append(fill);
  card.append(fandom, title, by, cardMetadata(w), footer, bar);
  return card;
}

const STAT_LABELS = [
  ['works', 'works'], ['words', 'words'], ['finished', 'finished'],
  ['later', 'for later'], ['wordsRead', 'words read'],
];

let homeRequest = 0;
async function buildHome() {
  const request = ++homeRequest;
  let data;
  try {
    data = await api('/api/home?part=shelves');
  } catch (e) {
    if (request !== homeRequest) return;
    // say what actually went wrong; a blank home screen teaches nobody anything
    $('#shelves').innerHTML = '<p class="empty"></p>';
    $('#shelves .empty').textContent = `Home could not load: ${e.message}`;
    toast(e.message);
    return;
  }

  if (request !== homeRequest) return;
  const reading = data.shelves?.find(s => s.key === 'reading')?.works.find(w => w.has_text);
  // Use the saved position, never a transient search passage or earlier version.
  if (showing() !== 'reader') {
    nowReading = reading ? { workId: String(reading.work_id), title: reading.title,
      chapter: Number(reading.at_chapter) || 1 } : null;
    paintNowReading();
  }
  const stats = $('#stats');
  stats.textContent = '';
  for (const [key, label] of STAT_LABELS) {
    const n = data.stats?.[key];
    if (n == null) continue;
    const cell = document.createElement('div');
    cell.className = 'stat';
    // millions of words are easier to read rounded than in full
    const shown = n >= 1000000 ? `${(n / 1000000).toFixed(1)}M` : fmt(n);
    cell.innerHTML = '<b></b><span></span>';
    cell.querySelector('b').textContent = shown;
    cell.querySelector('span').textContent = label;
    stats.append(cell);
  }

  const box = $('#shelves');
  box.textContent = '';
  const shelves = data.shelves ?? [];
  for (const [i, shelf] of shelves.entries()) {
    const section = document.createElement('section');
    section.className = shelf.key === 'reading' ? 'shelf reading-desk' : 'shelf';
    section.dataset.shelf = shelf.key;
    section.innerHTML = '<div class="shelf-head"><h2></h2><span class="shelf-n"></span>'
      + '<button></button></div><div class="rail"></div>';
    section.querySelector('h2').textContent = shelf.title;

    /*
     * How much of the shelf is not on the shelf.
     *
     * Home offers a few choices without obscuring the size of the collection.
     * The total and See all include every matching work, beyond this preview.
     */
    const total = Number(shelf.total ?? shelf.works.length);
    const shown = shelf.works.slice(0, 6);
    section.querySelector('.shelf-n').textContent = total;
    // The count is beside the shelf's name; saying it again on the button was the same number twice.
    section.querySelector('.shelf-head button').textContent = 'See all';

    section.querySelector('.shelf-head button').onclick = () => {
      /* The same question the shelf asked, or See all shows a different set of
         works from the one it was pressed under. */
      currentAuthor = null;
      openLibraryAs(SHELF_VIEW[shelf.key] ?? {});
    };
    const rail = section.querySelector('.rail');
    rail.classList.toggle('resume-rail', shelf.key === 'reading');
    if (shelf.key === 'reading') for (const w of shown) rail.append(resumeCard(w));
    box.append(section);
    /* Collection totals follow the reading choices rather than interrupting them. */
    if (i === shelves.length - 1) box.append(stats);
  }
  /* Emptying the shelves takes the counts with them, since that is where they
     now live. A library with no shelves at all still has counts. */
  if (!stats.isConnected) $('#home').insertBefore(stats, $('#starthere'));

  folio.home(data);
  // The tag rankings below the shelves should never hold up first paint.
  if (showing() === 'home') {
    clearTimeout(browseTimer);
    browseTimer = setTimeout(() => { if (showing() === 'home') loadBrowse(); }, 700);
  }
}

let browseTimer, browseGeneration = 0, browseLoaded = -1, browsePending = -1;
async function loadBrowse() {
  const version = browseGeneration;
  if (browseLoaded === version || browsePending === version) return;
  browsePending = version;
  try {
    const browse = await api('/api/browse');
    if (version !== browseGeneration) return;
    buildBrowse(browse);
    folio.setBrowse(browse);
    browseLoaded = version;
  } catch (e) {
    if (version === browseGeneration && showing() === 'explore') toast(e.message);
  } finally {
    if (browsePending === version) browsePending = -1;
  }
}

/**
 * What See all is a way to see all of.
 *
 * Three of these used to land on the whole library with a sort applied, so
 * "Settle in" — long, complete, not yet started — opened on everything there
 * is, ordered by length, most of it neither complete nor unstarted. A shelf
 * and the button under it have to be asking the same question.
 *
 * A shelf starts a fresh library query; previous filters must not hide its works.
 */
const SHELF_VIEW = {
  reading: { state: 'reading', sort: 'recent' },
  later: { state: 'later' },
  added: { state: 'all', sort: 'added' },
  updated: { state: 'all', sort: 'updated' },
  long: { state: 'unread', complete: '1', sort: 'words' },
  short: { state: 'unread', complete: '1', wordsMax: 5000, sort: 'shortest' },
};

const BROWSE_TABS = [
  ['fandom', 'Fandoms'], ['relationship', 'Pairings'], ['character', 'Characters'],
  ['freeform', 'Tags'], ['rating', 'Rating'],
];
let browseKind = 'fandom';

/**
 * Ways in that are not a list.
 *
 * Fic is found by fandom and pairing far more often than by title, so those
 * are the front door. Each chip is a filter, not a category page — tapping one
 * lands you in the library already narrowed.
 */
function buildBrowse(browse) {
  const box = $('#fandoms');
  box.textContent = '';
  if (!Object.keys(browse).length) return;

  box.innerHTML = '<select id="browse-kind" aria-label="Browse by"></select><div class="fandom-list"></div>';
  const tabs = box.querySelector('#browse-kind');
  const list = box.querySelector('.fandom-list');

  const paint = () => {
    tabs.value = browseKind;
    list.textContent = '';
    for (const item of browse[browseKind] ?? []) {
      const b = document.createElement('button');
      b.innerHTML = '<span class="name"></span><span class="n"></span>';
      b.querySelector('.name').textContent = item.name;
      b.querySelector('.n').textContent = item.n;
      /* A card's spine is a hash of its fandom, so the same name is the same
         colour wherever it appears. Tinting the fandom chip with it makes the
         row above the shelves a key to them: the blue pill and the blue
         spines are the same thing said twice. Only fandoms — a pairing or a
         rating has no spine of its own to agree with. */
      if (browseKind === 'fandom') {
        b.dataset.spine = '';
        b.style.setProperty('--spine', spineColour(item.name));
      }
      b.onclick = () => filterBy(browseKind === 'rating' ? 'rating' : 'tag', item.name);
      list.append(b);
    }
  };

  for (const [kind, label] of BROWSE_TABS) {
    if (!browse[kind]?.length) continue;
    const b = document.createElement('option');
    b.value = kind;
    b.textContent = label;
    tabs.append(b);
  }
  tabs.onchange = () => { browseKind = tabs.value; paint(); };
  if (!browse[browseKind]?.length) browseKind = tabs.firstElementChild?.value ?? 'fandom';
  paint();
}

/** Land in the library, already narrowed to one tag. */
/**
 * Show everything that shares this value.
 *
 * A fresh view rather than one more condition on the last one. "All of this
 * author's works" means all of them — narrowing what was already on screen
 * would answer a question nobody asked, and the reader has no way to see what
 * they are still filtered by from a work page.
 *
 * The remembered sort survives, because that is a preference rather than a
 * question.
 */
const FILTERS = {
  tag: (value) => { view.include = [value]; },
  author: (value) => { view.author = [value]; },   // openAuthor adds the archive half
  /* What one person liked, which is a different question from what they
     wrote and was one the library had no way to ask. */
  bookmarkedBy: (value) => { view.bookmarkedBy = value; },
  rating: (value) => { view.rating = [value]; },
  language: (value) => { view.language = value; },
};

/** The two ways of looking at a person; either one keeps the author bar up. */
const ABOUT_A_PERSON = new Set(['author', 'bookmarkedBy']);

function filterBy(kind, value) {
  const source = here();
  const apply = FILTERS[kind];
  if (!apply || !value) return;
  // filtering by anything else means we are no longer looking at a person
  if (!ABOUT_A_PERSON.has(kind)) currentAuthor = null;
  Object.assign(view, {
    state: 'all', availability: '', collection: '', include: [], exclude: [], rating: [], author: [],
    /* Cleared here rather than only when leaving a person: switching from
       their bookmarks back to their works would otherwise ask for both at
       once, which is the handful of works they wrote and also bookmarked. */
    bookmarkedBy: '',
    complete: '', language: '', wordsMin: '', wordsMax: '',
    chaptersMin: '', chaptersMax: '', updatedAfter: '', updatedBefore: '', crossover: '', otp: '', jobScope: null, members: null, collectionName: '', showUnrevealed: '',
  });
  apply(value);
  save(VIEW_KEY, view);
  paintActiveFilters();
  offset = 0;
  loadMore(true);
  if (!restoring) stack.go(source, { route: 'library', params: { filters: JSON.parse(JSON.stringify(view)) } });
  show('library', 'forward');
}

/* Every value on a work page carries what it filters by, so one listener
   serves the tags, the author, the rating and the language alike. */
$('#detail').addEventListener('click', (e) => {
  const pill = e.target.closest?.('[data-filter]');
  if (!pill) return;
  e.preventDefault();
  if (pill.dataset.filter === 'author') openAuthor(pill.dataset.value);
  else filterBy(pill.dataset.filter, pill.dataset.value);
});

function openTag(tag, rating) {
  filterBy(tag ? 'tag' : 'rating', tag || rating);
}

async function buildStartHere() {
  const box = $('#starthere');
  box.textContent = '';
  const row = document.createElement('div');
  row.className = 'start-row';

  const pick = document.createElement('button');
  pick.className = 'start-tile';
  pick.innerHTML = '<b>Surprise me</b><span>something you have never opened</span>';
  pick.onclick = async () => {
    try {
      const { work_id: id } = await api('/api/surprise');
      if (id) openWork(id);
      else toast('Nothing unread left');
    } catch { toast('Could not pick a work'); }
  };

  const later = document.createElement('button');
  later.className = 'start-tile';
  later.innerHTML = '<b>Marked for later</b><span>what you meant to get to</span>';
  later.onclick = () => openLibraryAs({ collection: 'later' });

  const unread = document.createElement('button');
  unread.className = 'start-tile';
  unread.innerHTML = '<b>Never opened</b><span>the ones still waiting</span>';
  unread.onclick = () => openLibraryAs({ state: 'unread' });

  row.append(pick, later, unread);
  box.append(row);
}

async function runSearch(q) {
  const token = ++searchRequest;
  const origin = showing();
  const scope = searchScope();
  if (origin !== 'results') {
    searchOrigin = origin;
    searchWorkId = ['reader', 'detail'].includes(origin) ? String(currentWork?.work_id ?? '') : '';
    searchWorkTitle = searchWorkId ? currentWork.title : '';
    searchFilters = [...filterParams()];
  }
  searchInScope = scope;
  const box = $('#results');
  box.innerHTML = '<div class="count">Searching…</div>';
  if (origin !== 'results') go('results', { query: q, scope, workId: searchWorkId });
  paintSearchPlaceholder();

  const params = new URLSearchParams({ q, scope });
  if (scope === 'meta') for (const [k, v] of searchFilters) params.set(k, v);
  if (scope === 'work') params.set('workId', searchWorkId);
  const stillHere = () => token === searchRequest && showing() === 'results';

  let data;
  try {
    data = await api(`/api/search?${params}`);
  } catch (e) {
    if (!stillHere()) return;
    box.innerHTML = '<p class="empty"></p>';
    box.querySelector('.empty').textContent = e.message;
    return;
  }
  if (!stillHere()) return;
  box.textContent = '';
  const context = document.createElement('p');
  context.className = 'search-context';
  context.textContent = scope === 'work' ? `In “${searchWorkTitle}” · current copy`
    : scope === 'meta' ? 'In your library · current library filters apply'
    : scope === 'text' ? 'In all downloaded text' : 'Across your saved works, tags and downloaded text';
  box.append(context);
  if (scope === 'everything') folio.searchExtras(q, box);
  if (data.error) {
    box.innerHTML = '<p class="empty">Keep typing — that isn\'t a complete search yet.</p>';
    return;
  }

  const works = data.works ?? [];
  const tags = data.tags ?? [];
  const hits = data.hits ?? [];
  const found = works.length + tags.length + hits.length;

  const count = document.createElement('div');
  count.className = 'count';
  count.textContent = found
    ? SCOPE_SUMMARY[scope](works.length, tags.length, hits.length)
    : `Nothing found for \u201c${q}\u201d`;
  box.append(count);

  if (!found) {
    const hint = document.createElement('p');
    hint.className = 'empty';
    hint.textContent = scope === 'meta'
      ? 'No work here matches. Filters are still applied — clearing them widens the search.'
      : 'Try fewer words, or a phrase in "quotes" to match it exactly.';
    box.append(hint);
    if (scope === 'meta' && activeCount()) {
      const wider = document.createElement('button');
      wider.className = 'primary';
      wider.textContent = 'Search everything held instead';
      wider.onclick = () => { searchInScope = 'everything'; runSearch(q); };
      box.append(wider);
    }
  }

  if (works.length) {
    box.append(heading(scope === 'meta' ? 'Works' : 'Works held'));
    // library results are rows, as they are on the shelf itself; a discovery
    // search shows cards, because it is offering rather than listing
    if (scope === 'meta') for (const w of works) box.append(workRow(w));
    else {
      const rail = document.createElement('div');
      rail.className = 'rail';
      for (const w of works) rail.append(workCard(w));
      box.append(rail);
    }
  }

  if (tags.length) {
    box.append(heading('Tags'));
    const row = document.createElement('div');
    row.className = 'chips';
    for (const t of tags) {
      const chip = document.createElement('button');
      chip.className = 'chip';
      chip.textContent = `${t.name} (${fmt(t.n)})`;
      // a tag is not a result, it is a narrowing: taking it goes to the library
      chip.onclick = () => { $('#q').value = ''; openTag(t.name); };
      row.append(chip);
    }
    box.append(row);
  }

  if (hits.length) {
    box.append(heading(scope === 'work' ? 'In this work' : 'Passages'));
    for (const h of hits) box.append(passage(h));
  }

}

const SCOPE_SUMMARY = {
  everything: (w, t, h) => [w && `${w} works`, t && `${t} tags`, h && `${h} passages`]
    .filter(Boolean).join(' \u00b7 '),
  meta: (w) => `${w} work${w === 1 ? '' : 's'}`,
  text: (w, t, h) => `${h} passage${h === 1 ? '' : 's'}`,
  work: (w, t, h) => `${h} match${h === 1 ? '' : 'es'} in this work`,
};

function heading(text) {
  const h = document.createElement('h3');
  h.className = 'group';
  h.textContent = text;
  return h;
}

function passage(h) {
  const node = document.createElement('div');
  node.className = 'hit';
  node.innerHTML = '<div class="where"></div><div class="snip"></div>';
  node.querySelector('.where').textContent =
    `${h.title} \u2014 ${authorsOf(h.authors)[0] ?? 'Anonymous'} \u00b7 chapter ${h.number}`;
  // Only the <mark> delimiters we chose are markup; the passage is text.
  node.querySelector('.snip').append(...snippetParts(h.snippet).map((part) => {
    if (!part.mark) return part.text;
    const mark = document.createElement('mark');
    mark.textContent = part.text;
    return mark;
  }));
  node.onclick = () => openChapter(h.work_id, h.number, { transient: true });
  return node;
}

/* ----------------------------------------------------------------- detail */

let currentWork = null;

/**
 * A tap is answered before the data is.
 *
 * openWork used to fetch the work, build the whole page, and only then
 * navigate — so the interaction read as tap, nothing, and eventually a new
 * screen. Even when the query is quick, nothing on screen had acknowledged
 * the tap, which on a slower one is long enough to press again.
 *
 * The destination now opens immediately with its shape in place, and the
 * content replaces that shape when it arrives. A failure appears in the
 * destination with a way to try again, rather than leaving the reader on the
 * previous screen wondering whether they missed.
 */
let pending = 0;

function skeleton(...shapes) {
  const box = document.createElement('div');
  box.className = 'skeleton';
  box.setAttribute('aria-hidden', 'true');   // it is scaffolding, not content
  for (const shape of shapes) {
    const bar = document.createElement('div');
    bar.className = `sk sk-${shape}`;
    box.append(bar);
  }
  return box;
}

/** An error where the reader was going, with the way onwards. */
function failure(message, retry) {
  const box = document.createElement('div');
  box.className = 'failure';
  const text = document.createElement('p');
  text.className = 'empty';
  text.textContent = message;
  const again = document.createElement('button');
  again.className = 'primary';
  again.textContent = 'Try again';
  again.onclick = retry;
  box.append(text, again);
  return box;
}

/* ------------------------------------------------------- the work page
 *
 * Built here rather than borrowed from the archive.
 *
 * The archive's own markup lays a work out for a wide page: labels in a
 * left-hand column a quarter of the width, values floated beside them. On a
 * phone that column is most of the screen and the values pile into it. Its
 * stylesheet is vendored to render an author's skin faithfully, which is a
 * different job from laying out our furniture.
 *
 * The rules this page sets, and the rest should follow:
 *   one primary action, filled; everything else outlined or plain text
 *   labels above their content, never beside it
 *   prose in the reading face, chrome in the interface face
 *   tags are chips with the whole width to wrap into
 */

/** A label and the things under it. Nothing is drawn for an empty group. */
function tagGroup(label, names, filter = 'tag') {
  if (!names?.length) return null;
  const section = document.createElement('section');
  section.className = 'tag-group';
  const head = document.createElement('h3');
  head.className = 'group';
  head.textContent = label;
  const chips = document.createElement('div');
  chips.className = 'chip-wrap';
  for (const name of names) {
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.dataset.filter = filter;
    chip.dataset.value = name;
    chip.textContent = name;
    chips.append(chip);
  }
  section.append(head, chips);
  return section;
}

/** The line that decides whether somebody reads a work at all. */
/**
 * What a work is, with the parts of it that are ways into the library live.
 *
 * A rating and a language are questions the library can answer — "what else
 * is Teen", "what else is in French" — and they were being printed as grey
 * text in the middle of a word count, which is a dead end wearing the same
 * clothes as a fact. The counts stay text, because there is nothing to ask
 * about forty-two thousand words.
 */
function workFacts(w) {
  const line = document.createElement('p');
  line.className = 'work-facts';

  const chapters = w.chapters_planned && w.chapters_planned === w.chapter_count
    ? `${w.chapter_count} chapters`
    : `${w.chapter_count}/${w.chapters_planned ?? '?'} chapters`;

  const said = [];
  if (w.rating) said.push(['rating', w.rating, w.rating]);
  said.push([null, `${fmt(w.words)} words`]);
  said.push([null, w.chapter_count === 1 ? 'one chapter' : chapters]);
  said.push([null, w.complete ? 'Complete' : 'In progress']);
  if (w.language) said.push(['language', w.language, languageName(w.language)]);
  if (!w.has_text) said.push([null, 'not downloaded']);

  said.forEach(([filter, value, label], i) => {
    if (i) line.append(' · ');
    if (!filter) { line.append(label ?? value); return; }
    const pill = document.createElement('button');
    pill.className = 'metapill';
    pill.dataset.filter = filter;
    pill.dataset.value = value;
    pill.textContent = label ?? value;
    line.append(pill);
  });
  return line;
}

/** A preview retains the collection it came from, including its loaded range. */
function previewChoice(work, workId, origin) {
  const button = document.createElement('button'); button.className = 'preview-choice';
  const selected = String(work.work_id) === String(workId);
  if (selected) button.setAttribute('aria-current', 'true');
  const title = document.createElement('strong'); title.textContent = work.title || '(untitled)';
  const by = document.createElement('small'); by.textContent = authorsOf(work.authors).join(', ') || 'Anonymous';
  button.append(title, by);
  button.onclick = () => {
    if (!selected) openWork(work.work_id, { collection: origin, replacePreview: true });
  };
  return button;
}

function paintPreviewCount(origin) {
  $('#preview-count').textContent = !origin.total ? 'Nothing here'
    : origin.works.length < origin.total
    ? `${fmt(origin.works.length)} of ${fmt(origin.total)}`
    : `${fmt(origin.total)} ${origin.total === 1 ? 'work' : 'works'}`;
}

/* The side list is the collection, not the part of it the Library happened to
   have scrolled through: it fetches the rest as its own end comes into view. */
let previewWatcher = null;
async function loadMorePreview(origin, workId) {
  if (origin.loadingMore || origin.works.length >= origin.total) return;
  const request = origin.request = (origin.request || 0) + 1;
  origin.loadingMore = true;
  try {
    const params = filterParams({ limit: '200', offset: String(origin.works.length) }, origin.filters);
    const { works, total: n } = await api(`/api/works?${params}`);
    if (request !== origin.request) return;
    const held = new Set(origin.works.map(w => String(w.work_id)));
    const fresh = works.filter(w => !held.has(String(w.work_id)))
      .map(w => ({ work_id: String(w.work_id), title: w.title, authors: w.authors }));
    origin.works.push(...fresh);
    // An answer with nothing new is the end, whatever the count said.
    origin.total = fresh.length ? Math.max(n, origin.works.length) : origin.works.length;
    if (previewCollection !== origin) return;
    const more = $('#preview-more');
    $('#preview-choices').append(...fresh.map(work => previewChoice(work, currentWork?.work_id ?? workId, origin)));
    paintPreviewCount(origin);
    more.hidden = origin.works.length >= origin.total;
  } catch {
    /* The list as far as it got is still a list; the next scroll asks again. */
  } finally {
    if (request === origin.request) origin.loadingMore = false;
  }
}

/*
 * The list beside a story is the Library, not a souvenir of it.
 *
 * It could show what the Library had been showing and nothing else: to see
 * what you are reading instead, or the same shelf in another order, meant
 * going back, changing it there and opening a work again. The collection, the
 * order and the filters are set here now. They are the Library's own, so the
 * Library is found the same way on the way back.
 */
function paintPreviewControls() {
  const tab = view.collection || view.state;
  $('#preview-collection').value = [...COLLECTION_TABS, 'all'].includes(tab) ? tab : '';
  $('#preview-sort').value = view.sort;
  const n = activeCount();
  $('#preview-filter-count').hidden = !n;
  $('#preview-filter-count').textContent = n;
}

async function refillPreviewCollection() {
  const origin = previewCollection;
  if (!origin || showing() !== 'detail') return;
  // The same object the Back trail holds, so every way back agrees with it.
  origin.filters = JSON.parse(JSON.stringify(view));
  origin.works.length = 0;
  origin.loaded = 50;
  origin.scrollY = 0;
  origin.total = 1;                  // unknown until the first answer
  origin.loadingMore = false;
  const library = stack.peek();
  if (library?.route === 'library') {
    library.params = { filters: origin.filters, loaded: origin.loaded };
    library.scrollY = 0;
  }
  $('#preview-choices').replaceChildren();
  $('#preview-list').scrollTop = 0;
  $('#preview-count').textContent = 'Loading…';
  paintPreviewControls();
  const request = (origin.request || 0) + 1;
  await loadMorePreview(origin, currentWork?.work_id);
  if (previewCollection !== origin || request !== origin.request) return;
  paintPreviewCollection(currentWork?.work_id ?? detailWorkId);
}

$('#preview-sort').append(...[...$('#sort').options].map((option) => option.cloneNode(true)));
$('#preview-sort').onchange = () => {
  view.sort = $('#preview-sort').value;
  $('#sort').value = view.sort;
  save(VIEW_KEY, view);
  refillPreviewCollection();
};
$('#preview-collection').onchange = () => {
  const key = $('#preview-collection').value;
  if (!key) return;
  const wasReading = view.state === 'reading';
  Object.assign(view, { state: 'all', collection: '' },
    ['later', 'bookmarked', 'visited'].includes(key) ? { collection: key } : { state: key });
  if (key === 'reading' && !wasReading) { view.sortElsewhere = view.sort; view.sort = 'recent'; }
  else if (key !== 'reading' && wasReading && view.sortElsewhere) { view.sort = view.sortElsewhere; view.sortElsewhere = ''; }
  if (key === 'visited') view.sort = 'recent';
  $('#sort').value = view.sort;
  save(VIEW_KEY, view);
  paintActiveFilters();
  refillPreviewCollection();
};
$('#preview-filters').onclick = () => $('#open-filters').click();

function paintPreviewCollection(workId) {
  const origin = previewCollection;
  $('#preview-return').hidden = !origin;
  $('#preview-library').hidden = !origin;
  $('#detail').classList.toggle('from-collection', Boolean(origin));
  const list = $('#preview-list');
  const before = list.scrollTop;
  previewWatcher?.disconnect();
  previewWatcher = null;
  const more = $('#preview-more');
  more.hidden = true;
  $('#preview-choices').replaceChildren();
  if (!origin) return;
  paintPreviewControls();
  paintPreviewCount(origin);
  $('#preview-choices').append(...origin.works.map(work => previewChoice(work, workId, origin)));
  more.hidden = origin.works.length >= origin.total;
  list.scrollTop = before;
  previewWatcher = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) loadMorePreview(origin, workId);
  }, { root: list, rootMargin: '400px 0px' });
  previewWatcher.observe(more);
}
$('#preview-return').onclick = () => {
  if (!previewCollection) return;
  // A preview selection replaces the preview, so one Back still returns to the list.
  const destination = { route: 'library', params: { filters: previewCollection.filters,
    loaded: previewCollection.loaded }, tab: 'library', scrollY: previewCollection.scrollY };
  if (stack.peek()?.route === 'library') stack.back();
  renderPlace(destination, 'back');
};

async function openWork(workId, options = {}) {
  const origin = showing() === 'library' ? {
    filters: JSON.parse(JSON.stringify(view)), loaded: offset, total,
    scrollY: window.scrollY, works: libraryRows.slice(),
  } : showing() === 'detail' ? previewCollection : null;
  const collection = Object.hasOwn(options, 'collection') ? options.collection : origin;

  // Capture the current work before clearing its data. An in-place refresh is
  // the same destination, including its collection, and must not add a Back step.
  const destination = { workId: String(workId) };
  detailWorkId = String(workId);
  if (collection) destination.collection = collection;
  if (!options.replacePreview) go('detail', destination);
  else window.scrollTo(0, 0);
  // Leaving the reader invalidates its pending chapter. Claim this request
  // after that transition so it cannot invalidate the new story as well.
  const token = ++pending;
  paintNowReading('detail');
  currentWork = null;
  previewCollection = collection;
  if (collection?.filters) {
    Object.assign(view, collection.filters);
    save(VIEW_KEY, view);
    paintActiveFilters();
    $('#sort').value = view.sort;
  }
  paintPreviewCollection(workId);
  const box = $('#preview-story');
  const opening = document.createElement('p');
  opening.className = 'story-opening';
  opening.setAttribute('role', 'status');
  opening.append(icon('work'), 'Opening story…');
  box.replaceChildren(opening);

  let w;
  try {
    w = await api(`/api/works/${workId}`);
    if (!w?.work_id) throw new Error(w?.error || 'Could not open this story in your library.');
  } catch (e) {
    if (token === pending && showing() === 'detail') box.replaceChildren(failure(e.message, () => openWork(workId)));
    return;
  }
  if (token !== pending || showing() !== 'detail') return;    // the reader has already gone elsewhere

  currentWork = w;
  $('#reader-context').textContent = w.title || 'Reading';
  $('#reader-context').title = w.title || 'Reading';
  paintSearchPlaceholder();
  restoreDatabasePlace(positions, w);
  box.textContent = '';

  /* The head: what it is, who wrote it, and the line somebody decides on. */
  const head = document.createElement('header');
  head.className = 'work-head';

  const title = document.createElement('h1');
  title.className = 'work-title';
  title.textContent = w.title ?? '(untitled)';
  title.prepend(...marks(w));

  const by = document.createElement('p');
  by.className = 'work-by';
  const authors = authorsOf(w.authors);
  if (authors.length) {
    by.append('by ');
    authors.forEach((name, i) => {
      if (i) by.append(', ');
      const link = document.createElement('button');
      link.className = 'metapill';
      link.dataset.filter = 'author';
      link.dataset.value = name;
      link.textContent = name;
      by.append(link);
    });
  } else {
    by.textContent = 'by Anonymous';
  }

  head.append(title, by);
  box.append(head);

  if (w.summary) {
    const summary = document.createElement('div');
    summary.className = 'work-summary';
    for (const para of String(w.summary).split(/\n+/)) {
      if (!para.trim()) continue;
      const p = document.createElement('p');
      p.textContent = para;      // author's words: text, never markup
      summary.append(p);
    }
    box.append(summary);
  }

  /* The facts, as things rather than as a sentence.
     A rating is a way into the library; printed as grey text it is a dead
     end, and it was sitting in the same line as a word count. */
  box.append(workFacts(w));

  const saved = positions[workId];
  const reading = readingStatus(w);
  const status = document.createElement('p');
  status.className = 'work-reading-state';
  status.textContent = w.has_text ? readingLabel(w) : 'No saved chapters yet';
  if (w.has_text) {
    const copy = document.createElement('p'); copy.className = 'saved-copy';
    const count = w.chapters.length;
    copy.textContent = `${count} chapter${count === 1 ? '' : 's'} saved on this device${w.source === 'epub' ? ' · Imported EPUB' : w.source === 'mirror' ? ' · Recovered from an AO3 alternate site' : w.source === 'wayback' ? ' · Wayback snapshot ' + (w.source_file?.match(/\/web\/(\d{4})(\d{2})(\d{2})/)?.slice(1).join('-') || '') : ''}`;
    head.append(copy);
  }
  head.append(status);
  const actions = document.createElement('div');
  actions.className = 'actions';
  const read = document.createElement('button');
  read.className = 'primary';
  read.textContent = readingAction(w);
  read.onclick = () => readWork(w);
  if (!w.has_text) {
    read.disabled = true;
    read.textContent = 'Fetching…';
  }
  actions.append(read);
  if (reading.started && !reading.done && w.has_text) {
    const restart = document.createElement('button');
    restart.className = 'linkish';
    restart.textContent = 'Start again';
    restart.onclick = () => startAgain(w);
    actions.append(restart);
  }
  /* Finished is a state somebody is allowed to simply declare. The reader
     writes it on reaching the end of the last chapter, but a work read before
     this app existed, or read on the archive, or abandoned three chapters
     from the end and never coming back, needs saying rather than inferring. */
  if (w.has_text) {
    const done = Number(w.chapters_read) >= chapterTotal(w);
    const finish = document.createElement('button');
    finish.className = 'linkish';
    finish.textContent = done ? 'Not finished after all' : 'Mark finished';
    finish.onclick = async () => {
      finish.disabled = true;
      finishedThisVisit = null;
      await markFinished(workId, !done);
      toast(done ? 'Back on the reading shelf' : 'Marked finished');
      await refresh({ works: true, force: true });
      openWork(workId);
    };
    actions.append(finish);
  }
  head.append(actions);
  folio.decorateDetails(head, w);

  const participation = document.createElement('section'); participation.className = 'work-participation';
  const participationHeading = document.createElement('h2'); participationHeading.className = 'group';
  participationHeading.textContent = 'Keep & share';
  participation.append(participationHeading, archiveActions(w));
  box.append(participation);

  /* Tags, each group labelled above its own chips rather than beside them.
     A relationship tag can be longer than the screen; given the whole width it
     wraps, and given a quarter of it it does not. */
  const tags = document.createElement('div');
  tags.className = 'work-tags';
  for (const [kind, label] of [
    ['fandom', 'Fandom'], ['relationship', 'Relationships'], ['character', 'Characters'],
    ['category', 'Category'], ['warning', 'Warnings'], ['freeform', 'Tags'],
    ['series', 'Series'], ['collection', 'Collections'],
  ]) {
    const group = tagGroup(label, w.tags?.[kind]);
    if (group) tags.append(group);
  }
  if (tags.children.length) box.append(tags);

  /* What the archive says about it, and where it came from. */
  const details = document.createElement('dl');
  details.className = 'work-details';
  const detail = (label, value) => {
    if (value == null || value === '') return;
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    details.append(dt, dd);
  };
  detail('Kudos', w.kudos == null ? null : fmt(w.kudos));
  detail('Bookmarks', w.bookmark_count == null ? null : fmt(w.bookmark_count));
  detail('Hits', w.hits == null ? null : fmt(w.hits));
  detail('Your visits', visitLabel(w) ? `${visitLabel(w).replace(/ visits?$/, '')} (${visitBreakdown(w)})` : null);
  detail('Published', w.published);
  detail('Updated', w.updated && w.updated !== w.published ? w.updated : null);
  if (details.children.length) {
    /* Every other block on this page announces itself with a small label
       above it. This one never did, so five numbers in a bare grid butted
       straight up against the last row of tag chips and read as something
       the page had forgotten to finish. */
    const head = document.createElement('h3');
    head.className = 'group';
    head.textContent = 'On the archive';
    const section = document.createElement('section');
    section.className = 'work-detail-block';
    section.append(head, details);
    box.append(section);
  }

  /*
   * One control, not a chapter per row.
   *
   * A thirty-one chapter work turned the page into a wall of "Chapter N ·
   * 2,728 words" that buried the summary and the tags. The chapters are
   * navigation, so they live behind the same drawer the reader uses.
   */
  if (w.chapters.length > 1) {
    box.append(chapterList(w, workId, saved?.chapter ?? 1));
  }

  const hint = document.createElement('p');
  hint.className = 'swipe-hint';
  hint.textContent = 'Swipe left to start reading';
  box.append(hint);

  if (!w.has_text) await fetchOnArrival(workId, token);
}

/**
 * The chapters, on the page rather than only behind a control.
 *
 * They used to be one button opening a drawer, because a thirty-one chapter
 * work turned this page into a wall of "Chapter N · 2,728 words" that buried
 * the summary and the tags. That is still true of thirty-one; it was never
 * true of four. So a few are on the page, where the reader can see what they
 * are in the middle of and reach the next one, and the rest stay behind the
 * same drawer the reader uses.
 */
const CHAPTERS_SHOWN = 8;

function chapterList(w, workId, at) {
  const section = document.createElement('section');
  section.className = 'work-chapters';

  const head = document.createElement('h3');
  head.className = 'group';
  head.textContent = 'Chapters';
  section.append(head);

  /* Around where they are rather than always from the start: on chapter
     twenty-six the first eight are the least useful eight there are. */
  const all = w.chapters;
  let from = 0;
  if (all.length > CHAPTERS_SHOWN) {
    from = Math.min(Math.max(at - 1 - 2, 0), all.length - CHAPTERS_SHOWN);
  }
  const showing = all.slice(from, from + CHAPTERS_SHOWN);

  const list = document.createElement('div');
  list.className = 'chapter-rows';
  for (const ch of showing) {
    const row = document.createElement('button');
    row.className = 'chapter-row';
    row.classList.toggle('here', ch.number === at);
    row.innerHTML = '<span class="n"></span><span class="ct"></span><span class="mark"></span>';
    row.querySelector('.n').textContent = ch.number;
    row.querySelector('.ct').textContent = ch.title || `Chapter ${ch.number}`;
    // where you got to, so the list is a place rather than an index
    if (ch.number === at) row.querySelector('.mark').textContent = 'here';
    row.onclick = () => openChapter(workId, ch.number);
    list.append(row);
  }
  section.append(list);

  if (all.length > showing.length) {
    const open = document.createElement('button');
    open.className = 'linkish';
    open.textContent = `All ${all.length} chapters`;
    open.onclick = () => showChapterDrawer(workId, at);
    section.append(open);
  }
  return section;
}

/**
 * A work opened but not held fetches itself.
 *
 * Navigating to a work is the instruction to have it, the same way choosing
 * this app for a link is. Asking again with a button was a second tap for a
 * decision already made — and the button did exactly what Fetch again does,
 * by the same call.
 *
 * Immediate rather than queued: a queue is for a catalogue running for an
 * hour, and this is one work the reader is looking at now.
 */
async function fetchOnArrival(workId, token) {
  if (!isNative) return;
  try {
    await addWork(String(workId));
    if (token !== pending) return;      // they moved on while it was fetching
    tick('commit');
    openWork(workId);
  } catch (e) {
    if (token !== pending) return;
    const read = $('#detail .actions .primary');
    if (!read) return;
    read.disabled = false;
    read.textContent = 'Try fetching again';
    read.onclick = () => openWork(workId);
    toast(e.message);
  }
}

/* ----------------------------------------------------------------- reader */

let current = { workId: null, chapter: 1, count: 1 };

/**
 * How many chapters a work really has.
 *
 * chapter_count is metadata and metadata goes missing; the chapters actually
 * held answer it when it does. The same fallback the database uses to decide
 * what is still being read, so the reader and the shelf cannot disagree about
 * which chapter is the last one.
 */
const chapterTotal = (w) => Number(w?.chapter_count) || w?.chapters?.length || 1;

/*
 * A glance stays a glance; reading becomes reading.
 *
 * Jumping to a passage from a search result should not move the bookmark. You
 * are at chapter eleven, you search for a line, you land in chapter three,
 * you read the paragraph and leave — and you should still be at chapter
 * eleven. That much was right.
 *
 * What was wrong is that the flag was set when the chapter opened and cleared
 * only by opening another one deliberately, so it was a statement about how
 * you arrived rather than about what you did next. Arrive from a search and
 * then read the work for an hour, and nothing was written down all hour.
 *
 * So it expires. Once you have read about a screenful past where you landed,
 * this is not a glance any more and the place starts being kept. Viewing an
 * archived version never expires: that is an older copy of the text, and an
 * offset into it does not mean anything in the copy you have now.
 */
let readingIsTransient = false;
let transientFrom = 0;
let transientForever = false;

let chapterLoading = false;
async function openChapter(workId, number, { transient = false, visitId = null,
    privateMode = folio.reader.privateMode && String(current.workId) === String(workId),
    restore = null, history = false, find = false, suppliedWork = null, suppliedChapter = null } = {}) {
  capturePlace();
  if (privateMode) transient = true;
  folio.reader.before(workId, { transient, privateMode, history });
  chapterLoading = true;
  const token = ++pending;
  $('#chapter-ending').hidden = true;

  /* Entering the reader is acknowledged before the chapter is read. Turning a
     page is not: the swipe is already carrying the old page off, and a
     skeleton flashing behind it would be noise rather than feedback. */
  const arriving = showing() !== 'reader';
  const sessionId = visitId || (!arriving && !folio.reader.privateMode && String(current.workId) === String(workId) && !viewingArchive && current.visitId) || crypto.randomUUID();
  if (String(currentWork?.work_id) !== String(workId)) currentWork = null;
  if (arriving) {
    go('reader', { workId: String(workId), chapter: Number(number) || 1 });
    $('#workskin').replaceChildren(skeleton('line', 'line', 'line', 'line', 'line', 'line'));
    $('#reader-head').hidden = true;
    $('#endnotes').hidden = true;
    $('#chappos').textContent = '…';   // replaced once the chapter count is known
  }

  readingIsTransient = transient;
  transientFrom = window.scrollY;
  transientForever = privateMode || find;
  viewingArchive = false;
  $('#archive-banner').hidden = true;

  let w; let ch;
  try {
    const supplied = suppliedWork?.work_id === workId;
    const known = supplied ? suppliedWork : currentWork?.work_id === workId ? currentWork : null;
    [w, ch] = await Promise.all([
      known || api(`/api/works/${workId}`),
      supplied && suppliedChapter?.number === number ? suppliedChapter : api(`/api/works/${workId}/chapters/${number}`),
    ]);
    if (w.error || ch.error) throw new Error(w.error || ch.error);
  } catch (e) {
    if (token !== pending) return;
    $('#workskin').replaceChildren(
      failure(e.message, () => openChapter(workId, number, { transient, privateMode, find, restore, history, visitId })));
    return;
  }
  if (token !== pending) return;

  if (w !== currentWork && !transient) restoreDatabasePlace(positions, w);
  currentWork = w;
  $('#reader-context').textContent = w.title || 'Reading';
  $('#reader-context').title = w.title || 'Reading';
  paintSearchPlaceholder();

  /* A scroll write is queued 400ms after the last scroll and keyed on whatever
     `current` says when it fires. Changing `current` with one still pending
     files the old chapter's offset under the new chapter — which is then
     faithfully restored, landing the reader somewhere arbitrary in a chapter
     they have never seen. The chapter being left has already been recorded. */
  clearTimeout(posTimer);
  current = { workId, chapter: number, count: chapterTotal(w), visitId: sessionId };
  /* Going back into an earlier chapter is reading it again, and the end of
     the last one should count again when it is reached again. */
  if (number < chapterTotal(w)) finishedThisVisit = null;

  // the skin is already scoped to #workskin; this element holds one work's CSS,
  // replaced wholesale on every navigation
  $('#workskin').classList.toggle('plain-prose', !ch.css);
  $('#workskin-css').textContent = ch.css || '';
  $('#workskin').innerHTML = `<div class="userstuff">${ch.html}</div>`;
  chapterLoading = false;
  folio.reader.entered(w, number, { privateMode, transient, find, visit: sessionId });

  const notes = $('#endnotes');
  if (number >= w.chapter_count && w.end_notes_html) {
    notes.hidden = false;
    notes.innerHTML = '<h4>Notes</h4>';
    const body = document.createElement('div');
    body.innerHTML = w.end_notes_html;
    notes.append(body);
  } else {
    notes.hidden = true;
    notes.textContent = '';
  }

  /* The top of a chapter used to be bare prose: nothing said which work this
     was, and scrolling up to look for its front matter found nothing at all.
     The way back to the work was a book icon in a row of six, which is not
     something anyone reads as "the whole work". */
  const head = $('#reader-head');
  head.hidden = false;
  $('#rh-title').textContent = w.title ?? '(untitled)';
  $('#rh-by').textContent = authorsOf(w.authors)[0] ?? 'Anonymous';
  /* The archive's heading is "Chapter 1" or "Chapter 1: The Wedding", and it
     is stored whole. Said after "Chapter 1 of 9" the first half is the number
     for the third time in two lines, so only the part that is a name is kept
     — and a chapter with no name says nothing rather than saying it twice. */
  const named = chapterName(ch.title, number);
  $('#rh-chapter').textContent =
    `Chapter ${number} of ${w.chapter_count}${named ? ` \u00b7 ${named}` : ''}`;

  const pos = $('#chappos');
  pos.textContent = '';
  pos.append(icon('chapters', 'ic ic-chev'),
    document.createTextNode(`${number} / ${w.chapter_count}`));
  $('#prev').disabled = number <= 1;
  $('#next').disabled = number >= w.chapter_count;

  const nextChapter = w.chapters?.find(c => Number(c.number) === Number(number) + 1);
  const hasNext = Number(number) < chapterTotal(w);
  $('#chapter-ending-label').textContent = hasNext ? `End of chapter ${number}`
    : (w.complete ? 'You’ve reached the end' : 'You’re caught up');
  $('#read-next').hidden = !hasNext;
  $('#next-title').textContent = nextChapter
    ? chapterName(nextChapter.title, Number(number) + 1) || `Chapter ${Number(number) + 1}`
    : `Chapter ${Number(number) + 1}`;
  $('#chapter-ending').hidden = false;

  keepAwake(true);

  /* Replacing the chapter changes the height of the document, and the browser
     adjusts the scroll position afterwards to keep what was on screen on
     screen — after this line, undoing it. Scroll anchoring is turned off for
     the reader, and the position is set again on the next frame, once the new
     chapter has actually been laid out. */
  // A slider destination supersedes any saved paragraph in the target chapter.
  // Its pixel offset depends on the rendered height, including late font changes.
  const seeking = restore?.fraction != null;
  const seekOffset = () => Math.round(restore.fraction * Math.max(0, document.documentElement.scrollHeight - innerHeight));
  const offset = seeking ? seekOffset() : restore?.y ?? openingOffset(positions, workId, number, { transient });
  const place = seeking ? null : restore?.block ?? openingAnchor(positions, workId, number, { transient });
  readerOpenedAt = offset;
  showChrome();
  window.scrollTo(0, offset);
  /* The offset gets close at once; the place in the text is what is exact.
     It is found again once the chapter is laid out, and once more when its
     fonts have arrived, since a late font moves every line below it. */
  const settle = () => {
    if (current.workId !== workId || current.chapter !== number || $('#reader').hidden) return;
    if (place) returnToAnchor(place); else window.scrollTo(0, seeking ? seekOffset() : offset);
    readerOpenedAt = Math.round(window.scrollY);
    showChrome();
    updateProgress();
    readerAnchor = blockAtTop();
  };
  requestAnimationFrame(() => {
    settle();
    const settledAt = Math.round(window.scrollY);
    document.fonts?.ready.then(() => {
      // only if the reader has not moved in the meantime
      if ((place || seeking) && Math.abs(window.scrollY - settledAt) < 2) settle();
    });
  });
  updateProgress();

  /*
   * Opening a work is the thing that puts it on the Continue reading shelf,
   * and nothing recorded it before: only the scroll handler wrote anything,
   * so a work opened and read without scrolling left no trace.
   *
   * Being opened and being positioned are two different facts, so they are
   * two different calls. A peek from a search result must not move the
   * bookmark — jumping to a passage two chapters back and leaving should not
   * cost somebody the place they had reached — but it is still reading, and
   * it still belongs at the front of the shelf. Only the position is skipped.
   */
  if (!privateMode && !find) markOpened(workId);
  if (!transient) recordVisit(workId, sessionId).catch(e => toast(e.message));
  if (!transient) saveProgress(workId, number, offset);
  if (!transient) {
    nowReading = { workId: String(workId), title: w.title || '(untitled)', chapter: Number(number) || 1 };
  }
  $('#reader-images-status').textContent = '';
  if (!privateMode && !find) collectImages(workId).catch(e => {
    if (current.workId === workId && current.chapter === number) $('#reader-images-status').textContent = e.message;
  });
}

// moving by hand is deliberate, so the bookmark starts following again
$('#prev').onclick = () => openChapter(current.workId, current.chapter - 1);
$('#next').onclick = () => openChapter(current.workId, current.chapter + 1);
$('#read-next').onclick = () => {
  if (!viewingArchive && current.chapter < current.count) openChapter(current.workId, current.chapter + 1);
};
$('#ending-contents').onclick = () => showChapterDrawer(current.workId, current.chapter);

/**
 * The chapter drawer, shared by the work page and the reader.
 *
 * Read chapters are marked, and the one you are on is highlighted and scrolled
 * to — in a fifty chapter work, opening at the top means scrolling to find
 * where you already are.
 */
async function showChapterDrawer(workId, at) {
  /* This used to return silently when the work in hand was not the one asked
     for, so the control did nothing at all and said nothing about why. The
     list is what it needs; if it does not have it, it fetches it. */
  const work = currentWork?.work_id === workId && currentWork.chapters
    ? currentWork
    : await api(`/api/works/${workId}`).catch(() => null);
  if (!work?.chapters?.length) { toast('That work has no chapter list'); return; }
  currentWork = work;
  const list = $('#chapter-list');
  list.textContent = '';
  const readTo = positions[workId]?.chapter ?? 0;

  for (const c of work.chapters) {
    const b = document.createElement('button');
    b.className = c.number === at ? 'at' : (c.number < readTo ? 'read' : '');
    b.innerHTML = '<span class="num"></span><span class="name"></span><span class="len"></span>';
    b.querySelector('.num').textContent = c.number;
    b.querySelector('.name').textContent = c.title ?? `Chapter ${c.number}`;
    b.querySelector('.len').textContent = `${fmt(c.words)}w`;
    b.onclick = () => { closeSheet($('#chapters-dialog')); openChapter(workId, c.number); };
    list.append(b);
  }
  openSheet($('#chapters-dialog'));
  list.querySelector('.at')?.scrollIntoView({ block: 'center' });
}

/* The chapter, on the archive. Chapter ids are the archive's own and are not
   stored here, so this opens the full-work view at the right anchor — which is
   the same place, reached by a route that needs nothing we do not have. */
/**
 * Up to the work, which is not the same as back.
 *
 * The only route, deliberately. The head of the chapter used to carry a link
 * saying the same thing, which meant two ways to one place — and a text link
 * in the middle of the reading column, where nothing else is tappable.
 *
 * A card on the Continue reading shelf opens the chapter directly, so the
 * work's own page was never visited and Back rightly returns to the shelf. That
 * left no route to it at all: the summary, the tags, the chapter list, the
 * kudos button. This is that route, and it exists whether or not the work page
 * happens to be behind us.
 */
$('#to-work').onclick = () => upToWork(current.workId);
/**
 * The work being read, as a record rather than an id.
 *
 * The reader knows which work it is showing and not much else: arriving from
 * Continue reading opens a chapter without ever opening the work, so the last
 * work anybody looked at may be a different one entirely. Asked for when it
 * is needed, which is only when somebody is about to act on it.
 */
async function workBeingRead() {
  const id = String(current.workId ?? '');
  if (!id) return null;
  if (currentWork && String(currentWork.work_id) === id) return currentWork;
  try {
    return await api(`/api/works/${id}`);
  } catch {
    return null;
  }
}

/*
 * Kudos, a bookmark and a comment, from the chapter they are about.
 *
 * Kudos had a button on the chapter bar and the other two had nowhere at all:
 * bookmarking or commenting meant leaving the chapter, finding the work's
 * page, and coming back. They are one decision made in one moment — the end
 * of a chapter — so they belong in one place, and that place is the sheet
 * that already holds the rest of the way out of a chapter.
 */
/* One behaviour each, whichever control asked — the bar on a tablet, the
   sheet on a phone. Two copies of this would be two things to keep in step. */
async function kudosOnThisChapter() {
  closeSheet($('#reader-menu'));
  giveKudos(current.workId, $('#kudos-here'));
}

async function bookmarkThisChapter() {
  const w = await workBeingRead();
  if (!w) { toast('That work is not here'); return; }
  closeSheet($('#reader-menu'));
  /* Bookmarked is a state, and making one is not the same as changing one.
     Changing it is done on the archive, where the notes and tags live. */
  if (w.in_bookmarks) { openOnArchive(String(w.work_id)); return; }
  $('#bm-notes').value = '';
  $('#bm-tags').value = '';
  $('#bm-private').checked = false;
  $('#bm-rec').checked = false;
  $('#bm-status').hidden = true;
  bookmarkTarget = w;
  openSheet($('#bookmark-dialog'));
}

async function commentOnThisChapter() {
  const w = await workBeingRead();
  if (!w) { toast('That work is not here'); return; }
  closeSheet($('#reader-menu'));
  $('#cm-text').value = '';
  $('#cm-status').hidden = true;
  commentTarget = w;
  openSheet($('#comment-dialog'));
}

for (const [id, act] of [
  ['#kudos-here', kudosOnThisChapter], ['#reader-kudos', kudosOnThisChapter],
  ['#bookmark-here', bookmarkThisChapter], ['#reader-bookmark', bookmarkThisChapter],
  ['#comment-here', commentOnThisChapter], ['#reader-comment', commentOnThisChapter],
]) {
  $(id).onclick = act;
}

$('#on-archive').onclick = () => {
  if (!current.workId) return;
  openOnArchive(`/works/${current.workId}?view_full_work=true#chapter-${current.chapter}`);
};

$('#chappos').onclick = () => currentWork && showChapterDrawer(current.workId, current.chapter);

function updateProgress() {
  folio.reader.update();
}

/**
 * Reaching the end, written down rather than worked out afterwards.
 *
 * Progress is stored as chapters completed, and a chapter completes by being
 * left: opening chapter 6 of 6 stores five. Nothing ever stored the sixth, so
 * a work read here from first line to last stayed "reading" for ever, and
 * Home's finished count and words read were short by every work anybody had
 * genuinely finished in this app.
 *
 * The end of the last chapter is a real event and this is where it happens.
 * Not a peek — arriving two chapters back from a search result and scrolling
 * to the foot of that chapter is not finishing a work — and not twice, since
 * the last screenful fires the scroll handler repeatedly.
 */
let finishedThisVisit = null;

/* Where the chapter opened. Reaching the end has to mean something moved. */
let readerOpenedAt = 0;

function noteReachedTheEnd() {
  if (!current.workId || readingIsTransient) return;
  if (current.chapter < (current.count || 1)) return;
  if (finishedThisVisit === current.workId) return;

  /* The rule itself is in core/reading.js, as arithmetic on four numbers.
     It was three conditions on `window` written inline here, which is the one
     place no test could reach it — and it was wrong in a way that only showed
     up on a phone, by finishing works nobody had read. */
  if (!reachedTheEnd({
    scrollY: window.scrollY,
    innerHeight: window.innerHeight,
    scrollHeight: document.documentElement.scrollHeight,
    openedAt: readerOpenedAt,
  })) return;

  finishedThisVisit = current.workId;
  folio.reader.finish();
  markFinished(current.workId, true);
}

/*
 * The controls get out of the way of the reading.
 *
 * The rule is in core/reading.js; this is the part that has to touch the
 * document. Nothing is removed — the bar comes back on any movement back up
 * the page, which is the same gesture as reaching for it.
 */
let chromeLastY = 0;
let chromeAway = false;

function quietenChrome() {
  const away = chromeHidden({
    scrollY: window.scrollY,
    lastY: chromeLastY,
    innerHeight: window.innerHeight,
    scrollHeight: document.documentElement.scrollHeight,
    hidden: chromeAway,
  });
  /* Only the movements big enough to have a direction move the mark, or a
     slow drift never adds up to one. */
  if (Math.abs(window.scrollY - chromeLastY) > 24) chromeLastY = window.scrollY;
  if (away === chromeAway) return;
  chromeAway = away;
  $('#chapnav').classList.toggle('away', away);
}

/** A chapter opens with its controls in view, whatever the last one did. */
function showChrome() {
  chromeAway = false;
  chromeLastY = window.scrollY;
  $('#chapnav').classList.remove('away');
}

/* Remember the place, but not on every scroll event — that writes constantly. */
let posTimer;
function capturePlace() {
  clearTimeout(posTimer);
  if (readerSearchOpen || chapterLoading || readingIsTransient || !current.workId || $('#reader').hidden) return;
  nowReading = { workId: String(current.workId), title: currentWork?.title || '(untitled)', chapter: current.chapter };
  readerAnchor = blockAtTop();     // also in case the screen changes shape next
  positions[current.workId] = {
    chapter: current.chapter, y: Math.round(window.scrollY), at: Date.now(),
    /* Above the first paragraph — still in the title and notes — there is
       no place in the text yet, and the offset is the honest record. */
    block: readerAnchor && readerAnchor.within >= 0 ? readerAnchor : null,
  };
  save(POS_KEY, positions);
  saveProgress(current.workId, current.chapter, window.scrollY);
  put('anchor:' + current.workId, positions[current.workId], current.workId);
  persist();
}
function flushReading() {
  capturePlace();
  folio.reader.stop();
}
// Android can pause the Activity before the normal scroll debounce has fired.
window.__saveReadingPlace = () => {
  if (!document.hidden && showing() === 'reader') capturePlace();
};
addEventListener('pagehide', flushReading);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushReading();
  else if (!readingIsTransient) folio.reader.measure();
});
addEventListener('scroll', () => {
  if ($('#reader').hidden || !current.workId) return;
  updateProgress();
  quietenChrome();
  clearTimeout(posTimer);
  const atNavigation = navigationGeneration;
  posTimer = setTimeout(() => {
    if (readerSearchOpen || $('#reader').hidden || atNavigation !== navigationGeneration) return;
    /* Far enough past where the search dropped you that this is no longer a
       glance at a passage but reading the work. */
    if (readingIsTransient && !transientForever
        && Math.abs(window.scrollY - transientFrom) > window.innerHeight) {
      readingIsTransient = false;
      folio.reader.entered(currentWork, current.chapter, { visit: current.visitId });
      recordVisit(current.workId, current.visitId).catch(e => toast(e.message));
    }
    if (readingIsTransient) return;
    capturePlace();
    noteReachedTheEnd();
  }, 400);
}, { passive: true });

/*
 * Keeping your place when the screen changes shape.
 *
 * A phone that folds changes the width of the column mid-chapter, and the
 * text reflows to a different height — so the pixel offset the reader was
 * saved at now points somewhere else entirely, usually a screenful or two
 * out. A paragraph does not move: it is the same paragraph at either width.
 * So the place is remembered as a paragraph and how far into it you had got,
 * and that survives a fold, an unfold and a change of type size alike.
 */
function blockAtTop(edge = 0) {
  let blocks = $('#workskin .userstuff')?.children;
  if (!blocks) return null;
  const plain = $('#workskin').classList.contains('plain-prose');
  // Imported chapters can wrap hundreds of paragraphs in a single div.
  // Keep the outer index for older saves and follow the wrappers to the prose.
  let anchor = null;
  for (let depth = 0; depth < 16 && blocks.length; depth++) {
    let start = 0;
    if (plain) {
      let end = blocks.length;
      while (end - start > 12) {
        const mid = (start + end) >>> 1;
        const box = blocks[mid].getBoundingClientRect();
        if (!box.height) break;
        if (box.bottom <= edge) start = mid + 1;
        else end = mid;
      }
    }
    let child;
    for (let i = start; i < blocks.length; i++) {
      const box = blocks[i].getBoundingClientRect();
      if (!box.height || box.bottom <= edge) continue;
      const within = (edge - box.top) / box.height;
      if (!anchor) anchor = { index: i, within };
      else {
        (anchor.path ??= []).push(i);
        anchor.within = within;
      }
      child = blocks[i];
      break;
    }
    if (!child?.matches('div, section, article, blockquote, ol, ul, li')) break;
    blocks = child.children;
  }
  return anchor;
}

function returnToAnchor(anchor, edge = 0) {
  if (!anchor) return;
  let block = $('#workskin .userstuff')?.children[anchor.index];
  if (Array.isArray(anchor.path)) {
    for (const i of anchor.path) block = block?.children[i];
  }
  if (!block) return;
  const box = block.getBoundingClientRect();
  window.scrollTo(0, Math.max(0, window.scrollY + box.top + anchor.within * box.height - edge));
}

// Focus and comparison can change the column width without a window resize.
// Keep the first visible passage just below the controls in both layouts.
function reflowReader(change) {
  const edge = () => {
    const bar = $('#bar').getBoundingClientRect().bottom;
    const dock = $('#chapnav').getBoundingClientRect();
    return dock.top <= bar + 2 ? Math.max(bar, dock.bottom) : bar;
  };
  const anchor = window.scrollY > 0 ? blockAtTop(edge()) : null;
  change();
  if (anchor) returnToAnchor(anchor, edge());
  chromeLastY = window.scrollY;
  readerAnchor = blockAtTop();
  updateProgress();
}

/*
 * The manifest claims screenSize and screenLayout, so folding does not
 * recreate the activity — which is what keeps a chapter open and a download
 * running across a fold. The shell calls this to say the shape changed.
 */
function onScreenResized() {
  for (const r of $$('.rail')) markOverflow(r);
  if ($('#reader').hidden || !current.workId) return;
  const anchor = readerAnchor;
  const text = $('#workskin').firstElementChild;
  // after the reflow, not during it
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if ($('#reader').hidden || $('#workskin').firstElementChild !== text || readerSearchOpen) return;
    if (anchor && anchor.within >= 0) returnToAnchor(anchor);
    updateProgress();
  }));
}

let readerAnchor = null;
window.__resized = onScreenResized;

/* ------------------------------------------------------- feeling like an app */

const nativeShell = typeof window !== 'undefined' ? window.ArchiveNative : undefined;

/** Hold the screen awake while a chapter is open, the way reading apps do. */
function keepAwake(on) {
  try { nativeShell?.keepAwake?.(Boolean(on)); } catch { /* browser: no such thing */ }
}

/**
 * Swipe between chapters.
 *
 * Deliberately ignores anything starting within 24px of the left edge: that
 * belongs to Android's own back gesture, and an app that fights the system
 * gesture is worse than one with no gestures at all.
 *
 * Requires a mostly-horizontal movement so it cannot fire while someone is
 * scrolling the page, which is what they are doing almost all of the time.
 */
/**
 * Turning a page, felt rather than guessed at.
 *
 * The gesture used to be a secret command: touchstart remembered where a
 * finger landed, touchend measured how far it had gone, and nothing moved in
 * between. A swipe that was going to succeed looked exactly like one that was
 * going to be cancelled, and the chapter changed only once the finger had
 * already lifted.
 *
 * Now the page travels with the finger, resists where there is nothing to turn
 * to, and either completes or visibly settles back. The requirement is not the
 * animation — it is that the surface answers the finger continuously.
 */
/**
 * Whether this point belongs to something that scrolls sideways itself.
 *
 * A tag row and a shelf of cards both pan horizontally, and a finger that
 * lands on one is asking for that pan, not for a page turn.
 */
function scrollsSideways(node, direction) {
  if (node?.closest?.('#preview-library')) return true;
  for (let el = node; el && el !== document.body; el = el.parentElement) {
    const { scrollWidth, clientWidth, scrollLeft } = el;
    if (scrollWidth <= clientWidth + 4) continue;      // cheap test before styles
    const style = { scrollWidth, clientWidth, scrollLeft, overflowX: getComputedStyle(el).overflowX };
    if (ownsHorizontal(style, { direction })) return true;
  }
  return false;
}

const SWIPE = {
  OUT: DURATION.base,     // carrying a committed page off screen
  IN: DURATION.enter,     // bringing the next one on, which travels further
};


/**
 * @param el        the view that receives the gesture
 * @param surface   the element whose --page-x is animated (the content, not
 *                  the chrome: the chapter bar must not slide off with the prose)
 */
/**
 * Turning a page.
 *
 * The gesture itself lives in core/swipe.js so it can be run outside a
 * browser: two attempts at fixing page turns were made by reasoning about this
 * code and shipping an APK, and both were wrong. Everything it touches is
 * passed in, and there are tests that drive a fake finger across a fake
 * surface and assert that the page turned.
 */
/**
 * A page turn is heard anywhere on the screen it belongs to.
 *
 * It used to be heard only inside the element that moves, and a screen is not
 * only that element. The tab bar sits over the foot of the work page; a
 * button's widened tap area covers more than the button; the page is largely
 * rows that may have claimed the movement already. Any of those and the
 * gesture never arrived — which from the outside is a gesture that does
 * nothing, and the reason to reach for the button instead.
 *
 * So the whole document listens, and each swipe says which screen is its own.
 * A sheet on top owns everything while it is open.
 */
function wireSwipe(el, { onLeft = null, onRight = null, canLeft = null, canRight = null,
                         screen = null } = {}) {
  return createSwipe(el, {
    surface: document,
    active: () => showing() === (screen ?? el.id) && !$('dialog[open]'),
    onLeft: onLeft ?? (() => openChapter(current.workId, current.chapter + 1)),
    onRight: onRight ?? (() => openChapter(current.workId, current.chapter - 1)),
    canLeft: canLeft ?? (() => !viewingArchive && current.chapter < current.count),
    canRight: canRight ?? (() => !viewingArchive && current.chapter > 1),
    viewportWidth: () => window.innerWidth,
    scrollsSideways,
    reduceMotion,
    onCommit: () => { tick('commit'); suppressMotion = true; },
    onReject: () => tick('reject'),
    duration: { out: DURATION.base, in: DURATION.enter, settle: DURATION.base },
    frame: (fn) => { suppressMotion = false; requestAnimationFrame(fn); },
  });
}

/**
 * Backwards, all the way out.
 *
 * Swiping right walked back a chapter at a time and then stopped dead at the
 * first one, resisting — which is honest about there being no chapter zero,
 * but wrong about there being nowhere to go. Backwards from the first chapter
 * is the work itself.
 *
 * Forwards keeps its resistance at the last chapter, because past the end of
 * a work there genuinely is nothing.
 */
wireSwipe($('#reader'), {
  screen: 'reader',
  canRight: () => !viewingArchive && Boolean(current.workId),
  onRight: () => (current.chapter > 1
    ? openChapter(current.workId, current.chapter - 1)
    : upToWork(current.workId)),
});

/**
 * Swipe left on a work to start reading it.
 *
 * The same gesture that turns a page in the reader opens the work from its
 * detail page, so the motion means the same thing throughout: onward.
 */
wireSwipe($('#detail'), {
  screen: 'detail',
  canLeft: () => Boolean(currentWork),
  onLeft: () => {
    if (!currentWork) return;
    const at = positions[currentWork.work_id]?.chapter ?? 1;
    return openChapter(currentWork.work_id, at);
  },
  /* And back out again the way you came in. Onward was a gesture and returning
     was not, which left the movement meaning something in one direction and
     nothing at all in the other. */
  canRight: () => stack.depth > 0,
  onRight: () => goBack(),
});

/**
 * Keys that do what they do everywhere else.
 *
 * Ignored while typing, so a search for "next" does not turn a page.
 */
addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName ?? '');
  if (typing) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }

  if (e.key === '/' ) { e.preventDefault(); $('#q').focus(); return; }
  if (e.key === 'Escape') { if (window.__onBack()) e.preventDefault(); return; }

  if (!$('#reader').hidden) {
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      if (current.chapter < current.count) { e.preventDefault(); openChapter(current.workId, current.chapter + 1); }
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      if (current.chapter > 1) { e.preventDefault(); openChapter(current.workId, current.chapter - 1); }
    } else if (e.key === 'c') {
      e.preventDefault();
      if (currentWork) showChapterDrawer(current.workId, current.chapter);
    }
  }
});

/* ------------------------------------------------------------- dialogues */

for (const button of $$('[data-theme-choice]')) {
  button.onclick = () => { prefs.theme = button.dataset.themeChoice; applyPrefs(); };
}
for (const button of $$('[data-face-choice]')) {
  button.onclick = () => { prefs.face = button.dataset.faceChoice; applyPrefs(); };
}
$('#reset-reading').onclick = () => {
  const { haptics, imgurProxy } = prefs;
  Object.assign(prefs, READING_DEFAULTS, { haptics, imgurProxy });
  applyPrefs();
  toast('Reading settings reset');
};

$('#typo').onclick = openReadingSettings;
for (const b of $$('[data-close]')) b.onclick = () => closeSheet($(`#${b.dataset.close}`));

for (const [id, key, transform] of [
  ['theme', 'theme', String], ['face', 'face', String], ['align', 'align', String],
  ['bg', 'bg', String], ['fg', 'fg', String],
  ['weight', 'weight', Number], ['size', 'size', Number], ['lh', 'lh', Number],
  ['margin', 'margin', Number], ['vmargin', 'vmargin', Number],
]) {
  const input = $(`#${id}`);
  input.value = prefs[key];
  let debounce;
  input.addEventListener('input', () => {
    prefs[key] = transform(input.value);
    if (key === 'face') {
      clearTimeout(debounce);                 // don't request a half-typed family
      debounce = setTimeout(applyPrefs, 400);
      save(PREFS_KEY, prefs);
      return;
    }
    // touching a colour is an unambiguous request for a custom theme
    if ((key === 'bg' || key === 'fg') && prefs.theme !== 'custom') {
      prefs.theme = 'custom';
      $('#theme').value = 'custom';
    }
    applyPrefs();
  });
}

/* ------------------------------------------------------------------ start */

/**
 * Going to one of the places the app is made of.
 *
 * The tab bar's job, and now the reader's More sheet's too — a chapter is the
 * one screen with no tabs, and its only way back into the app used to be Back
 * pressed until something recognisable appeared.
 */
function goToTab(tab) {
  const route = tab === 'search' ? 'results' : tab;

  /*
   * The way you came, kept.
   *
   * This emptied the stack, on the reasoning that a tab is a new top-level
   * branch. What that meant in the hand: Home, a work, the reader, More,
   * Home — and Back closes the app, having thrown away everything you were
   * looking at three taps ago. Back retraces now, the way it does everywhere
   * else in the app and everywhere else on the system. Pressing the tab you
   * are already on is not a journey and leaves no trace.
   */
  if (showing() !== route) stack.go(here(), { route, params: {} });

  if (route === 'settings') { show('settings', 'lateral'); buildSettings(); return; }
  if (route === 'activity') { show('activity', 'lateral'); buildActivity(); return; }
  if (route === 'results') {
    /* The results screen is one reused element, so arriving at it with an
       empty box used to show whatever was searched for last — an old result
       set under a field that says nothing was asked. */
    if (!$('#q').value.trim()) {
      $('#results').innerHTML =
        '<p class="empty">Search your library — works, tags, and every word held.</p>';
    }
    show('results', 'lateral');
    $('#q').focus();
    return;
  }
  show(route, 'lateral');
  if (route === 'library' && !offset) loadMore(true);
  // Home is refreshed by show(), the same way arriving at it any other way is
}

for (const b of $$('#tabs [data-tab]')) b.onclick = () => goToTab(b.dataset.tab);

$('#reader-more').onclick = () => {
  $('#reader-images').hidden = !isNative || viewingArchive;
  openSheet($('#reader-menu'));
};
for (const b of $$('#reader-menu [data-go]')) {
  b.onclick = () => { closeSheet($('#reader-menu')); goToTab(b.dataset.go); };
}

/* --------------------------------------------------------------- account */

function paintAccount() {
  const button = $('#account');
  if (!button) return;
  if (!isNative) { button.textContent = 'App only'; button.disabled = true; return; }
  const on = signedIn();
  button.textContent = on ? 'Sign out' : 'Sign in';
  button.classList.toggle('on', on);
  button.onclick = () => {
    if (on) { signOut(); forgetArchiveUser(); toast('Signed out'); paintAccount(); }
    else { closeSheet($('#typography')); signIn(); }
  };
}

/**
 * The shell calls this when the notification is tapped.
 *
 * A notification about a download has one sensible destination, and it is not
 * wherever the app happened to be left.
 */
window.__open = (where) => {
  if (!VIEWS.includes(String(where))) return;
  /* Arriving from outside is still arriving from somewhere: if the app was
     open at a chapter, Back belongs to that chapter and not to the desktop. */
  if (showing() !== String(where)) stack.go(here(), { route: String(where), params: {} });
  show(String(where), 'lateral');
  if (where === 'activity') buildActivity();
};

/* The shell calls this when the archive's login page has finished with us. */
window.__signedIn = (ok) => {
  /* Signing in may be a different person from the one signed in before. */
  forgetArchiveUser();
  paintAccount();
  toast(ok ? 'Signed in to the archive' : 'Not signed in');
  if (ok) $('#addwork-signin').hidden = true;
  if (ok) scheduleAutoDownloads();
};

/* ------------------------------------------------------------ add a work */

const addDialog = $('#addwork');

function startPost(postId, background = false) {
  if (!isNative) { toast('Open this post in the Android app'); return; }
  if (!background) {
    closeSheet(addDialog);
    go('activity');
  }
  if (jobs.list().some(j => j.source?.kind === 'post' && j.source.postId === postId
      && !['done', 'cancelled'].includes(j.state))) {
    if (!background) { buildActivity(); toast('This post is already in Downloads'); }
    return;
  }
  const id = jobs.add({ author: 'X thread', part: postId, source: { kind: 'post', postId }, open: true });
  // Apply a pending cold-start Pause or Stop before starting any lookup.
  queueMicrotask(() => readPostLinks(id, postId));
}

// Android can receive several shares before this page is ready. Acknowledge
// only the IDs in this snapshot, after their jobs are safely in SQLite.
window.__queueSharedPosts = () => {
  const native = window.ArchiveNative;
  if (!native?.sharedPosts || !nativeStatus().hasDatabase) return;
  const ids = JSON.parse(native.sharedPosts());
  if (!Array.isArray(ids) || !ids.length) return;
  for (const id of ids) startPost(id, true);
  if (keepQueue()) {
    for (const id of ids) native.postQueued(id);
    // A repeated share can have replaced the paused notification.
    lastSaid = '';
    sayWhatIsHappening();
  }
};

async function readPostLinks(id, postId) {
  const check = async () => {
    if (!(await jobs.waitUntilRunnable(id))) throw new Error('Stopped');
  };
  const resolve = async run => {
    await check();
    return paced(async () => {
      if (jobs.isStopped(id)) throw new Error('Stopped');
      return run();
    });
  };
  try {
    let skippedDeleted = false;
    const { workIds, failed, incomplete } = await postWorks(postId, {
      request: async key => { await check(); return requestPost(key); },
      resolveChapter: chapter => resolve(() => workIdForChapter(chapter)),
      resolveSeries: series => resolve(async () => (await addWork(AO3 + '/series/' + series)).workIds),
      onProgress: async ({ level, checked, workIds: found }) => {
        await check();
        jobs.note(id, { say: `Level ${level} · ${checked} thread check${checked === 1 ? '' : 's'}` });
        if (!found.length) return;
        const held = heldWithText(found, { unknownIsHeld: false });
        const deleted = deletedAmong(found);
        if (deleted.size) skippedDeleted = true;
        jobs.append(id, found.filter(work => !held.has(work) && !deleted.has(work)));
      },
    });
    await check();
    const issue = [];
    if (incomplete) issue.push('Some threads could not be checked in full');
    if (failed) issue.push(failed + (failed === 1 ? ' link could' : ' links could') + ' not be resolved');
    const say = jobs.details(id)?.total ? '' : !workIds.length ? 'No accessible AO3 works found'
      : skippedDeleted ? 'No new works. Previously deleted works were skipped.' : 'Already in your library';
    jobs.note(id, { say, issue: issue.join(' · ') || null });
  } catch (error) {
    if (!jobs.isStopped(id)) jobs.note(id, { say: 'Post unavailable', issue: error.message });
  } finally {
    jobs.seal(id);
    keepQueue();
  }
}

function startBookmarkList({ user, pseud = null }) {
  if (!isNative || !signedIn()) { closeSheet(addDialog); showAccountForDownloads(); return; }
  const source = { kind: 'bookmark-list', user, pseud };
  const existing = jobs.list().find(job => {
    const saved = jobSource(job);
    return saved.kind === source.kind && saved.user === user && saved.pseud === pseud
      && !['done', 'cancelled'].includes(job.state);
  });
  closeSheet(addDialog);
  go('activity');
  if (existing) { buildActivity(); toast('This bookmark list is already in Downloads'); return; }
  const name = pseud === null ? user : `${pseud} (${user})`;
  const id = jobs.add({ author: name, part: 'bookmarks', source, workIds: [], open: true });
  toast(`Reading ${name}'s bookmarks`);
  void walkAuthor(name, { listing: 'bookmarks', jobId: id })
    .catch(error => toast(error.message)).finally(() => jobs.seal(id));
}

const listFile = $('#work-list-file');
$('#add-work-list').onclick = () => {
  if (!isNative) { toast('Import links in the Android app'); return; }
  listFile.click();
};
listFile.onchange = async () => {
  const file = listFile.files[0];
  listFile.value = '';
  if (!file) return;
  try {
    if (file.size > 1024 * 1024) throw new Error('Choose a text file up to 1 MB.');
    const ids = workListIds(await file.text());
    if (!addDialog.open) return;
    const held = heldWithText(ids, { unknownIsHeld: false }), deleted = deletedAmong(ids);
    const workIds = ids.filter(id => !held.has(id) && !deleted.has(id));
    if (!workIds.length) throw new Error('All works are already saved or were previously deleted.');
    const dialog = $('#work-list-dialog');
    $('#work-list-summary').textContent = `Queue ${fmt(workIds.length)} of ${fmt(ids.length)} unique works? Downloads skips saved and previously deleted works.`;
    const queue = $('#queue-work-list');
    queue.disabled = false;
    queue.onclick = () => {
      queue.disabled = true;
      closeSheet(dialog);
      jobs.add({ author: 'AO3 links', part: 'works', source: { kind: 'works' }, workIds });
      go('activity');
      buildActivity();
    };
    closeSheet(addDialog);
    openSheet(dialog);
  } catch (error) {
    const status = $('#addwork-status');
    status.hidden = false;
    status.className = 'addwork-status bad';
    status.textContent = error.message;
  }
};

$('#add-epubs').onclick = () => { closeSheet(addDialog); $('#import-epubs').click(); };
$('#add-bookmarks').onclick = () => { closeSheet(addDialog); openBookmarkSync(); };

$('#add').onclick = async () => {
  $('#addwork-status').hidden = true;
  $('#addwork-url').value = '';
  openSheet(addDialog);
  // most links arrive from somewhere else, so offer what is on the clipboard
  try {
    const pasted = await navigator.clipboard?.readText?.();
    if (pasted && (/\/works\/\d+/.test(pasted) || bookmarkListTarget(pasted) || postIdFrom(pasted))) $('#addwork-url').value = pasted.trim();
  } catch { /* no clipboard permission; typing still works */ }
  $('#addwork-url').focus();
};

async function submitAddWork() {
  const input = $('#addwork-url').value.trim();
  if (!input) return;
  const post = postIdFrom(input);
  if (post) { startPost(post); return; }
  const status = $('#addwork-status');
  const button = $('#addwork-go');

  status.hidden = false;
  status.className = 'addwork-status';
  status.textContent = 'Fetching…';
  button.disabled = true;

  try {
    const bookmarks = bookmarkListTarget(input);
    if (bookmarks) { startBookmarkList(bookmarks); return; }
    /*
     * Pasting a link outranks a refusal made last month.
     *
     * Everything automatic honours the tombstone — that is the point of it —
     * but somebody typing in the address of a work they deleted is asking for
     * this work today, and a refusal that cannot be revoked by asking plainly
     * is a bug wearing a safeguard's clothes. Only this path clears it; the
     * queue calls the same fetch and must not.
     */
    const named = linkTarget(input);
    if (named.kind === 'work') await allowAgain(String(named.workId)).catch(() => {});

    const out = await addWork(input);
    status.className = 'addwork-status ok';

    /* A series is a batch, so it goes through the queue like any other batch:
       paced, visible, and able to be paused. It used to download itself, one
       work straight after another, which is sequential rather than paced. */
    if (out.kind === 'series') {
      const queued = queueSeries(out);
      status.textContent = queued
        ? `Queued ${fmt(out.count)} work${out.count === 1 ? '' : 's'} from the series`
        : 'Those works are all here already';
    } else {
      status.textContent = `${out.added === false ? 'Updated' : 'Added'} “${out.title}” — `
        + `${out.chapters} chapter${out.chapters === 1 ? '' : 's'}`;
    }

    // the library and home shelves are both stale now
    await refresh({ works: true, force: true });
    setTimeout(() => {
      closeSheet(addDialog);
      if (out.workId) openWork(out.workId);
    }, out.kind === 'series' ? 1400 : 700);
  } catch (e) {
    status.className = 'addwork-status bad';
    status.textContent = e.message;
    // the commonest reason a work refuses is that it is locked to members
    $('#addwork-signin').hidden = !(isNative && !signedIn() && /restricted|login|403|404/i.test(e.message));
  } finally {
    button.disabled = false;
  }
}

// Only the newest incoming link may take over the screen. Dismissing the
// progress sheet leaves the save running and keeps the current story open.
let linkGeneration = 0;
window.__openLink = async (link) => {
  if (!link) return;
  const generation = ++linkGeneration;
  const sheet = $('#link-progress');
  const post = postIdFrom(link);
  const bookmarks = bookmarkListTarget(link);
  const target = linkTarget(link);
  const story = target.kind === 'work' || target.kind === 'chapter';
  if (!story) closeSheet(sheet);
  if (post) { startPost(post); return; }
  if (bookmarks) { startBookmarkList(bookmarks); return; }

  const from = navigationGeneration;
  const active = () => generation === linkGeneration && from === navigationGeneration
    && (!story || (sheet.open && !sheet.classList.contains('sheet-out')));
  const onProgress = message => {
    if (active() && story) $('#link-stage').textContent = message;
  };
  if (story) {
    $('#link-source').textContent = target.kind === 'chapter'
      ? 'AO3 · Chapter ' + target.chapterId : 'AO3 · Work ' + target.workId;
    $('#link-stage').textContent = target.kind === 'chapter' ? 'Finding the story on AO3…' : 'Connecting to AO3…';
    openSheet(sheet);
  } else toast('Fetching from the archive…');

  let out;
  try {
    out = await addWork(link, { onProgress });
  } catch (e) {
    const showError = active();
    if (story && generation === linkGeneration) closeSheet(sheet);
    if (!showError) {
      if (generation === linkGeneration) toast(e.message);
      return;
    }
    /* A failure is the one case with something to decide, so it gets the sheet
       — with the link still in it, ready to retry. */
    $('#addwork-url').value = link;
    if (!addDialog.open) openSheet(addDialog);
    const status = $('#addwork-status');
    status.hidden = false;
    status.className = 'addwork-status bad';
    status.textContent = e.message;
    $('#addwork-signin').hidden = !(isNative && !signedIn()
      && /restricted|login|403|404|sign in/i.test(e.message));
    return;
  }

  const open = active();
  if (story && generation === linkGeneration) closeSheet(sheet);
  tick('commit');
  if (out.kind === 'series') {
    const queued = queueSeries(out);
    toast(queued
      ? `Queued ${fmt(out.count)} work${out.count === 1 ? '' : 's'} from the series`
      : 'Those works are all here already');
    if (open) go('library');
  } else {
    if (generation === linkGeneration) toast(`Saved “${out.title}”`);
    if (open) openWork(out.workId);
  }
  // Start the detail read before rebuilding shelves on large libraries.
  await refresh({ works: true, force: open });
};

$('#addwork-go').onclick = submitAddWork;
$('#addwork-signin-go').onclick = () => { closeSheet(addDialog); signIn(); };
$('#addwork-url').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitAddWork(); }
});

$('#import').onclick = () => {
  if (!isNative) { toast('Import is only available in the app'); return; }
  importDatabase();
};

/*
 * Start with nothing, which is how most people start.
 *
 * The first run could only ask for a fanfolio.db, which assumes some other
 * tool made one — and there is no other tool. Everything needed to fill a
 * library is already in here.
 */
$('#start-fresh').onclick = async () => {
  const button = $('#start-fresh');
  if (!isNative) { toast('Only the app can make a library'); return; }
  button.disabled = true;
  button.textContent = 'Making it…';
  try {
    createDatabase();
    $('#setup-hint').textContent = '';
    await start();
    toast('Your library is ready. Add your first work.');
    $('#add').click();
  } catch (e) {
    $('#setup-hint').textContent = e.message;
    button.disabled = false;
    button.textContent = 'Start a new library';
  }
};

async function adoptImportedTheme() {
  if (STORED_PREFS) return;                   // the reader's own choice outranks it
  try {
    const { prefs: imported } = await api('/api/prefs');
    if (!imported) return;
    Object.assign(prefs, imported);
    for (const id of ['theme', 'bg', 'fg', 'face', 'weight', 'size', 'lh', 'margin', 'vmargin', 'align']) {
      const input = $(`#${id}`);
      if (input) input.value = prefs[id];
    }
    applyPrefs();
  } catch { /* nothing to import; the defaults stand */ }
}

async function start() {
  applyPrefs();
  const status = nativeStatus();
  if (!status.hasDatabase) {
    // the internal path is not information a reader can act on
    $('#setup-hint').textContent = 'Look under Internal storage → Download.';
    show('setup');
    downloadsReady(false);
    return;
  }
  if (!status.search) toast('This device\'s SQLite cannot do full-text search');
  const painted = show('home');

  /*
   * The home screen is built before anything else is seen to.
   *
   * It used to come last, after the queue had been resumed, the account
   * painted and the imported theme awaited — so the first thing the app did
   * with the reader watching was everything except the screen they were
   * looking at. Any one of those being slow, and a resumed queue asking after
   * hundreds of works was, left a blank page until something else happened to
   * redraw it. None of that housekeeping is worth a moment of empty screen,
   * and none of it needs to have finished for home to be right.
   */
  let redirected = false;
  personalReady = folio.restore();
  const restored = personalReady.catch(e => console.warn('Tab restoration', e));

  /* Each chore stands on its own: one of them failing is not a reason for the
     rest not to run, and never a reason to take the screen down with it. */
  for (const chore of [
    () => {
      const command = takeDownloadCommand();
      autoDownloads.start();
      // Restore held first so a cold Pause/Stop cannot make even one request.
      const imported = readMeta('folio.import-hold') === '1';
      resumeJobs(Boolean(command) || imported);
      if (imported) { keepQueue(); saveMeta('folio.import-hold', '0'); }
      window.__queueSharedPosts();
      if (['__pauseAll', '__resumeAll', '__stopAll'].includes(command)) window[command]();
      autoDownloads.refresh();
      downloadsReady(window.__downloadsPending());
    },
    () => paintAccount(),
    () => paintActiveFilters(),
    // an intent can arrive before this page exists, so the shell holds it
    () => { const opened = pendingLink();
            if (opened) redirected = true;
            if (opened) setTimeout(() => window.__openLink(opened), 0); },
    /* Tapped a download notification while the app was closed: land there. */
    () => { const where = pendingOpen();
            if (where) redirected = true;
            if (where) setTimeout(() => window.__open(where), 0); },
  ]) {
    try { chore(); } catch (e) { console.warn('startup', e); }
  }

  await adoptImportedTheme();
  await Promise.all([painted, restored]);
  if (!redirected && showing() === 'home') {
    if (new URLSearchParams(location.search).get('recovery') === 'home') {
      window.history.replaceState(null, '', location.pathname);
      toast('Reader interrupted. Your saved tabs are available in Open works.');
    } else await folio.resume();
  }
}

const folio = createFolio({
  prefs, toast, openWork, openChapter, openLibraryAs, goToTab, showing, view, applyPrefs,
  positions, openSheet, filterParams, setLibraryDensity, openTag, archivePage,
  back: goBack, anchor: blockAtTop, reflowReader, returnToAnchor,
  discoverable(works) {
    const ids = works.map(w => w.workId);
    const gone = deletedAmong(ids);
    const blocked = blockedNames();
    const known = savedWorkStats(ids);
    return works.filter(w => !gone.has(w.workId) && !isHidden(w.authors, blocked) && !known.get(w.workId)?.hidden)
      .map(w => ({ ...w, saved: known.get(w.workId)?.saved_chapters > 0 }));
  },
  async acquire(id, { onWait, isCurrent } = {}) {
    if (deletedAmong([id]).has(id)) throw new Error('This work was removed. Allow it in Settings first.');
    if (!heldWithText([id], { unknownIsHeld: false }).has(id)) {
      await paced(() => addWork(id, { isCurrent }), onWait, isCurrent);
    }
  },
  pauseTracking() { capturePlace(); readingIsTransient = true; transientForever = true; },
  resumeTracking() {
    if (folio.reader.privateMode) return;
    readingIsTransient = false;
    transientForever = false;
    folio.reader.measure();
  },
});

start().catch(e => { console.error(e); toast(e.message); }).finally(() => {
  // Keep the Android progress screen visible until the page has drawn its
  // first frame, including the first open after an import.
  requestAnimationFrame(() => requestAnimationFrame(() => window.ArchiveNative?.libraryPainted?.()));
});
