const paths = {
  Home: 'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z',
  Library: 'M4 4v16M8 4v16M12 7v13M15 4l6 15',
  Explore: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM16 8l-2.5 5.5L8 16l2.5-5.5Z',
  Downloads: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  Highlights: 'm5 13 9-10 6 6-10 9H7l-2-2Z M8 10l6 5M3 21l3-4M12 21h9',
  Statistics: 'M4 20V10m6 10V4m6 16v-7m5 7V7',
  History: 'M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l4 2',
  Settings:
    'M9 3l.7-1h4.6l.7 2 2 1 2.2-.2 2.2 4-1.6 1.7v3l1.6 1.7-2.2 4L17 19l-2 1-.7 2H9.7L9 20l-2-1-2.2.2-2.2-4 1.6-1.7v-3L2.6 8.8l2.2-4L7 5 9 4ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  plus: 'M12 4v16M4 12h16',
  close: 'm6 6 12 12M18 6 6 18',
  back: 'M20 12H4m7-7-7 7 7 7',
  next: 'm9 5 7 7-7 7',
  prev: 'm15 5-7 7 7 7',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  saved: 'M6 4q6-2 12 0v17l-6-4-6 4Z',
  More: 'M4 12h.2M12 12h.2M20 12h.2',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  rows: 'M3 5h18M3 9h12M3 15h18M3 19h12',
  compact: 'M3 5h18M3 10h18M3 15h18M3 20h18',
  list: 'M8 5h13M8 12h13M8 19h13M3 5h.4M3 12h.4M3 19h.4',
  filter: 'M3 7h5m4 0h9M3 17h9m4 0h5M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM16 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  check: 'M4 12l5 5L20 6',
  pin: 'm14 3 7 7-4 1-4 4v4l-8-8h4l4-4Z M9 15l-6 6',
  moon: 'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2',
  panel: 'M3 4h18v16H3zM9 4v16',
  focus: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  pause: 'M8 5v14m8 0V5',
  play: 'M6 4l14 8-14 8Z',
  down: 'm5 9 7 7 7-7',
  up: 'm5 15 7-7 7 7',
  folder: 'M2 6V4h7l3 3h10v13H2Z',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
  addtab: 'M13 4H4v16h16v-9M18 2v8m-4-4h8',
};
const ico = (n) =>
  '<svg class="ic" aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="' +
  (n === 'More' ? 3.7 : 1.75) +
  '" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  paths[n] +
  '"/></svg>';
const logo =
  '<svg class="logo" aria-hidden="true" viewBox="0 0 28 30"><path fill="var(--accent)" d="M2 3h6v21l-6 4zM11 3h16l-4 6H11z"/><path fill="#dc9477" d="M11 12h11l-4 6h-7z"/></svg>';
export const themes = {
  System: ['', '', ''],
  Paper: ['#f8f4e9', '#2d2922', '#86512f'],
  Linen: ['#edece5', '#242e2a', '#336654'],
  Sand: ['#efe1c7', '#352b23', '#865123'],
  Midnight: ['#121c2c', '#edf1f9', '#f2bf79'],
  Charcoal: ['#191c1e', '#f0f0ed', '#abd7c3'],
  Nord: ['#2c3444', '#edeff3', '#94d4e3'],
  Rosewood: ['#281d26', '#f4e9ee', '#efaabb'],
  Ink: ['#030405', '#eeefed', '#b8d4cb'],
  Archive: ['#fcfaf8', '#342d2e', '#982425'],
};
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const b = (act, text, c = '', label = '', extra = '') =>
  '<button type="button" class="' +
  c +
  '" data-ff="' +
  esc(act) +
  '" ' +
  (label ? 'aria-label="' + esc(label) + '"' : '') +
  ' ' +
  extra +
  '>' +
  text +
  '</button>';
const ib = (a, n, label, c = '') => b(a, ico(n), 'ico ' + c, label);
const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('');
export { ico, logo, esc, b, ib };
import { authorsOf } from './dom.js';

const colours = [
  ['#132f44', '#82bac5', '#ffe1ad', '#0c2230', 'sea'],
  ['#27433e', '#a8c5a5', '#ffedbc', '#172e2a', 'peaks'],
  ['#372d50', '#cda7ca', '#fff1da', '#231f3c', 'town'],
  ['#943f2e', '#f8a86c', '#ffe8b2', '#4c252a', 'sea'],
  ['#14362e', '#86a48a', '#f6dfa8', '#112b29', 'forest'],
  ['#574263', '#e6b5ac', '#fff2d2', '#34233e', 'town'],
  ['#174557', '#72bbc4', '#fbecd3', '#102f44', 'sea'],
  ['#ac6436', '#eebd75', '#fff0cf', '#492c28', 'peaks'],
  ['#232e55', '#999ac5', '#f6dfa8', '#151e36', 'town'],
  ['#5e3b38', '#e39871', '#fde6bb', '#32252d', 'forest'],
];

function lettering(title) {
  const lines = [''];
  for (const word of String(title || 'Untitled')
    .trim()
    .split(/\s+/)) {
    if (lines.at(-1) && lines.at(-1).length + word.length > 12) lines.push('');
    lines[lines.length - 1] = (lines.at(-1) + ' ' + word).trim();
  }
  return lines
    .slice(0, 3)
    .map((l, i) => (l.length > 17 || (i === 2 && lines.length > 3) ? l.slice(0, 16) + '…' : l));
}

export function colour(w) {
  const hash = [...String(w.work_id)].reduce((n, c) => (31 * n + c.codePointAt(0)) >>> 0, 0);
  return colours[hash % colours.length];
}
let serial = 0;
const cache = new Map();
export function art(work, hero = false, phone = false) {
  const [sky, haze, gold, dark, kind] = hero ? colours[0] : colour(work);
  const w = {
    sky,
    haze,
    gold,
    dark,
    kind,
    lines: lettering(work.title),
    author: authorsOf(work.authors)[0] || 'Anonymous',
  };
  const key = JSON.stringify([w, hero, phone]);
  const rid = 'paint' + ++serial;
  if (cache.has(key))
    return cache
      .get(key)
      .replaceAll('id=\"paintID\"', 'id=\"' + rid + '\"')
      .replaceAll('url(#paintID)', 'url(#' + rid + ')');
  const id = colours.findIndex((row) => row[0] === sky);
  const W = hero ? (phone ? 370 : 760) : 200,
    H = hero ? 228 : 300,
    Y = H - 58,
    M = hero ? (phone ? 281 : 518) : 111,
    R = hero ? (phone ? 23 : 33) : 23;
  let seed = 49 + id * 14;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gradient = 'paintID';
  const path = (d, color, op = 1) => '<path d="' + d + '" fill="' + color + '" opacity="' + op + '"/>';
  const cir = (x, y, r, c, op = 1) =>
    '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + c + '" opacity="' + op + '"/>';
  const rect = (x, y, l, h, c, op = 1) =>
    '<rect x="' +
    x +
    '" y="' +
    y +
    '" width="' +
    l +
    '" height="' +
    h +
    '" fill="' +
    c +
    '" opacity="' +
    op +
    '"/>';
  const hill = (base, amp, c, op, phase) =>
    path(
      'M0 ' +
        H +
        repeat(
          Math.ceil(W / 4) + 1,
          (i) =>
            'L' +
            i * 4 +
            ' ' +
            Math.round(
              base + Math.sin(i * 0.15 + phase) * amp + Math.sin(i * 0.36) * amp * 0.33 + rand() * 5,
            ),
        ) +
        'V' +
        H +
        'Z',
      c,
      op,
    );
  const moonY = hero ? (phone ? 47 : 62) : 151;
  let a =
    '<svg aria-hidden="true" class="' +
    (hero ? 'scene' : 'print') +
    '" viewBox="0 0 ' +
    W +
    ' ' +
    H +
    '" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="' +
    gradient +
    '" x2="0%" y2="100%"><stop stop-color="' +
    w.sky +
    '"/><stop offset=".31" stop-color="' +
    w.sky +
    '"/><stop offset=".72" stop-color="' +
    w.haze +
    '"/><stop offset="1" stop-color="' +
    w.dark +
    '"/></linearGradient></defs>' +
    rect(0, 0, W, H, 'url(#' + gradient + ')');
  a += repeat(hero ? 132 : 58, (i) =>
    cir(rand() * W, rand() * (Y - 32), rand() * 0.95 + 0.25, w.gold, rand() * 0.75 + 0.19),
  );
  a += repeat(5, (i) => cir(M, moonY, R + 7 * i, w.gold, 0.052)) + cir(M, moonY, R, w.gold, 0.98);
  a += repeat(31, (i) =>
    rect(
      Math.round(rand() * W - 44),
      Math.round(moonY + rand() * 53),
      rand() * 123 + 15,
      rand() * 3 + 0.4,
      w.gold,
      rand() * 0.2,
    ),
  );
  a += hill(Y - 38, 14, w.dark, 0.26, 1) + hill(Y - 21, 12, w.dark, 0.44, 3);
  if (w.kind === 'sea') {
    a +=
      rect(0, Y - 7, W, H - Y + 8, w.dark, 0.65) +
      repeat(230, () =>
        rect(rand() * W, Y - 7 + rand() * 66, rand() * 26, 0.4 + rand(), w.haze, rand() * 0.48),
      );
    a += repeat(40, (i) =>
      rect(
        M + (rand() - 0.6) * (12 + i * 0.72),
        Y - 6 + i * 1.55,
        5 + rand() * i * 0.6,
        0.9,
        w.gold,
        0.24 + rand() * 0.54,
      ),
    );
    let x = hero ? W - (phone ? 49 : 107) : 164,
      y = Y - 45;
    a += path(
      'M' + (x - 93) + ' ' + (Y + 12) + 'l31 -13 9 -9 8 -1 15 -14 18 1 7 -6 22 8 13 -9 80 -14v64Z',
      w.dark,
    );
    a +=
      '<g transform="translate(' +
      x +
      ' ' +
      y +
      ')">' +
      path('M-8 22 -4 -20H4L9 23Z', w.gold) +
      path('M1 -20H5L10 23H3Z', w.sky) +
      rect(-8, -20, 16, 3, w.dark) +
      rect(-5, -30, 10, 10, w.gold) +
      rect(-1, -36, 2, 6, w.dark) +
      path('M-8-29 0-36 8-29Z', w.dark) +
      rect(-2, -9, 3, 4, w.dark) +
      rect(-2, 4, 3, 5, w.dark) +
      path('M-4 -26 -144 -44 -133 -13 -4 -23Z', w.gold, 0.22) +
      cir(0, -24, 9, w.gold, 0.36) +
      rect(-26, 13, 20, 13, w.sky) +
      path('M-30 14 -18 5 -4 14Z', w.dark) +
      rect(-21, 17, 4, 4, w.gold) +
      '</g>';
    let fx = M - (hero ? 69 : 54);
    a +=
      '<g transform="translate(' +
      fx +
      ' ' +
      (Y + 9) +
      ')">' +
      path('M-23 0H26L20 7H-17Z', w.dark) +
      rect(-14, -7, 25, 7, w.dark) +
      rect(-8, -11, 13, 6, w.dark) +
      rect(-3, -19, 1, 10, w.dark) +
      repeat(5, (i) => rect(-12 + 5 * i, -5, 3, 2, w.gold)) +
      '</g>';
    a += path('M0 ' + (H - 71) + 'l20 6 10 13 26 4 18 15 23 7 27 28H0Z', w.dark);
  } else if (w.kind === 'town') {
    a += repeat(W / 9, (i) => {
      let y = Y + 10 - rand() * 48,
        x = i * 10;
      return (
        rect(x, y, 13, 90, w.dark) +
        path('M' + (x - 3) + ' ' + y + 'l9 -' + (rand() * 28 + 4) + ' 10 ' + 24 + 'Z', w.dark) +
        rect(x + 3, y + 7, 3, 5, w.gold, 0.8)
      );
    });
  } else {
    a += path(
      'M0 ' + Y + 'L' + W * 0.35 + ' ' + (Y - 66) + 'l18 22 12-8 31 34 24-22 44 12 40 0V' + H + 'H0Z',
      w.dark,
      0.67,
    );
    a += path('M' + W * 0.35 + ' ' + (Y - 66) + 'l-22 22 16-8 4 5 4-12 16 15Z', w.gold, 0.66);
    a += hill(Y + 5, 19, w.dark, 0.79, 2);
    a += repeat(Math.ceil(W / 5), (i) => {
      let h = rand() * (w.kind === 'forest' ? 82 : 40) + 17,
        x = i * 5;
      return path('M' + x + ' ' + (H - 24 - h) + 'l' + -h * 0.16 + ' ' + h + 'h' + h * 0.32 + 'Z', w.dark);
    });
  }
  if (!hero) {
    a +=
      rect(0, 268, W, 32, w.dark) + rect(12, 12, 176, 1, w.gold, 0.55) + rect(12, 287, 176, 1, w.gold, 0.55);
    a +=
      '<g text-anchor="middle" fill="' +
      w.gold +
      '" font-family="Georgia,serif"><text x="100" y="31" font-size="13">✦</text>' +
      w.lines
        .map(
          (l, i) =>
            '<text x="101" y="' +
            (62 + i * 27) +
            '" font-size="' +
            Math.min(28, 308 / l.length) +
            '" letter-spacing="-.5">' +
            esc(l) +
            '</text>',
        )
        .join('') +
      '<text x="101" y="280" font-size="11" letter-spacing="2" font-family="Arial,sans-serif">' +
      esc(w.author.slice(0, 19).toUpperCase()) +
      '</text></g>';
  }
  if (cache.size >= 80) cache.delete(cache.keys().next().value);
  cache.set(key, a + '</svg>');
  return cache
    .get(key)
    .replaceAll('id=\"paintID\"', 'id=\"' + rid + '\"')
    .replaceAll('url(#paintID)', 'url(#' + rid + ')');
}
