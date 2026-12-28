import { $, $$, authorsOf } from './dom.js';
import { esc, b, ib } from './illustrations.js';
import { workspace as ws, list, persist, put, records } from './personal.js';
import { api } from '../api.js';
import { readingScale, occurrences } from '../core/workspace.js';
import { hashContent } from '../core/versions.js';

function dayStamp(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}
function textMap() {
  const node = $('#workskin .userstuff'),
    walker = document.createTreeWalker(node, window.NodeFilter.SHOW_TEXT);
  const nodes = [];
  let text = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ n, index: text.length });
    text += n.data;
  }
  return {
    text,
    range(start, end) {
      const a = nodes.find((r) => r.index + r.n.length > start),
        z = nodes.find((r) => r.index + r.n.length >= end);
      if (!a || !z) return null;
      const range = document.createRange();
      range.setStart(a.n, start - a.index);
      range.setEnd(z.n, end - z.index);
      return range;
    },
  };
}
const highlight = (key, ranges) => {
  if (window.CSS?.highlights && window.Highlight)
    CSS.highlights.set(key, new window.Highlight(...ranges.filter(Boolean)));
};
function navigateRange(range) {
  if (range) window.scrollBy(0, range.getBoundingClientRect().top - innerHeight * 0.32);
}
export function createReader(host) {
  const { prefs, openPanel, line, openChapter, toast, refreshTabs, showing } = host;
  const html = document.documentElement,
    slider = $('#ff-position'),
    side = $('#ff-sidebar'),
    finder = $('#ff-finder');
  let work = null,
    scale = null,
    archived = false,
    ch = 1,
    privateMode = false,
    temporary = false,
    section = 'Chapters',
    lastScroll = 0,
    results = [],
    matchIndex = 0,
    findToken = 0,
    origin = null,
    readToken = 0,
    selected = null,
    splitToken = 0;
  let lastActive = 0,
    lastTick = 0,
    activity = null,
    checkpoint = 0,
    previousFraction = 0;
  const wide = matchMedia('(min-width:44.01rem)');
  const tab = () => ws.get(work?.work_id);
  const at = () => ({ chapter: ch, y: window.scrollY, block: host.anchor() });
  const fraction = () =>
    Math.min(1, Math.max(0, scrollY / Math.max(1, document.documentElement.scrollHeight - innerHeight)));
  const notes = () => list('note').filter((n) => n.workId === String(work?.work_id));
  const isReading = () => work && showing() === 'reader';
  function showPosition(chapter, f, preview = false) {
    const p = scale.measure(chapter, f);
    const label = p.pct + '%' + (!archived && !work.complete ? ' published' : '');
    $('#ff-percent').textContent = p.pct + '%';
    $('#ff-published').hidden = archived || !!work.complete;
    slider.setAttribute('aria-valuetext', label + ', chapter ' + chapter);
    const time = $('#ff-time');
    if (preview) {
      // Keep the track under the finger when the time estimate changes width.
      if (!time.style.width && time.offsetWidth) time.style.width = time.offsetWidth + 'px';
      $('#ff-duration').textContent = 'Ch. ' + chapter;
      $('#ff-remaining').hidden = true;
      return;
    }
    time.style.width = '';
    const minutes = Math.ceil(p.left / 240);
    const duration = minutes < 60 ? minutes + ' min'
      : Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '');
    $('#ff-duration').textContent = p.left ? duration : '';
    $('#ff-remaining').hidden = !p.left;
    $('#ff-words').textContent = ' · ' + p.left.toLocaleString() + ' words';
    time.title = Math.ceil(p.chapterLeft / 240) + ' min left in chapter · ' + p.chapterLeft.toLocaleString() + ' words';
    slider.value = p.ratio * 100;
    $('#progress-bar').style.width = p.ratio * 100 + '%';
    if (!privateMode && !temporary && !origin && tab()) tab().pct = p.pct;
  }
  function update() {
    if (isReading()) showPosition(ch, fraction());
  }
  function tick(force = false) {
    const now = Date.now();
    if (
      activity &&
      lastTick &&
      now - lastTick < 30000 &&
      now - lastActive < 90000 &&
      !document.hidden &&
      !$('dialog[open]') &&
      !prefs.noMetrics
    ) {
      activity.ms += Math.max(0, now - lastTick);
    }
    if (activity && (force || now - checkpoint > 30000) && activity.ms > 0) {
      put('activity:' + activity.key, activity, activity.workId);
      checkpoint = now;
    }
    lastTick = now;
  }
  function measure() {
    if (!work || temporary || privateMode || prefs.noMetrics) return;
    const id = String(work.work_id),
      day = dayStamp(),
      key = id + ':' + day + ':' + device();
    if (activity?.key !== key) {
      tick(true);
      activity = records.get('activity:' + key) || {
        key,
        day,
        workId: id,
        title: work.title,
        author: authorsOf(work.authors)[0],
        fandom: work.tags?.fandom?.[0],
        pair: work.tags?.relationship?.[0],
        ms: 0,
        words: 0,
        finished: 0,
        rereads: 0,
        seen: {},
      };
    }
    lastTick = lastActive = Date.now();
    previousFraction = fraction();
  }
  function device() {
    let value = localStorage.getItem('folio.device');
    if (!value) {
      value = crypto.randomUUID();
      localStorage.setItem('folio.device', value);
    }
    return value;
  }
  setInterval(() => {
    if (activity) {
      tick();
      if (activity.day !== dayStamp()) measure();
    }
  }, 10000);
  for (const event of ['pointerdown', 'keydown', 'wheel', 'touchmove'])
    addEventListener(
      event,
      () => {
        lastActive = Date.now();
      },
      { passive: true },
    );
  addEventListener(
    'scroll',
    () => {
      if (!isReading() || !activity) return;
      const f = fraction(),
        delta = f - previousFraction;
      if (
        activity &&
        performance.now() - lastScroll > 800 &&
        delta > 0 &&
        delta < 0.3 &&
        Date.now() - lastActive < 90000 &&
        !document.hidden
      ) {
        // Count each traversed interval once per chapter and day, even after a jump back.
        const seen = new Set(activity.seen[ch] || []),
          before = seen.size;
        for (let j = Math.floor(previousFraction * 100); j < Math.floor(f * 100); j++) seen.add(j);
        activity.seen[ch] = [...seen];
        activity.words +=
          ((seen.size - before) * (work.chapters.find((c) => c.number === ch)?.words || 0)) / 100;
      }
      previousFraction = f;
    },
    { passive: true },
  );
  function finish() {
    if (!activity) return;
    activity.finished++;
    if (work.completed_before) activity.rereads++;
    tick(true);
  }
  function stop() {
    tick(true);
    activity = null;
    lastTick = 0;
  }
  function leave() {
    $('#ff-exit').hidden = true;
    $('#ff-selection').hidden = true;
    stop();
    work = null;
    temporary = false;
    privateMode = false;
    origin = null;
    readToken++;
    findToken++;
    splitToken++;
    side.hidden = true;
    finder.hidden = true;
    $('#ff-second').hidden = true;
    $('#ff-second').replaceChildren();
    for (const k of ['ff-focus-mode', 'ff-split', 'ff-with-side', 'ff-private']) html.classList.remove(k);
    highlight('ff-hit', []);
    highlight('ff-note', []);
  }
  function before(next, options) {
    if (!isReading()) return;
    if (!options.find) findToken++;
    stop();
    if (
      String(work.work_id) === String(next) &&
      !temporary &&
      !privateMode &&
      !options.history &&
      !options.transient &&
      !options.privateMode &&
      tab()
    ) {
      const t = tab();
      t.back = [...(t.back || []).slice(-49), at()];
      t.forward = [];
    }
  }
  function entered(w, n, opts) {
    const token = ++readToken;
    work = w;
    ch = Number(n);
    archived = !!opts.archived;
    scale = readingScale(w, archived ? ch : null);
    slider.setAttribute('aria-label', archived ? 'Position in archived chapter' : 'Reading position in work');
    temporary = !!opts.transient;
    privateMode = !!opts.privateMode;
    html.classList.toggle('ff-private', privateMode);
    if (!opts.find) {
      origin = null;
      finder.hidden = true;
      findToken++;
    }
    if (!privateMode && !temporary) {
      const t = ws.add(w, true, prefs.tabLimit);
      t.chapter = ch;
      t.visit = opts.visit;
      persist();
      measure();
    }
    selected = null;
    $('#ff-selection').hidden = true;
    lastScroll = performance.now();
    refreshTabs();
    paintSide();
    if (archived) update();
    highlight('ff-hit', []);
    highlight('ff-note', []);
    if (token === readToken) paintNotes();
  }
  function noteRows(items) {
    return (
      items
        .map(
          (n) =>
            '<div class="ff-note"><blockquote>' +
            esc(n.text) +
            '</blockquote><p>' +
            esc(n.note) +
            '</p><div class="ff-flex">' +
            b('jump:' + n.key, esc(n.title) + ' · Ch. ' + Number(n.ch), 'linkish') +
            b('editnote:' + n.key, 'Edit', 'ff-chip') +
            ib('delnote:' + n.key, 'close', 'Remove passage') +
            '</div></div>',
        )
        .join('') || '<p>Select a passage in the reader to save it here.</p>'
    );
  }
  function content() {
    if (section === 'Highlights' || section === 'Bookmarks')
      return noteRows(notes().filter((n) => !!n.place === (section === 'Bookmarks')));
    if (section === 'Open')
      return (
        ws.tabs.map((t) => line('read:' + t.id, 'book', t.title, 'Chapter ' + t.chapter)).join('') ||
        '<p>No open tabs</p>'
      );
    if (section === 'Series') {
      const series = list('series').filter((s) => s.ids.includes(String(work.work_id)));
      return (
        series
          .map(
            (s) =>
              '<h3>' +
              esc(s.title) +
              '</h3>' +
              s.ids
                .map((id, i) =>
                  line(
                    'serieswork:' + id,
                    'book',
                    i + 1 + '. ' + (s.names?.[i] || 'Work ' + id),
                    s.held?.includes(id) ? 'Saved' : 'Check availability',
                  ),
                )
                .join(''),
          )
          .join('') || '<p>No saved series information.</p>'
      );
    }
    return (
      '<input type="search" id="ff-chapter-filter" placeholder="Find a chapter" aria-label="Search chapters">' +
      work.chapters
        .map((c) =>
          b(
            'jumpchapter:' + c.number,
            (c.title && c.title !== 'Chapter ' + c.number ? '<span>' + c.number + '</span>' : '') +
              '<span>' +
              esc(c.title || 'Chapter ' + c.number) +
              '</span><small>' +
              Number(c.words || 0).toLocaleString() +
              'w</small>',
            'ff-chapter ' + (c.number === ch ? 'selected' : ''),
            c.title,
          ),
        )
        .join('')
    );
  }
  function paintSide(sheet = false) {
    const show =
      matchMedia('(min-width: 52rem)').matches &&
      !prefs.sideOff &&
      !prefs.minimal &&
      !html.classList.contains('ff-split');
    side.hidden = !show;
    html.classList.toggle('ff-with-side', show);
    if (!show && !sheet) return;
    if (prefs.tabs === 'side' && !side.innerHTML) section = 'Open';
    const body =
      '<div class="ff-between">' +
      ['Chapters', 'Open', 'Highlights', 'Bookmarks', 'Series']
        .map((label, i) =>
          ib(
            'pane:' + label,
            ['list', 'panel', 'Highlights', 'saved', 'Library'][i],
            label,
            section === label ? 'selected' : '',
          ),
        )
        .join('') +
      '</div><div class="ff-caption">' +
      section +
      '</div>' +
      content();
    if (sheet) openPanel('Reading sidebar', body);
    else side.innerHTML = body;
    const box = sheet ? $('#ff-panel') : side;
    const filter = box.querySelector('#ff-chapter-filter');
    if (filter)
      filter.oninput = () => {
        for (const item of box.querySelectorAll('.ff-chapter'))
          item.hidden = !item.textContent.toLowerCase().includes(filter.value.toLowerCase());
      };
    const active = box.querySelector('.ff-chapter.selected');
    if (active) box.scrollTop = Math.max(0, active.offsetTop - 180);
  }
  matchMedia('(min-width:52rem)').addEventListener('change', () => {
    if (isReading()) paintSide();
  });
  function capture() {
    const s = window.getSelection();
    if (
      !s?.rangeCount ||
      s.isCollapsed ||
      !$('#workskin').contains(s.anchorNode) ||
      !$('#workskin').contains(s.focusNode)
    )
      return null;
    const prefix = document.createRange();
    prefix.selectNodeContents($('#workskin .userstuff'));
    prefix.setEnd(s.getRangeAt(0).startContainer, s.getRangeAt(0).startOffset);
    return { text: s.getRangeAt(0).toString().slice(0, 8000), start: prefix.toString().length };
  }
  document.addEventListener('selectionchange', () => {
    if (!isReading() || privateMode || temporary || origin) return;
    const data = capture();
    if (data) selected = data;
    $('#ff-selection').hidden = !data;
  });
  async function annotate(place, existing) {
    if (!existing && (privateMode || temporary || origin))
      return toast('Return to normal reading to save a passage.');
    let n = existing;
    if (!n) {
      const map = textMap();
      const para =
        $$('#workskin p').find((el) => el.getBoundingClientRect().top >= 60) || $('#workskin .userstuff');
      const text = (para?.textContent || '').slice(0, 1200);
      const token = readToken;
      n = {
        key: crypto.randomUUID(),
        workId: String(work.work_id),
        ch,
        title: work.title,
        place,
        hash: await hashContent(map.text),
        ...(selected || { text, start: map.text.indexOf(text) }),
      };
      if (token !== readToken) return;
    }
    openPanel(
      n.place ? 'Bookmark passage' : 'Save highlight',
      '<blockquote>' +
        esc(n.text) +
        '</blockquote><textarea rows="3" maxlength="3000" id="ff-comment" placeholder="Private note or bookmark name">' +
        esc(n.note) +
        '</textarea><label>Colour<select id="ff-colour-note"><option>Gold</option><option>Mint</option><option>Rose</option></select></label><button class="primary" id="ff-save-note">Save</button>',
    );
    $('#ff-colour-note').value = n.colour || 'Gold';
    $('#ff-save-note').onclick = () => {
      const note = { ...n, note: $('#ff-comment').value, colour: $('#ff-colour-note').value };
      put('note:' + n.key, note, n.workId);
      $('#ff-panel').close();
      selected = null;
      $('#ff-selection').hidden = true;
      if (showing() === 'highlights') dashboard('highlights');
      if (isReading()) {
        paintSide();
        paintNotes();
      }
      toast('Passage saved');
    };
  }
  function paintNotes() {
    if (!work) return;
    const here = privateMode ? [] : notes().filter((n) => n.ch === ch && n.text);
    const map = here.length ? textMap() : null;
    for (const colour of ['Gold', 'Mint', 'Rose']) {
      const ranges = [];
      for (const n of here) {
        if ((n.colour || 'Gold') !== colour) continue;
        const index =
          map.text.slice(n.start, n.start + n.text.length) === n.text ? n.start : map.text.indexOf(n.text);
        if (index >= 0) ranges.push(map.range(index, index + n.text.length));
      }
      highlight('ff-' + colour, ranges);
    }
  }
  function dashboard(dest, year = false) {
    if (dest === 'highlights') {
      $('#highlights').innerHTML = noteRows(list('note').reverse());
      return;
    }
    tick(true);
    const now = new Date(),
      start = new Date();
    start.setDate(now.getDate() - 6);
    const days = list('activity').filter(
      (a) => a.day >= (year ? now.getFullYear() + '-01-01' : dayStamp(start)),
    );
    const sum = (k) => Math.round(days.reduce((total, a) => total + a[k], 0));
    const hours = Math.floor(sum('ms') / 60000);
    const ranking = (k) => {
      const map = new Map();
      for (const a of days) if (a[k]) map.set(a[k], (map.get(a[k]) || 0) + a.ms);
      return [...map]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(
          ([title, ms]) =>
            '<div class="ff-between"><span>' +
            esc(title) +
            '</span><small>' +
            Math.round(ms / 60000) +
            ' min</small></div>',
        )
        .join('');
    };
    const values = Array.from({ length: year ? 12 : 7 }, (_, i) => {
      const d = new Date(start);
      if (year) d.setMonth(i, 1);
      else d.setDate(d.getDate() + i);
      const label = d.toLocaleDateString(undefined, year ? { month: 'narrow' } : { weekday: 'short' });
      const ms = days
        .filter((a) => (year ? Number(a.day.slice(5, 7)) === i + 1 : a.day === dayStamp(d)))
        .reduce((n, a) => n + a.ms, 0);
      return { label, ms };
    });
    const high = Math.max(1, ...values.map((v) => v.ms));
    $('#statistics').innerHTML =
      '<div class="ff-between"><h2>' +
      (year ? 'Fan Folio Wrapped · ' + now.getFullYear() : 'Last seven days') +
      '</h2>' +
      b('period:' + (year ? 'week' : 'year'), year ? 'Week' : 'Your year', 'ff-chip') +
      '</div>' +
      '<div class="ff-stats">' +
      [
        [Math.floor(hours / 60) + 'h ' + (hours % 60) + 'm', 'Active time'],
        [sum('words').toLocaleString(), 'Est. words'],
        [sum('finished'), 'Finished'],
        [sum('rereads'), 'Rereads'],
      ]
        .map(([v, k]) => '<div><strong>' + v + '</strong><small>' + k + '</small></div>')
        .join('') +
      '</div>' +
      '<div class="ff-graph">' +
      values
        .map(
          (v) =>
            '<div><span>' +
            Math.round(v.ms / 60000) +
            '</span><i style="height:' +
            Math.round((v.ms * 110) / high) +
            'px"></i>' +
            v.label +
            '</div>',
        )
        .join('') +
      '</div><small>Minutes of active reading · measured on this device since v6</small>' +
      Object.entries({ fandom: 'Fandoms', pair: 'Pairings', author: 'Authors', title: 'Most time reading' })
        .map(([k, t]) => '<h3>' + t + '</h3>' + ranking(k))
        .join('') +
      (days.length ? '' : '<p>Start reading to build your personal statistics.</p>');
  }
  async function find() {
    if (!work) return;
    const token = ++findToken,
      q = $('#ff-query').value;
    results = [];
    matchIndex = 0;
    $('#ff-match').textContent = q ? 'Searching…' : '';
    highlight('ff-hit', []);
    if (!q) return;
    if (tab() && !privateMode) {
      tab().query = q;
      persist();
    }
    // Search rendered text, including repeated matches within one chapter.
    const id = work.work_id;
    for (const c of work.chapters) {
      let text;
      if (c.number === ch) text = textMap().text;
      else {
        const row = await api('/api/works/' + id + '/chapters/' + c.number);
        if (token !== findToken) return;
        const template = document.createElement('template');
        template.innerHTML = row.html;
        text = template.content.textContent;
      }
      for (const start of occurrences(text, q)) {
        results.push({
          ch: c.number,
          start,
          length: q.length,
          snippet: text.slice(Math.max(0, start - 35), start + q.length + 50),
        });
      }
      if (token !== findToken) return;
    }
    matchIndex = Math.max(
      0,
      results.findIndex((r) => r.ch >= ch),
    );
    if (results.length) await showMatch(matchIndex);
    else $('#ff-match').textContent = 'No matches';
  }
  async function showMatch(i) {
    if (!results.length) return;
    const token = findToken;
    matchIndex = (i + results.length) % results.length;
    const hit = results[matchIndex];
    $('#ff-match').textContent = matchIndex + 1 + ' of ' + results.length;
    if (hit.ch !== ch)
      await openChapter(work.work_id, hit.ch, { transient: true, find: true, history: true, privateMode });
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (token !== findToken || !isReading()) return;
        const map = textMap(),
          range = map.range(hit.start, hit.start + hit.length);
        highlight('ff-hit', [range]);
        navigateRange(range);
      }),
    );
  }
  async function closeFind() {
    const token = ++findToken,
      start = origin;
    origin = null;
    finder.hidden = true;
    highlight('ff-hit', []);
    if (start && work) {
      if (start.chapter !== ch || temporary)
        await openChapter(work.work_id, start.chapter, {
          history: true,
          restore: start,
          privateMode,
          visitId: tab()?.visit,
        });
      else if (start.block && start.block.within >= 0) host.returnToAnchor(start.block);
      else window.scrollTo(0, start.y);
      if (!privateMode && isReading() && !origin && (findToken === token || findToken === token + 1))
        host.resumeTracking();
    }
  }
  function focus() {
    host.reflowReader(() => html.classList.toggle('ff-focus-mode'));
    $('#ff-exit').hidden = !html.classList.contains('ff-focus-mode');
  }
  function back() {
    if (!finder.hidden) {
      closeFind();
      return true;
    }
    if (html.classList.contains('ff-focus-mode')) {
      focus();
      return true;
    }
    if (!$('#ff-second').hidden) {
      host.reflowReader(unsplit);
      return true;
    }
    return false;
  }
  function unsplit() {
    splitToken++;
    html.classList.remove('ff-split');
    $('#ff-second').hidden = true;
    $('#ff-second').replaceChildren();
    paintSide();
  }
  wide.addEventListener('change', () => {
    // The window resize handler restores the pre-rotation paragraph.
    if (!wide.matches && isReading() && !$('#ff-second').hidden) unsplit();
  });
  async function split(id, version) {
    const token = ++splitToken;
    const w = await api('/api/works/' + id);
    const num = tab()?.id === id ? ch : ws.get(id)?.chapter || 1;
    const other = await api('/api/works/' + id + (version ? '/versions/' + version : '/chapters/' + num));
    if (token !== splitToken || !isReading() || !wide.matches) return;
    const pane = $('#ff-second');
    host.reflowReader(() => {
      pane.hidden = false;
      html.classList.add('ff-split');
      paintSide();
    });
    pane.innerHTML =
      '<div class="ff-between"><strong>' +
      esc(w.title) +
      ' · ' +
      (version ? 'Earlier copy' : 'Ch. ' + num) +
      '</strong>' +
      ib('unsplit', 'close', 'Close comparison') +
      '</div><div id="ff-comparison" class="ao3page"><style></style><div class="userstuff"></div></div>';
    pane.querySelector('style').textContent = (other.css || '').replaceAll('#workskin', '#ff-comparison');
    pane.querySelector('.userstuff').innerHTML = other.html;
  }
  async function act(cmd, id) {
    switch (cmd) {
      case 'nextmatch':
        return showMatch(matchIndex + Number(id));
      case 'hits':
        return openPanel(
          'Find results',
          results.map((r, i) => line('match:' + i, 'search', 'Chapter ' + r.ch, r.snippet)).join('') ||
            'No matches',
        );
      case 'match':
        return showMatch(Number(id));
      case 'find':
        if (!finder.hidden) return closeFind();
        if (!work || temporary) return toast('Find is available in the current copy.');
        origin = at();
        finder.hidden = false;
        host.pauseTracking();
        stop();
        $('#ff-query').value = privateMode ? '' : tab()?.query || '';
        $('#ff-query').focus();
        return find();
      case 'pane':
        section = id;
        return paintSide(!matchMedia('(min-width:52rem)').matches || prefs.sideOff || prefs.minimal);
      case 'sidebar':
        return paintSide(true);
      case 'toggleside':
        prefs.sideOff = !prefs.sideOff;
        host.applyPrefs();
        refreshTabs();
        return paintSide();
      case 'jumpchapter':
        return openChapter(work.work_id, Number(id), { privateMode });
      case 'previous':
      case 'forward': {
        const t = tab();
        if (!t || privateMode) return;
        const entry = (cmd === 'previous' ? t.back : t.forward)?.pop();
        if (!entry) return toast('No other reading position');
        (cmd === 'previous' ? t.forward : t.back).push(at());
        return openChapter(t.id, entry.chapter, { history: true, restore: entry, visitId: t.visit });
      }
      case 'focus':
        return focus();
      case 'mark':
      case 'place':
        return annotate(cmd === 'place');
      case 'editnote':
        return annotate(false, records.get('note:' + id));
      case 'delnote':
        if (confirm('Remove this saved passage?')) {
          put('note:' + id, null);
          if (work) {
            paintSide();
            paintNotes();
          } else dashboard('highlights');
        }
        return;
      case 'jump': {
        const n = records.get('note:' + id);
        await openChapter(n.workId, n.ch, { privateMode: false, visitId: ws.get(n.workId)?.visit });
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (!work || String(work.work_id) !== n.workId || ch !== n.ch) return;
            const map = textMap(),
              index =
                map.text.slice(n.start, n.start + n.text.length) === n.text
                  ? n.start
                  : map.text.indexOf(n.text);
            if (index < 0)
              openPanel(
                'Passage from an earlier copy',
                '<blockquote>' +
                  esc(n.text) +
                  '</blockquote>' +
                  line('details:' + n.workId, 'History', 'View work and earlier copies'),
              );
            else navigateRange(map.range(index, index + n.text.length));
          }),
        );
        return;
      }
      case 'period':
        return dashboard('statistics', id === 'year');
      case 'split': {
        if (!wide.matches)
          return toast('Use a wider window to compare stories.');
        const versions = await api('/api/works/' + work.work_id + '/versions');
        return openPanel(
          'Compare with',
          ws.tabs
            .filter((t) => t.id !== String(work.work_id))
            .map((t) => line('pair:' + t.id, 'book', t.title))
            .join('') +
            versions.versions
              .filter((v) => v.number === ch)
              .map((v) => line('old:' + v.id, 'History', v.archived_at))
              .join('') +
            line('nav:library', 'plus', 'Browse for another work'),
        );
      }
      case 'pair':
        return split(id);
      case 'old':
        return split(work.work_id, id);
      case 'unsplit':
        return host.reflowReader(unsplit);
    }
  }
  finder.innerHTML =
    '<input id="ff-query" type="search" aria-label="Find in work" placeholder="Find in work">' +
    b('hits', 'Matches', '', 'Show matches', 'id="ff-match"') +
    ib('nextmatch:-1', 'up', 'Previous') +
    ib('nextmatch:1', 'down', 'Next') +
    ib('find', 'close', 'Close find');
  let timer;
  $('#ff-query').oninput = () => {
    clearTimeout(timer);
    findToken++;
    timer = setTimeout(() => {
      if (!finder.hidden) find().catch((e) => toast(e.message));
    }, 240);
  };
  $('#ff-query').onkeydown = (e) => {
    if (e.key === 'Enter') showMatch(matchIndex + 1);
  };
  // Let a drag preview the destination without turning pages or opening every
  // chapter it passes. Only the final destination enters reading history.
  slider.onpointerdown = (event) => event.stopPropagation();
  slider.onpointercancel = update;
  slider.onpointerup = () => {
    // Returning to the exact starting value can end a drag without a change event.
    requestAnimationFrame(() => {
      if (slider.matches(':active')) return;
      if ($('#ff-time').style.width) update();
    });
  };
  slider.oninput = () => {
    if (!isReading()) return;
    const target = scale.locate(slider.valueAsNumber / 100);
    showPosition(target.chapter, target.fraction, true);
  };
  slider.onchange = () => {
    if (!isReading()) return;
    const target = scale.locate(slider.valueAsNumber / 100);
    lastScroll = performance.now();
    if (target.chapter === ch) {
      window.scrollTo(0, target.fraction * Math.max(0, html.scrollHeight - innerHeight));
      update();
      return;
    }
    openChapter(work.work_id, target.chapter, {
      restore: { fraction: target.fraction },
      privateMode,
      transient: temporary || !!origin,
      find: !!origin,
    });
  };
  $('#ff-reader-actions').innerHTML =
    ib('find', 'search', 'Find') + ib('mark', 'Highlights', 'Highlight') + ib('focus', 'focus', 'Focus');
  for (const btn of $$('#ff-reader-actions button')) btn.id = 'ff-' + btn.dataset.ff;
  $('#ff-selection').innerHTML = b('mark', 'Highlight & note') + b('place', 'Bookmark');

  return {
    entered,
    leave,
    before,
    update,
    act,
    back,
    finish,
    stop,
    measure,
    dashboard,
    reflow() {
      if (isReading()) {
        if (prefs.tabs === 'side') section = 'Open';
        paintSide();
        refreshTabs();
      }
    },
    get privateMode() {
      return privateMode;
    },
    get finding() {
      return !!origin;
    },
  };
}
