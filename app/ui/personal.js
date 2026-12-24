import { api, isNative } from '../api.js';
import { Workspace } from '../core/workspace.js';

export const workspace = new Workspace();
export const records = new Map();
export const list = (kind) => [...records].filter(([k]) => k.startsWith(kind + ':')).map(([, v]) => v);
let serial = Promise.resolve();
let notice = () => {};
export function put(key, value, owner = '') {
  if (value == null) records.delete(key);
  else if (!key.startsWith('cover:')) records.set(key, value);
  const body = value == null ? '' : JSON.stringify(value),
    changed = Date.now();
  if (isNative) {
    if (!window.ArchiveNative.savePersonal) return;
    try {
      const res = JSON.parse(window.ArchiveNative.savePersonal(key, String(owner), body, changed));
      if (res.error) throw new Error(res.error);
      return true;
    } catch {
      notice('Could not save reading data. Check available storage.');
      return false;
    }
  } else {
    const encoded = JSON.stringify({ key, owner, body, changed });
    serial = serial
      .then(async () => {
        const r = await fetch('/api/folio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: encoded,
          keepalive: encoded.length < 4000,
        });
        if (!r.ok) throw new Error();
        return true;
      })
      .catch(() => {
        notice('Could not save reading data.');
        return false;
      });
    return serial;
  }
}
// One database row is the source of truth for both the image and its presence.
export async function saveCover(id, uri) {
  if (!(await put('cover:' + id, uri, id))) return false;
  if (uri) records.set('custom:' + id, { id });
  else records.delete('custom:' + id);
  return true;
}
export const persist = () => put('workspace', workspace);
export async function hydrate(positions, report) {
  notice = report;
  let after = '';
  for (;;) {
    const { rows = [] } = await api('/api/folio?after=' + encodeURIComponent(after));
    for (const { key, body } of rows) {
      if (key.startsWith('cover:')) {
        const id = key.slice(6);
        records.set('custom:' + id, { id });
        continue;
      }
      try {
        const v = JSON.parse(body);
        if (!v || typeof v !== 'object') continue;
        if (key.startsWith('anchor:')) {
          const id = key.slice(7);
          if (!positions[id] || positions[id].at < v.at) positions[id] = v;
        } else records.set(key, v);
      } catch {
        /* Recover the remaining records independently. */
      }
    }
    if (rows.length < 250) break;
    after = rows.at(-1).key;
  }
  Object.assign(workspace, new Workspace(records.get('workspace')));
  // Reconcile titles and visibility in batches without loading chapter bodies.
  const all = [...workspace.tabs, ...workspace.closed];
  for (let i = 0; i < all.length; i += 80) {
    const batch = all.slice(i, i + 80);
    const { works } = await api(
      '/api/works?limit=80&ids=' + encodeURIComponent(batch.map((t) => t.id).join('\t')),
    );
    if (!works) continue;
    for (const tab of batch) {
      const w = works.find((w) => String(w.work_id) === tab.id);
      if (!w) workspace.close(tab.id, true);
      else {
        tab.title = w.title;
        tab.count = w.chapter_count;
        tab.chapter = w.at_chapter || tab.chapter;
      }
    }
  }
}
