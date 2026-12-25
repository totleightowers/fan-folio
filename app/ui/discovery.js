import { $ } from './dom.js';
import { b, esc, ico } from './illustrations.js';
import { isNative, signedIn, signIn } from '../api.js';
import { parseListing } from '../core/ao3/parse.js';
import { ORIGIN } from '../core/ao3/urls.js';

function result(w, busy) {
  const status = w.complete ? 'Complete' : 'In progress';
  const facts = [
    w.rating,
    w.words && w.words.toLocaleString() + ' words',
    w.chapters && w.chapters + '/' + (w.chaptersPlanned ?? '?') + ' chapters',
    status,
  ].filter(Boolean);
  const saved = w.saved;
  const id = w.workId;
  return `<article data-result="${esc(id)}">
    <div class="ff-result-meta">${esc(w.fandoms.join(' · '))}</div>
    <h3>${esc(w.title || 'Untitled')}</h3>
    <div>by ${esc(w.authors.join(', ') || 'Anonymous')}</div>
    <p class="ff-result-meta">${esc(facts.join(' · '))}</p>
    ${w.relationships.length ? '<p>' + esc(w.relationships.join(' · ')) + '</p>' : ''}
    ${w.warnings.length ? '<p><strong>Warnings</strong> · ' + esc(w.warnings.join(' · ')) + '</p>' : ''}
    ${w.summary ? '<p>' + esc(w.summary) + '</p>' : ''}
    <div class="ff-flex">${
      busy
        ? '<span role="status">Saving a local copy…</span>'
        : b('online:' + id, ico('play') + 'Read', 'ff-chip selected') +
          b('background:' + id, ico('addtab') + 'Background tab', 'ff-chip') +
          (saved ? '<span class="ff-result-meta">Saved</span>' : b('download:' + id, 'Save', 'ff-chip'))
    }</div></article>`;
}

// Pacing belongs to the shared archive queue. This timer only explains the wait.
async function withWait(element, active, operation, current = () => true) {
  let timer;
  const onWait = (due) => {
    clearInterval(timer);
    if (!element?.isConnected || !current()) return;
    if (!due) {
      element.textContent = active;
      return;
    }
    const paint = () => {
      if (!current() || !element.isConnected) return clearInterval(timer);
      const seconds = Math.max(0, Math.ceil((due - Date.now()) / 1000));
      element.textContent = seconds ? 'Waiting for AO3 · ' + seconds + 's' : active;
    };
    paint();
    timer = setInterval(paint, 1000);
  };
  try {
    return await operation(onWait);
  } finally {
    clearInterval(timer);
  }
}

export function createDiscovery(host) {
  const form = $('#ff-archive'),
    box = $('#ff-online'),
    status = $('#ff-search-status');
  let session = 0,
    listing = null,
    lastQuery = null,
    page = 1;
  const saving = new Set();

  function account() {
    const badge = $('#ff-archive-account');
    if (!isNative) badge.textContent = 'Live search is available in Fan Folio for Android.';
    else if (signedIn()) badge.textContent = 'Signed in to AO3';
    else badge.innerHTML = 'Public works · ' + b('archive-login', 'Sign in to AO3', 'ff-chip');
  }
  function show(online) {
    $('#ff-local').hidden = online;
    $('#ff-remote').hidden = !online;
    $('#ff-local-tab').classList.toggle('selected', !online);
    $('#ff-online-tab').classList.toggle('selected', online);
    if (online) refresh();
  }
  function sortOptions() {
    const bestMatch = !form.elements.sort_column.value;
    $('#ff-order').hidden = bestMatch;
    form.elements.sort_direction.disabled = bestMatch;
  }
  form.elements.sort_column.onchange = sortOptions;
  $('#ff-clear-search').onclick = reset;
  function reset() {
    session++;
    listing = lastQuery = null;
    box.replaceChildren();
    status.textContent = '';
    $('#ff-submit').disabled = false;
    form.reset();
    sortOptions();
    $('#ff-advanced').open = false;
    if (!$('#ff-remote').hidden) account();
  }
  function refresh() {
    if ($('#ff-remote').hidden) return;
    account();
    if (!listing) return;
    const works = host.discoverable(listing.works);
    status.textContent = works.length
      ? 'Page ' + page + ' of ' + listing.pagination.total
      : listing.works.length
        ? 'All works on this page are hidden or removed.'
        : 'No matching works found.';
    box.innerHTML =
      works.map((w) => result(w, saving.has(w.workId))).join('') +
      '<div class="ff-between">' +
      (page > 1 ? b('live:-1', 'Previous', 'ff-chip') : '<span></span>') +
      (page < listing.pagination.total ? b('live:1', 'Next', 'ff-chip') : '') +
      '</div>';
  }
  async function search(direction = 0) {
    if ($('#ff-submit').disabled) return;
    // Previous from page two must use the original query even if the form changed.
    const query = direction ? lastQuery : new URLSearchParams(new window.FormData(form));
    if (!query) return;
    const token = session;
    const target = direction ? page + direction : 1;
    const url = new URL('/works/search', ORIGIN);
    url.searchParams.set('page', target);
    for (const [key, value] of query)
      if (value.trim()) url.searchParams.set('work_search[' + key + ']', value.trim());
    status.textContent = 'Checking AO3…';
    $('#ff-submit').disabled = true;
    box.replaceChildren();
    listing = null;
    if (direction) status.scrollIntoView({ block: 'center' });
    try {
      if (!isNative) throw new Error('Live AO3 search is available in the Android app.');
      const html = await withWait(
        status,
        'Checking AO3…',
        (onWait) => host.archivePage(url.href, { onWait, isCurrent: () => token === session }),
        () => token === session,
      );
      if (token !== session) return;
      const data = parseListing(html);
      if (!data.works.length) {
        if (
          /<form\b[^>]*action=["'][^"']*\/users\/login["']/i.test(html) &&
          !/work index group|no results found/i.test(html)
        )
          throw new Error('AO3 needs you to sign in again.');
        if (!/work index group|no (?:results|works|matches)|0 works|returned nothing/i.test(html))
          throw new Error('AO3 did not return search results. Try again shortly.');
      }
      page = target;
      listing = data;
      lastQuery = query;
      refresh();
    } catch (e) {
      if (token !== session) return;
      status.textContent = e.message;
      if (isNative) box.innerHTML = b('retry-search:' + direction, 'Try again', 'ff-chip');
    } finally {
      if (token === session) $('#ff-submit').disabled = false;
    }
  }
  async function acquire(id) {
    if (!listing || saving.has(id)) return false;
    const work = host.discoverable(listing.works.filter((w) => w.workId === id))[0];
    if (!work) {
      refresh();
      throw new Error('This work is hidden or removed.');
    }
    if (work.saved) return true;
    const token = session;
    saving.add(id);
    const actions = box.querySelector('[data-result="' + id + '"] .ff-flex');
    if (actions) actions.innerHTML = '<span role="status">Saving a local copy…</span>';
    try {
      await withWait(actions?.firstChild, 'Saving a local copy…', (onWait) =>
        host.acquire(id, {
          onWait,
          isCurrent: () => token === session && host.discoverable([work]).length > 0,
        }),
      );
      return token === session;
    } catch (error) {
      if (token !== session) return false;
      throw error;
    } finally {
      saving.delete(id);
      refresh();
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    search();
  };
  $('#ff-local-tab').onclick = () => show(false);
  $('#ff-online-tab').onclick = () => show(true);
  return { reset, refresh, search, acquire, signIn };
}
