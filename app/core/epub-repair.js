import { splitEdition } from './epub.js';

// Old imports kept each spine item's body, including the linked title page.
// Read one local book at a time. No title-only or filename-based matches.
export async function storedEdition(query, id) {
  const [row] = await query(`SELECT title,authors,summary,language,downloaded_at,chapter_count FROM works
    WHERE work_id=? AND work_id GLOB 'epub-*' AND source='epub'`, [id]);
  if (!row) return null;
  const docs = [];
  while (docs.length < row.chapter_count) {
    const page = await query(`SELECT number,html FROM chapters WHERE work_id=? AND number>?
      ORDER BY number LIMIT 8`, [id, docs.length]);
    if (!page.length) return null;
    for (const { number, html } of page) {
      if (number !== docs.length + 1 || !html) return null;
      const notes = number === 2 && /^\s*<div\b[^>]*\sclass=["']notes module["']/i.test(html);
      const end = number === row.chapter_count && /^\s*<div\b[^>]*\sid=["']work_endnotes["']/i.test(html);
      docs.push({ body: html, href: number === 1 ? 'titlepage.html' : notes ? 'notes.html' : end ? 'endnotes.html' : '' });
    }
  }
  const book = splitEdition(docs, row.title);
  if (!book || docs.length !== row.chapter_count) return null;
  return { ...book, title: row.title, authors: JSON.parse(row.authors), summary: row.summary,
    language: row.language, downloadedAt: book.updated || row.downloaded_at };
}

export function remapEpubRecords(old, id, shift, count, workspace, positions, records, useLocal, archiveChapter) {
  const chapter = n => Math.min(count, Math.max(1, n - shift));
  const location = entry => entry.chapter <= shift
    ? { ...entry, chapter: 1, y: 0, block: null }
    : { ...entry, chapter: chapter(entry.chapter) };
  const changes = {};
  const all = [...workspace.tabs, ...workspace.closed];
  const local = all.find(t => t.id === old);
  const existing = all.find(t => t.id === id);
  if (local) {
    const tab = existing && !useLocal ? { ...existing } : { ...local, id, chapter: chapter(local.chapter || 1), count,
      back: (local.back || []).map(location), forward: (local.forward || []).map(location) };
    if (!useLocal && archiveChapter) tab.chapter = Math.min(count, archiveChapter);
    tab.pin = !!(local.pin || existing?.pin);
    delete tab.pct;
    const seen = new Set();
    const merge = items => items.flatMap(item => {
      if (item.id !== old && item.id !== id) return [item];
      if (seen.has(id)) return [];
      seen.add(id);
      return [tab];
    });
    changes.workspace = { ...workspace, active: workspace.active === old ? id : workspace.active,
      tabs: merge(workspace.tabs), closed: merge(workspace.closed) };
  }
  if (positions[old] && useLocal) changes['anchor:' + id] = { ...location(positions[old]), at: Date.now() };
  for (const [key, value] of records) {
    if (key.startsWith('collection:') && value.ids?.includes(old)) {
      changes[key] = { ...value, ids: [...new Set(value.ids.map(item => item === old ? id : item))] };
    }
    if (value.workId !== old) continue;
    if (key.startsWith('note:')) changes[key] = { ...value, workId: id, ch: chapter(value.ch) };
    if (key.startsWith('activity:')) {
      const seen = {};
      for (const [n, intervals] of Object.entries(value.seen || {})) {
        if (Number(n) > shift) seen[chapter(Number(n))] = intervals;
      }
      // Keep independent daily records when both editions were read on the same day.
      changes[key] = { ...value, workId: id, seen };
    }
  }
  return changes;
}
