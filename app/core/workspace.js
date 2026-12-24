const valid = (id) => typeof id === 'string' && /^(?:\d+|epub-[a-z0-9]+)$/.test(id);

// Background tabs are descriptors only. No HTML, live DOM, or fetches.
export class Workspace {
  constructor(saved = {}) {
    const tabs = (items) =>
      (Array.isArray(items) ? items : []).filter(
        (t, i, a) => valid(t?.id) && a.findIndex((v) => v?.id === t.id) === i,
      );
    this.tabs = tabs(saved.tabs);
    this.closed = tabs(saved.closed).filter((t) => !this.get(t.id));
    this.active = this.get(saved.active)?.id ?? null;
    this.reading = !!this.active && !!saved.reading;
  }
  get(id) {
    return this.tabs.find((t) => t.id === String(id));
  }
  add(w, foreground = false, limit = 0) {
    const id = String(w.work_id);
    if (!valid(id)) throw new Error('Invalid work');
    let tab = this.get(id);
    if (!tab) {
      tab = { id, chapter: Number(w.at_chapter) || 1, back: [], forward: [] };
      this.tabs.push(tab);
      this.closed = this.closed.filter((t) => t.id !== id);
    }
    Object.assign(tab, {
      title: w.title || 'Untitled',
      authors: w.authors,
      pairing: w.relationship || w.relationships || w.tags?.relationship?.[0],
      count: w.chapter_count,
    });
    if (foreground) {
      this.active = id;
      this.reading = true;
      tab.used = Date.now();
    }
    while (limit > 0 && this.tabs.length > limit) {
      const candidate = this.tabs
        .filter((t) => !t.pin && t.id !== id && t.id !== this.active)
        .sort((a, b) => (a.used || 0) - (b.used || 0))[0];
      if (!candidate) break;
      this.close(candidate.id);
    }
    return tab;
  }
  close(id, forget = false) {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (forget) this.closed = this.closed.filter((t) => t.id !== id);
    if (index < 0) return;
    const [tab] = this.tabs.splice(index, 1);
    if (!forget) this.closed = [tab, ...this.closed].slice(0, 24);
    if (id === this.active) this.active = (this.tabs[index] || this.tabs[index - 1])?.id ?? null;
    if (!this.active) this.reading = false;
  }
  reopen() {
    const tab = this.closed.shift();
    if (tab) this.tabs.push(tab);
    return tab;
  }
  move(id, index) {
    const tab = this.get(id);
    if (!tab) return;
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    this.tabs.splice(Math.max(0, index), 0, tab);
    this.tabs.sort((a, b) => Number(!!b.pin) - Number(!!a.pin));
  }
}

export function occurrences(text, query) {
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  return Array.from(text.matchAll(pattern), (m) => m.index);
}

export function measuredProgress(work, chapter, fraction) {
  const list = work.chapters || [],
    published = Math.max(work.chapter_count || 0, list.length, 1);
  const sum = (items) => items.reduce((n, c) => n + Number(c.words || 0), 0);
  const here = Number(list.find((c) => c.number === chapter)?.words) || Number(work.words) / published || 0;
  const complete = list.length === published && list.every((c) => c.words > 0);
  const total = complete ? sum(list) : Number(work.words) || 0;
  const ratio = complete
    ? (sum(list.filter((c) => c.number < chapter)) + fraction * here) / total
    : (chapter - 1 + fraction) / published;
  return {
    pct: Math.min(100, Math.round(ratio * 100)),
    chapterLeft: Math.round(here * (1 - fraction)),
    left: Math.max(0, Math.round(total * (1 - ratio))),
  };
}
