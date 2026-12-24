import { customTheme, isDark } from '../core/theme.js';
import { themes, esc, b } from './illustrations.js';
import { $ } from './dom.js';
const root = document.documentElement;
export function appearance(p) {
  const t = themes[p.theme];
  const selected = t?.[0] ? t : null;
  const page = themes[p.pageTheme];
  const props = (target, theme) => {
    for (const [k, v] of Object.entries(customTheme(theme[0], theme[1]))) target.style.setProperty(k, v);
    target.style.setProperty('--accent', theme[2]);
  };
  if (selected) props(root, selected);
  if (p.accent) root.style.setProperty('--accent', p.accent);
  const reader = $('#reader');
  for (const k of Object.keys(customTheme('#fff', '#000'))) reader.style.removeProperty(k);
  if (page?.[0]) props(reader, page);
  root.style.setProperty('--read-column', 'calc(' + Number(p.columns || 40) + ' * var(--read-size))');
  root.style.setProperty('--cover-min', (p.coverSize || 110) + 'px');
  root.dataset.dock = p.dock || 'floating';
  root.dataset.spacing = p.spacing || 'comfortable';
  root.dataset.tabs = p.tabs || 'top';
  root.dataset.visibility = p.visibility || 'auto';
  root.classList.toggle('ff-flat', !!p.flat);
  root.classList.toggle('ff-less', !!p.lessMotion);
  root.classList.toggle('ff-minimal', !!p.minimal);
  for (const [id, key] of [
    ['#to-work', 'details'],
    ['#ff-mark', 'mark'],
    ['#ff-focus', 'focus'],
    ['#ff-find', 'find'],
    ['#reader-type', 'type'],
  ]) {
    $(id).hidden = !!p['hide' + key];
  }
  root.toggleAttribute('data-page-dark', page?.[0] ? isDark(page[0]) : root.hasAttribute('data-dark'));
}
export function appearancePanel({ openPanel, prefs: p, applyPrefs, toast }) {
  const palette = (key, match) =>
    '<div class="ff-themes">' +
    Object.entries(themes)
      .map(([n, t]) =>
        b(
          'set:' + key + ':' + n,
          '<span style="background:' +
            (t[0] || 'var(--sunken)') +
            ';color:' +
            (t[1] || 'var(--ink)') +
            '">Aa</span>' +
            (n === 'System' ? match : n),
          (p[key] || 'System').toLowerCase() === n.toLowerCase() ? 'selected' : '',
        ),
      )
      .join('') +
    '</div>';
  const select = (key, title, items) =>
    '<label>' +
    title +
    '<select data-pref="' +
    key +
    '">' +
    items
      .map(
        ([v, label]) =>
          '<option value="' + v + '" ' + (String(p[key]) === v ? 'selected' : '') + '>' + label + '</option>',
      )
      .join('') +
    '</select></label>';
  const toggle = (key, label, on = false) =>
    '<label><input type="checkbox" data-pref="' +
    key +
    '" ' +
    ((p[key] ?? on) ? 'checked' : '') +
    '> ' +
    label +
    '</label>';
  const range = (key, label, min, max, value) =>
    '<label>' +
    label +
    '<input type="range" data-pref="' +
    key +
    '" min="' +
    min +
    '" max="' +
    max +
    '" value="' +
    Number(p[key] || value) +
    '"></label>';
  const dialog = $('#ff-panel'),
    top = dialog.open ? dialog.scrollTop : 0;
  openPanel(
    'Appearance & layout',
    '<div id="ff-preferences"><h3>Interface</h3>' +
      palette('theme', 'System') +
      '<label>Accent <input type="color" data-pref="accent" value="' +
      esc(p.accent || '#508778') +
      '"></label>' +
      b('set:accent:', 'Theme accent', 'ff-chip') +
      select('spacing', 'Spacing', [
        ['comfortable', 'Comfortable'],
        ['compact', 'Compact'],
        ['spacious', 'Spacious'],
      ]) +
      toggle('lessMotion', 'Reduce motion') +
      toggle('flat', 'Flat surfaces') +
      '<h3>Reading page</h3>' +
      palette('pageTheme', 'Match') +
      range('columns', 'Maximum line width', 22, 55, 40) +
      '<div class="ff-flex">' +
      b('preset:save', 'Save reading preset', 'ff-chip') +
      (p.presets || []).map((v, i) => b('preset:' + i, esc(v.name), 'ff-chip')).join('') +
      '</div>' +
      '<h3>Reader controls</h3>' +
      select('dock', 'Dock', [
        ['floating', 'Floating bottom'],
        ['top', 'Floating top'],
        ['attached', 'Attached bottom'],
        ['attached-top', 'Attached top'],
      ]) +
      select('visibility', 'Visibility', [
        ['auto', 'Hide on scroll'],
        ['stay', 'Always visible'],
        ['fade', 'Fade on scroll'],
      ]) +
      toggle('minimal', 'Minimal layout') +
      [
        ['details', 'Work details'],
        ['mark', 'Highlight'],
        ['focus', 'Focus'],
        ['find', 'Find'],
        ['type', 'Typography'],
      ]
        .map(([n, title]) => toggle('hide' + n, 'Hide ' + title))
        .join('') +
      '<h3>Workspace</h3>' +
      select('tabs', 'Work tabs', [
        ['top', 'Tablet strip · phone counter'],
        ['side', 'Tablet sidebar · phone counter'],
        ['always', 'Strip at every width'],
      ]) +
      select('startup', 'Start on', [
        ['resume', 'Last active reader'],
        ['home', 'Home'],
      ]) +
      select('tabLimit', 'Open tab limit', [
        ['0', 'Unlimited'],
        ['10', '10'],
        ['30', '30'],
        ['60', '60'],
      ]) +
      toggle('detailsFirst', 'Open saved work details before reading') +
      toggle('noMetrics', 'Disable reading time and word estimates') +
      '<h3>Home</h3>' +
      range('coverSize', 'Bookshelf cover size', 86, 190, 110) +
      [
        ['added', 'Recently added'],
        ['updated', 'Updated on the archive'],
        ['long', 'Settle in'],
        ['short', 'One sitting'],
      ]
        .map(([k, title]) => toggle('shelf-' + k, title, !p.hideShelves?.includes(k)))
        .join('') +
      '</div>',
  );
  dialog.scrollTop = top;
  const panel = $('#ff-preferences');
  const update = () => {
    applyPrefs();
    appearance(p);
  };
  panel.onchange = (e) => {
    const k = e.target.dataset.pref;
    if (!k) return;
    const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (k.startsWith('shelf-')) {
      const key = k.slice(6),
        set = new Set(p.hideShelves || []);
      if (value) set.delete(key);
      else set.add(key);
      p.hideShelves = [...set];
      const section = $('[data-shelf="' + key + '"]');
      if (section) section.hidden = !value;
    } else p[k] = value;
    update();
  };
  panel.onclick = (e) => {
    const btn = e.target.closest('[data-ff]');
    if (!btn) return;
    const [cmd, k, v] = btn.dataset.ff.split(':');
    if (cmd === 'set') {
      p[k] = v === 'System' ? 'system' : v;
    }
    if (cmd === 'preset') {
      const keys = ['face', 'weight', 'size', 'lh', 'margin', 'vmargin', 'align', 'pageTheme', 'columns'];
      if (k === 'save') {
        const name = prompt('Reading preset name');
        if (!name) return;
        (p.presets ??= []).push({ name, options: Object.fromEntries(keys.map((key) => [key, p[key]])) });
      } else Object.assign(p, p.presets[Number(k)].options);
    }
    update();
    appearancePanel({ openPanel, prefs: p, applyPrefs, toast });
  };
}
