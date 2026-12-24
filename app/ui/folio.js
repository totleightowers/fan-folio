import { $, $$, authorsOf } from './dom.js';
import { api, isNative } from '../api.js';
import { art, b, ib, logo, ico, esc, colour } from './illustrations.js';
import { workspace as ws, hydrate, put, persist, records, list } from './personal.js';
import { readingStatus } from '../core/reading.js';
import { parseListing } from '../core/ao3/parse.js';
import { ORIGIN } from '../core/ao3/urls.js';
import { createReader } from './folio-reader.js';
import { appearance, appearancePanel } from './folio-themes.js';

const name = (w) => authorsOf(w.authors).join(', ') || 'Anonymous';
const line = (action, glyph, title, desc = '') =>
  b(
    action,
    ico(glyph) +
      '<span><strong>' +
      esc(title) +
      '</strong><small>' +
      esc(desc) +
      '</small></span>' +
      ico('next'),
    'ff-line',
  );
const option = (action, label, on) => b(action, esc(label), 'ff-chip' + (on ? ' selected' : ''));
const phone = () => !matchMedia('(min-width:44.01rem)').matches;
const coverObserver = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      coverObserver.unobserve(target);
      const w = target.book;
      target.innerHTML = art(w);
      if (records.has('custom:' + w.work_id))
        api('/api/cover?id=' + encodeURIComponent(w.work_id))
          .then(({ body }) => {
            const uri = JSON.parse(body);
            if (!/^data:image\/(jpeg|png|webp);base64,/.test(uri)) return;
            const img = new Image();
            img.src = uri;
            img.alt = '';
            target.replaceChildren(img);
          })
          .catch(() => {});
    }
  },
  { rootMargin: '160px' },
);
function cover(w) {
  const root = document.createElement('span');
  root.className = 'ff-cover';
  root.setAttribute('aria-hidden', 'true');
  root.style.background = colour(w)[0];
  root.book = w;
  coverObserver.observe(root);
  return root;
}
export async function customCover(id, file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 540;
    const scale = Math.max(360 / img.width, 540 / img.height),
      width = img.width * scale,
      height = img.height * scale;
    canvas.getContext('2d').drawImage(img, (360 - width) / 2, (540 - height) / 2, width, height);
    put('cover:' + id, canvas.toDataURL('image/jpeg', 0.85), id);
    put('custom:' + id, { id }, id);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createFolio(host) {
  const {
    prefs,
    toast,
    openWork,
    openChapter,
    openLibraryAs,
    goToTab,
    showing,
    view,
    applyPrefs,
    positions,
  } = host;
  let hero = 0,
    latest = [],
    browse = {},
    drag = null,
    request = 0,
    remotePage = 1,
    remote = [],
    lastQuery = null;
  const dialog = $('#ff-panel'),
    html = document.documentElement;
  const shelves = () => list('collection').sort((a, b) => a.order - b.order);
  const openPanel = (title, body) => {
    dialog.innerHTML =
      '<div class="ff-between"><h2 id="ff-panel-title">' +
      esc(title) +
      '</h2>' +
      ib('dismiss', 'close', 'Close') +
      '</div>' +
      body;
    if (!dialog.open) host.openSheet(dialog);
  };
  const reader = createReader({ ...host, openPanel, line, option, refreshTabs });
  const page = (id) => api('/api/works/' + encodeURIComponent(id));
  function add(w) {
    if (!w.has_text || w.hidden) throw new Error('No available saved copy');
    const exists = ws.get(w.work_id);
    if (!exists) {
      ws.add(w, false, prefs.tabLimit);
      persist();
      refreshTabs();
    }
    toast(exists ? 'Already open' : 'Opened in background · ' + w.title);
  }
  async function activate(id, privateMode = false) {
    const seq = ++request,
      w = await page(id);
    if (seq !== request) return;
    if (w.error || w.hidden) throw new Error(w.error || 'Unavailable work');
    if (!w.has_text) return openWork(id);
    const tab = ws.get(id),
      at = tab?.chapter || readingStatus(w).at;
    const ch = w.chapters.find((c) => c.number === at) || w.chapters[0];
    if (!ch) return openWork(id);
    await openChapter(String(id), ch.number, { privateMode, visitId: privateMode ? null : tab?.visit });
  }
  function tap(w) {
    if (!w.has_text || prefs.detailsFirst) return openWork(w.work_id);
    activate(w.work_id).catch((e) => toast(e.message));
  }
  function card(w) {
    const el = document.createElement('article');
    el.className = 'ff-book';
    el.innerHTML =
      b(
        'tap:' + w.work_id,
        '<strong>' + esc(w.title || 'Untitled') + '</strong><small>' + esc(name(w)) + '</small>',
        'ff-open',
        w.title,
      ) + ib('actions:' + w.work_id, 'More', 'Actions for ' + w.title);
    el.firstChild.prepend(cover(w));
    el.firstChild.onclick = (e) => {
      e.stopPropagation();
      tap(w);
    };
    el.oncontextmenu = (e) => {
      e.preventDefault();
      actions(w);
    };
    return el;
  }
  function decorateRow(el, w) {
    const title = el.querySelector('.work-title-link');
    title.onclick = (e) => {
      e.stopPropagation();
      tap(w);
    };
    const thumb = document.createElement('button');
    thumb.className = 'ff-thumb';
    thumb.ariaLabel = w.title;
    thumb.append(cover(w));
    thumb.onclick = (e) => {
      e.stopPropagation();
      tap(w);
    };
    el.prepend(thumb);
    const tools = document.createElement('div');
    tools.className = 'ff-row-tools';
    tools.innerHTML =
      b('details:' + w.work_id, 'Details', 'ff-details') +
      ib('actions:' + w.work_id, 'More', 'Actions for ' + w.title);
    el.append(tools);
    el.oncontextmenu = (e) => {
      if (!e.target.closest('.sum')) {
        e.preventDefault();
        actions(w);
      }
    };
  }
  function decorateDetails(head, w) {
    head.prepend(cover(w));
    const opts = document.createElement('div');
    opts.className = 'ff-flex ff-detail-actions';
    opts.innerHTML =
      (w.has_text ? b('add:' + w.work_id, ico('addtab') + 'Background tab', 'ff-chip') : '') +
      b('collect:' + w.work_id, ico('folder') + 'Collection', 'ff-chip') +
      ib('actions:' + w.work_id, 'More', 'More options');
    head.append(opts);
  }
  function actions(w) {
    const id = w.work_id;
    openPanel(
      w.title || 'Story',
      line('details:' + id, 'book', 'Work details', name(w)) +
        (w.has_text
          ? line('read:' + id, 'play', 'Read now') +
            line('add:' + id, 'addtab', 'Open in background') +
            line('private:' + id, 'moon', 'Read privately', 'No tab, reading progress or history')
          : '') +
        line('collect:' + id, 'folder', 'Add to collection') +
        line('cover:' + id, 'grid', 'Choose cover image') +
        (records.has('custom:' + id) ? line('resetcover:' + id, 'History', 'Restore illustrated cover') : ''),
    );
  }
  function paintHero() {
    const el = $('#ff-hero');
    if (!latest.length) {
      el.hidden = true;
      return;
    }
    const w = latest[hero % latest.length],
      status = readingStatus(w),
      id = w.work_id;
    const pct = ws.get(id)?.pct ?? status.pct;
    el.hidden = false;
    el.innerHTML =
      art(w, true, phone()) +
      '<div class="ff-caption">' +
      ico('book') +
      (status.started ? 'Continue reading' : 'From your library') +
      '</div>' +
      b('details:' + id, esc(w.title || 'Untitled'), 'ff-hero-title') +
      '<div class="ff-by">' +
      esc(name(w)) +
      (w.fandom ? ' · ' + esc(w.fandom) : '') +
      '</div>' +
      '<div class="ff-place">Chapter ' +
      status.at +
      ' of ' +
      status.total +
      '<progress max="100" value="' +
      Number(pct) +
      '"></progress>' +
      Number(pct) +
      '%</div>' +
      b('read:' + id, (status.started ? 'Resume' : 'Read') + ico('arrow'), 'ff-resume') +
      (latest.length > 1
        ? '<div class="ff-turn">' +
          ib('cycle:-1', 'prev', 'Previous work') +
          ib('cycle:1', 'next', 'Next work') +
          '</div>'
        : '');
  }
  function home(data) {
    browse = data.browse ?? {};
    const all = data.shelves || [];
    latest = all.find((s) => s.key === 'reading')?.works.filter((w) => w.has_text) || [];
    if (!latest.length)
      latest =
        all
          .find((s) => s.key === 'added')
          ?.works.filter((w) => w.has_text)
          .slice(0, 1) || [];
    paintHero();
    for (const shelf of all) {
      const section = $('#shelves [data-shelf="' + shelf.key + '"]');
      if (!section) continue;
      section.hidden = (prefs.hideShelves || []).includes(shelf.key);
      const rail = section.querySelector('.rail');
      if (shelf.key === 'reading') continue;
      rail.className = 'ff-books ff-carousel';
      rail.replaceChildren(...shelf.works.slice(0, 5).map(card));
    }
    const hostBox = $('#shelves');
    for (const c of shelves().filter((c) => c.home)) {
      const section = document.createElement('section');
      section.className = 'shelf';
      section.innerHTML =
        '<div class="shelf-head"><h2>' +
        esc(c.name) +
        '</h2>' +
        b('collection:' + c.key, 'See all') +
        '</div><div class="ff-books ff-carousel"></div>';
      hostBox.append(section);
      api('/api/works?' + host.filterParams({ limit: '5' }, collectionView(c)))
        .then(({ works }) => {
          if (section.isConnected) section.lastChild.replaceChildren(...(works || []).map(card));
        })
        .catch(() => {
          section.hidden = true;
        });
    }
  }
  function tabPanel() {
    openPanel(
      'Open works · ' + ws.tabs.length,
      '<div class="ff-flex">' +
        b('nav:library', ico('plus') + 'Browse library', 'ff-chip') +
        (ws.closed.length ? b('undo', 'Reopen last', 'ff-chip') : '') +
        '</div>' +
        ws.tabs
          .map(
            (t, i) =>
              '<div class="ff-tabrow" draggable="true" data-tab-id="' +
              t.id +
              '">' +
              b(
                'read:' + t.id,
                '<strong>' +
                  esc(t.title) +
                  '</strong><small>' +
                  esc(name(t)) +
                  ' · Ch. ' +
                  Number(t.chapter) +
                  ' / ' +
                  Number(t.count) +
                  '</small><small>' +
                  esc(t.pairing) +
                  '</small>',
                'ff-tabname',
              ) +
              (i ? ib('up:' + t.id, 'up', 'Move up') : '') +
              ib('pin:' + t.id, 'pin', t.pin ? 'Unpin' : 'Pin', t.pin ? 'selected' : '') +
              ib('close:' + t.id, 'close', 'Close ' + t.title) +
              '</div>',
          )
          .join('') +
        (ws.tabs.length > 1 ? b('others', 'Close other unpinned tabs', 'ff-chip') : ''),
    );
    $$('#ff-panel .ff-tabrow').forEach((el, i) =>
      el.prepend(cover({ ...ws.tabs[i], work_id: ws.tabs[i].id })),
    );
  }
  function refreshTabs() {
    const strip = $('#ff-strip');
    strip.hidden =
      prefs.tabs === 'side' &&
      showing() === 'reader' &&
      matchMedia('(min-width:52rem)').matches &&
      !prefs.sideOff;
    strip.innerHTML =
      ws.tabs
        .map(
          (t) =>
            '<div class="ff-tab ' +
            (showing() === 'reader' && t.id === ws.active && !reader.privateMode ? 'current' : '') +
            '" draggable="true" data-tab-id="' +
            t.id +
            '">' +
            b(
              'read:' + t.id,
              (t.pin ? ico('pin') : '<i style="background:' + colour({ work_id: t.id })[1] + '"></i>') +
                '<span>' +
                esc(t.title) +
                '</span>',
              '',
              t.title,
            ) +
            (!t.pin ? ib('close:' + t.id, 'close', 'Close ' + t.title) : '') +
            '</div>',
        )
        .join('') + ib('nav:library', 'plus', 'Open another work');
    const active = strip.querySelector('.current');
    if (active) strip.scrollLeft = active.offsetLeft + active.offsetWidth / 2 - strip.clientWidth / 2;
    for (const el of $$('.ff-counter')) el.innerHTML = '<span>' + ws.tabs.length + '</span>';
    $('#ff-collections').innerHTML = shelves()
      .map((c) =>
        b(
          'collection:' + c.key,
          '<i style="background:' + safeColour(c.colour) + '"></i><span>' + esc(c.name) + '</span>',
        ),
      )
      .join('');
  }
  function route(next) {
    request++;
    html.dataset.screen = next;
    if (next !== 'reader') reader.leave();
    refreshTabs();
    if (next === 'explore') paintExplore();
    if (next === 'highlights' || next === 'statistics') reader.dashboard(next);
    if (next === 'collections') collectionList();
    if (next === 'settings') $('#ff-settings-link').hidden = false;
    if (next !== 'reader' && ws.reading) {
      ws.reading = false;
      persist();
    }
  }
  function safeColour(v) {
    return /^#[0-9a-f]{6}$/i.test(v) ? v : '#c98b76';
  }
  function collectionView(c) {
    return c.filters ? { ...c.filters, sort: c.sort } : { members: c.ids, sort: c.sort };
  }
  function collectionList() {
    $('#collections').innerHTML =
      '<div class="ff-between"><h2>My collections</h2>' +
      ib('new', 'plus', 'Create collection') +
      '</div>' +
      (shelves()
        .map(
          (c) =>
            '<div class="ff-flex">' +
            line(
              'collection:' + c.key,
              'folder',
              c.name,
              c.filters ? 'Smart collection' : c.ids.length + ' saved',
            ) +
            ib('edit:' + c.key, 'More', 'Edit ' + c.name) +
            '</div>',
        )
        .join('') || '<p>Create a shelf or save your Library filters as a smart collection.</p>') +
      b('smart', 'Save current library filters', 'ff-chip');
  }
  function edit(c, smart = false) {
    const key = c?.key || crypto.randomUUID();
    openPanel(
      c ? 'Edit collection' : smart ? 'Save library filters' : 'New collection',
      '<label>Name<input id="ff-name" maxlength="80" value="' +
        esc(c?.name) +
        '"></label><label>Colour <input type="color" id="ff-colour" value="' +
        safeColour(c?.colour) +
        '"></label>' +
        '<label><input type="checkbox" id="ff-onhome" ' +
        (c?.home ? 'checked' : '') +
        '> Show on Home</label><label>Order <input type="number" id="ff-order" min="1" value="' +
        (Number(c?.order) || shelves().length + 1) +
        '"></label>' +
        '<label>Sort<select id="ff-sort">' +
        $('#sort').innerHTML +
        '</select></label><label>Show as<select id="ff-density"><option value="expanded">Summaries</option><option value="grid">Bookshelf</option><option value="compact">Compact</option></select></label>' +
        '<div class="ff-flex"><button class="primary" id="ff-create">Save</button>' +
        (c ? b('remove:' + key, 'Delete collection', 'ff-chip') : '') +
        '</div>',
    );
    $('#ff-sort').value = c?.sort || view.sort;
    $('#ff-density').value = c?.density || 'grid';
    $('#ff-create').onclick = () => {
      const title = $('#ff-name').value.trim();
      if (!title) return $('#ff-name').focus();
      const filters = smart ? { ...structuredClone(view), jobScope: null, members: null } : c?.filters;
      put('collection:' + key, {
        key,
        name: title,
        filters,
        ids: c?.ids || [],
        colour: $('#ff-colour').value,
        home: $('#ff-onhome').checked,
        order: Number($('#ff-order').value) || 1,
        sort: $('#ff-sort').value,
        density: $('#ff-density').value,
      });
      dialog.close();
      refreshTabs();
      collectionList();
      toast('Collection saved');
    };
  }
  function choose(id) {
    openPanel(
      'Add to collection',
      shelves()
        .filter((c) => !c.filters)
        .map((c) => line('toggle:' + c.key + ':' + id, c.ids.includes(id) ? 'check' : 'folder', c.name))
        .join('') + line('new', 'plus', 'New collection'),
    );
  }
  function paintExplore() {
    $('#ff-local').innerHTML =
      Object.entries({
        fandom: 'Fandoms',
        relationship: 'Pairings',
        character: 'Characters',
        freeform: 'Tags',
        rating: 'Ratings',
      })
        .map(
          ([k, title]) =>
            '<section><h2>' +
            title +
            '</h2><div class="ff-flex">' +
            (browse[k] || [])
              .map((item, i) => b('facet:' + k + ':' + i, esc(item.name) + ' · ' + item.n, 'ff-chip'))
              .join('') +
            '</div></section>',
        )
        .join('') + line('authors', 'Library', 'Authors and all filters');
  }
  async function live(pageNumber) {
    const query = pageNumber === 1 ? new URLSearchParams(new window.FormData($('#ff-archive'))) : lastQuery;
    if (!query) return;
    const url = new URL('/works/search', ORIGIN);
    url.searchParams.set('page', pageNumber);
    for (const [key, v] of query) if (v.trim()) url.searchParams.set('work_search[' + key + ']', v.trim());
    const box = $('#ff-online');
    box.textContent = 'Checking AO3…';
    $('#ff-submit').disabled = true;
    try {
      if (!isNative) throw new Error('Live AO3 search is available in the Android app.');
      const data = parseListing(await host.archivePage(url.href));
      remote = data.works;
      remotePage = pageNumber;
      lastQuery = query;
      box.innerHTML =
        remote
          .map(
            (w, i) =>
              '<article><h3>' +
              esc(w.title) +
              '</h3><small>' +
              esc(w.authors.join(', ')) +
              ' · ' +
              esc(w.rating) +
              '</small><p>' +
              esc(w.warnings.join(' · ')) +
              '</p><p>' +
              esc(w.summary) +
              '</p><div class="ff-flex">' +
              b('online:' + i, 'Read', 'ff-chip') +
              b('download:' + i, 'Save', 'ff-chip') +
              b('background:' + i, 'Background tab', 'ff-chip') +
              '</div></article>',
          )
          .join('') || '<p>No matching works found.</p>';
      box.insertAdjacentHTML(
        'beforeend',
        '<div class="ff-between">' +
          (remotePage > 1 ? b('live:-1', 'Previous', 'ff-chip') : '') +
          'Page ' +
          remotePage +
          (remotePage < data.pagination.total ? b('live:1', 'Next', 'ff-chip') : '') +
          '</div>',
      );
    } catch (e) {
      box.textContent = e.message;
    } finally {
      $('#ff-submit').disabled = false;
    }
  }
  function searchExtras(q, box) {
    const includes = (v) => String(v).toLowerCase().includes(q.toLowerCase());
    const links = ws.tabs
      .filter((t) => includes(t.title))
      .slice(0, 5)
      .map((t) => line('read:' + t.id, 'book', t.title, 'Open tab'));
    for (const c of shelves())
      if (includes(c.name)) links.push(line('collection:' + c.key, 'folder', c.name, 'Collection'));
    for (const n of list('note')
      .filter((n) => includes(n.text) || includes(n.note))
      .slice(0, 8))
      links.push(line('jump:' + n.key, 'Highlights', n.title, n.text.slice(0, 100)));
    for (const s of [
      'Settings',
      'Downloads',
      'Highlights',
      'Statistics',
      'Appearance',
      'Collections',
      'Explore',
    ])
      if (includes(s))
        links.push(
          line(
            s === 'Appearance' ? 'appearance' : 'nav:' + (s === 'Downloads' ? 'activity' : s.toLowerCase()),
            'next',
            s,
          ),
        );
    const target = document.createElement('div');
    target.className = 'ff-extra-results';
    target.innerHTML = links.join('');
    box.prepend(target);
    api('/api/chapters?q=' + encodeURIComponent(q))
      .then(({ rows = [] }) => {
        if (target.isConnected)
          target.insertAdjacentHTML(
            'beforeend',
            rows.map((r) => line('chapter:' + r.work_id + ':' + r.number, 'list', r.title, r.work)).join(''),
          );
      })
      .catch(() => {});
  }
  async function act(action) {
    const [cmd, id, x] = action.split(':');
    const wasDialog = dialog.open;

    if (
      wasDialog &&
      !['pin', 'up', 'toggle', 'others', 'close', 'undo', 'set', 'size', 'preset', 'shelf'].includes(cmd)
    )
      dialog.close();
    const c = records.get('collection:' + id);
    switch (cmd) {
      case 'dismiss':
        return;
      case 'tabs':
        return tabPanel();
      case 'cycle':
        hero = (hero + Number(id) + latest.length) % latest.length;
        return paintHero();
      case 'nav':
        return goToTab(id);
      case 'history':
        return openLibraryAs({ state: 'history', sort: 'recent' });
      case 'more':
        return openPanel(
          'Your space',
          line('nav:highlights', 'Highlights', 'Highlights') +
            line('nav:statistics', 'Statistics', 'Statistics') +
            line('history', 'History', 'Reading history') +
            line('nav:collections', 'folder', 'Collections') +
            line('appearance', 'sun', 'Appearance') +
            line('nav:settings', 'Settings', 'Settings'),
        );
      case 'serieswork': {
        const s = list('series').find((item) => item.ids.includes(id));
        if (s && !s.held.includes(id)) {
          await host.acquire(id);
          s.held.push(id);
          const key = [...records].find(([, v]) => v === s)?.[0];
          if (key) put(key, s);
        }
        return activate(id);
      }
      case 'details':
        return openWork(id);
      case 'actions':
        return actions(await page(id));
      case 'read':
      case 'private':
        return activate(id, cmd === 'private');
      case 'chapter':
        return openChapter(id, Number(x));
      case 'add':
        return add(await page(id));
      case 'pin':
        ws.get(id).pin = !ws.get(id).pin;
        ws.move(id, ws.get(id).pin ? 0 : ws.tabs.length);
        break;
      case 'up':
        ws.move(id, ws.tabs.indexOf(ws.get(id)) - 1);
        break;
      case 'undo':
        ws.reopen();
        break;
      case 'others':
        for (const t of [...ws.tabs]) if (!t.pin && t.id !== ws.active) ws.close(t.id);
        break;
      case 'close': {
        const focused = ws.active === id && showing() === 'reader' && !reader.privateMode;
        ws.close(id);
        persist();
        refreshTabs();
        if (focused) {
          dialog.close();
          if (ws.active) return activate(ws.active);
          return host.back() || goToTab('home');
        }
        if (!wasDialog) toast('Tab closed');
        break;
      }
      case 'new':
        return edit(null);
      case 'edit':
        return edit(c);
      case 'smart':
        return edit(null, true);
      case 'remove':
        if (confirm('Delete this collection? The works stay in your library.')) {
          put('collection:' + id, null);
          collectionList();
          refreshTabs();
        }
        return;
      case 'collection':
        host.setLibraryDensity(c.density);
        return openLibraryAs({ ...collectionView(c), collectionName: c.name });
      case 'collect':
        return choose(id);
      case 'toggle':
        c.ids = c.ids.includes(x) ? c.ids.filter((k) => k !== x) : [...c.ids, x];
        put('collection:' + id, c);
        return choose(x);
      case 'cover': {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/jpeg,image/webp,image/png';
        input.onchange = async () => {
          try {
            if (input.files[0]) {
              await customCover(id, input.files[0]);
              refreshCovers(id);
            }
          } catch {
            toast('Image could not be opened');
          }
        };
        input.click();
        return;
      }
      case 'resetcover':
        put('cover:' + id, null, id);
        put('custom:' + id, null, id);
        return refreshCovers(id);
      case 'facet':
        return host.openTag(
          id === 'rating' ? null : browse[id][x].name,
          id === 'rating' ? browse[id][x].name : null,
        );
      case 'authors':
        goToTab('library');
        $('#open-filters').click();
        return;
      case 'live':
        return live(remotePage + Number(id));
      case 'online':
      case 'download':
      case 'background': {
        const workId = String(remote[id].workId);
        const seq = ++request;
        toast('Checking saved copy…');
        await host.acquire(workId);
        if (cmd === 'online' && seq === request) return activate(workId);
        if (cmd === 'background') return add(await page(workId));
        return toast('Saved to your library');
      }
      case 'personal':
        if (isNative) window.ArchiveNative.importPersonal();
        else toast('Transfer is available on Android');
        return;
      case 'grid':
        host.setLibraryDensity(id);
        return;
      case 'set':
      case 'preset':
        return;
      case 'appearance':
        appearancePanel({ action, openPanel, prefs, applyPrefs, toast });
        return;
      case 'night':
        prefs.theme = html.hasAttribute('data-dark') ? 'Paper' : 'Charcoal';
        applyPrefs();
        return;
      default:
        return reader.act(cmd, id, x);
    }
    persist();
    refreshTabs();
    if (wasDialog) tabPanel();
  }
  function refreshCovers(id) {
    for (const el of $$('.ff-cover')) if (String(el.book?.work_id) === id) el.replaceWith(cover(el.book));
  }
  function init() {
    $('#ff-brand').innerHTML = logo + 'Fan Folio';
    $('#ff-brand').onclick = () => goToTab('home');
    $('#ff-archive').onsubmit = (e) => {
      e.preventDefault();
      live(1);
    };
    $('#ff-local-tab').onclick = () => toggleOnline(false);
    $('#ff-online-tab').onclick = () => toggleOnline(true);
    function toggleOnline(online) {
      $('#ff-local').hidden = online;
      $('#ff-remote').hidden = !online;
      $('#ff-local-tab').classList.toggle('selected', !online);
      $('#ff-online-tab').classList.toggle('selected', online);
    }
    $('#ff-night').innerHTML = ico('moon');
    $('#ff-rail').innerHTML =
      '<div class="ff-caption">Your space</div>' +
      b('nav:highlights', ico('Highlights') + 'Highlights') +
      b('nav:statistics', ico('Statistics') + 'Statistics') +
      b('history', ico('History') + 'History') +
      '<div class="ff-between">' +
      b('nav:collections', 'Collections', 'ff-caption') +
      ib('new', 'plus', 'New collection') +
      '</div><div id="ff-collections"></div>';
    $('#ff-explore').innerHTML = ico('Explore') + 'Explore';
    $('#ff-more').innerHTML = ico('More') + 'More';
    $('#ff-grid').innerHTML = ico('grid');
    $('#ff-summary').innerHTML = ico('rows');
    $('#ff-tools').innerHTML =
      line('appearance', 'sun', 'Appearance & layout', 'Reading presets, dock, tabs and shelves') +
      line('tabs', 'panel', 'Open works') +
      line('nav:collections', 'folder', 'Collections');
    $('#ff-appearance').innerHTML = line(
      'appearance',
      'sun',
      'Themes and layout',
      'Separate colours for the interface and reading page',
    );
    $('#ff-transfer').innerHTML = line(
      'personal',
      'History',
      'Transfer preview reading data',
      'Choose a backup to merge personal data for existing works',
    );
    $('#ff-reader-tools').innerHTML =
      line('appearance', 'sun', 'Appearance & dock') +
      line('sidebar', 'panel', 'Reading sidebar') +
      line('mark', 'Highlights', 'Highlight or add note') +
      line('place', 'saved', 'Bookmark this passage') +
      line('focus', 'focus', 'Focus mode') +
      line('previous', 'back', 'Previous reading position') +
      line('forward', 'arrow', 'Next reading position') +
      line('split', 'book', 'Compare works or earlier copies');
    document.addEventListener(
      'click',
      (e) => {
        const btn = e.target.closest('[data-ff]');
        if (!btn || btn.closest('#workskin,#endnotes,#ff-comparison') || btn.dataset.ff.startsWith('tap:'))
          return;
        const parent = btn.closest('dialog');
        if (parent && parent !== dialog) parent.close();
        act(btn.dataset.ff).catch((err) => toast(err.message));
      },
      true,
    );
    document.addEventListener('dragstart', (e) => {
      drag = e.target.closest('[data-tab-id]')?.dataset.tabId;
    });
    document.addEventListener('dragover', (e) => {
      if (drag && e.target.closest('[data-tab-id]')) e.preventDefault();
    });
    document.addEventListener('drop', (e) => {
      const target = e.target.closest('[data-tab-id]');
      if (!target || !drag) return;
      e.preventDefault();
      ws.move(drag, ws.tabs.indexOf(ws.get(target.dataset.tabId)));
      drag = null;
      persist();
      refreshTabs();
      if (dialog.open) tabPanel();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('dialog[open]') && reader.back()) {
        e.preventDefault();
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.target.closest('input,textarea')) return;
      const key = e.key.toLowerCase();
      if (key === 'f' && showing() === 'reader') {
        e.preventDefault();
        reader.act('find');
      }
      if (key === 'k') {
        e.preventDefault();
        goToTab('search');
      }
      if (key === 'w' && ws.active) {
        e.preventDefault();
        act('close:' + ws.active);
      }
      if (key === 't' && e.shiftKey) {
        e.preventDefault();
        act('undo');
        tabPanel();
      }
    });
    matchMedia('(min-width:44.01rem)').addEventListener('change', paintHero);
    refreshTabs();
  }
  function forget(id) {
    ws.close(String(id), true);
    persist();
    refreshTabs();
    for (const [k, v] of records)
      if (String(v.workId) === String(id) || k === 'custom:' + id) records.delete(k);
    for (const c of shelves())
      if (c.ids.includes(String(id))) {
        c.ids = c.ids.filter((x) => x !== String(id));
        put('collection:' + c.key, c);
      }
  }
  init();
  return {
    reader,
    route,
    home,
    decorateDetails,
    decorateRow,
    searchExtras,
    forget,
    restore: async () => {
      await hydrate(positions, toast);
      refreshTabs();
    },
    resume: () => (ws.reading && ws.active && prefs.startup !== 'home' ? activate(ws.active) : null),
    appearance: () => appearance(prefs),
    tap,
  };
}
