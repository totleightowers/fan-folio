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

// Both directions use the same published chapters. When any length is unknown,
// give every chapter an equal share. An archived copy contains just one chapter.
export function readingScale(work, archivedChapter = null) {
  const words = new Map((work.chapters || []).map((c) => [Number(c.number), Number(c.words)]));
  const first = archivedChapter ?? 1;
  const count = archivedChapter ? 1 : Math.max(Number(work.chapter_count) || 0, words.size, 1);
  const lengths = Array.from({ length: count }, (_, i) => words.get(first + i) || 0);
  const weighted = lengths.every((n) => n > 0);
  const starts = [0];
  for (const n of lengths) starts.push(starts.at(-1) + (weighted ? n : 1));
  const size = starts[count];
  const total = weighted ? size : archivedChapter ? 0 : Number(work.words) || 0;
  const clamp = (n) => Math.max(0, Math.min(1, n));

  return {
    measure(chapter, fraction) {
      const i = Math.max(0, Math.min(count - 1, chapter - first));
      const here = lengths[i] || total / count;
      const ratio = (starts[i] + clamp(fraction) * (starts[i + 1] - starts[i])) / size;
      return {
        ratio,
        pct: Math.round(ratio * 100),
        chapterLeft: Math.round(here * (1 - clamp(fraction))),
        left: Math.round(total * (1 - ratio)),
      };
    },
    locate(ratio) {
      // A chapter boundary belongs to the beginning of the next chapter.
      const at = clamp(ratio);
      let i = 0;
      while (i < count - 1 && starts[i + 1] / size <= at) i++;
      return {
        chapter: first + i,
        fraction: clamp((at * size - starts[i]) / (starts[i + 1] - starts[i])),
      };
    },
  };
}
