// Learn what changes by itself: a second run of the same build as the baseline is compared with
// it, and every difference (pixels, texts, buttons) is remembered with the baseline as volatile
// (src/volatile.js). Later comparisons with that baseline leave it out. Learning again with one
// more run adds to it (a clock line that is elsewhere at another time of day).
// Screens the learning run found and the baseline did not (or the other way round) are not
// learned: the crawl took another way, listed as unstable.
import { buildReport } from './diff.js';
import { coverage, mergeAreas, padded, textKey } from './volatile.js';

export const WHOLE = 0.5; // a screen whose learned areas cover more: its pixels say little

export function learnVolatile({ store, baseId, headId, cfg }) {
  if (baseId === headId) throw new Error('learning needs a second run of the same build · run the check once more');
  const base = store.readRun(baseId);
  const head = store.readRun(headId);
  if (base.meta.app !== head.meta.app) throw new Error(`${headId} is a run of ${head.meta.app}, the baseline of ${base.meta.app} · learn from a run of the same build`);
  const report = buildReport({ store, baseId, headId, cfg, allBoxes: true });
  const vol = store.readVolatile(baseId) || { version: 1, from: [], screens: {} };
  const baseById = new Map(base.screens.map((s) => [s.id, s]));
  const headById = new Map(head.screens.map((s) => [s.id, s]));
  const touched = [];
  for (const e of report.screens) {
    if (e.status !== 'changed' || !e.baseScreen || e.sizeMismatch) continue;
    const b = baseById.get(e.baseScreen);
    const h = headById.get(e.id);
    if (!b || !h) continue;
    const v = (vol.screens[b.id] ||= { name: b.name, areas: [], textAreas: [], texts: [], buttons: [] });
    const before = JSON.stringify(v);
    const scale = e.size?.[0] && (e.pt?.[0] || b.size?.w) ? e.size[0] / (e.pt?.[0] || b.size.w) : 3;
    v.areas = mergeAreas([...v.areas, ...e.boxes.map((r) => padded(r.map((n) => n / scale)))]);
    const place = (s, t) => s.textAt?.[s.texts?.indexOf(t) ?? -1];
    const spots = [...(e.texts?.added || []).map((t) => place(h, t)), ...(e.texts?.removed || []).map((t) => place(b, t))].filter(Boolean);
    v.textAreas = mergeAreas([...v.textAreas, ...spots.map((f) => padded(f, 2))]);
    v.texts = [...new Set([...v.texts, ...[...(e.texts?.added || []), ...(e.texts?.removed || [])].map(textKey)])];
    const labels = [...(e.hints?.renamed || []).map((r) => r.from), ...(e.hints?.moved || []).map((m) => m.label), ...(e.hints?.removed || [])];
    v.buttons = [...new Set([...v.buttons, ...labels.map(textKey)])];
    if (JSON.stringify(v) !== before) touched.push(b.id);
  }
  if (!vol.from.includes(headId)) vol.from.push(headId);
  vol.updated = new Date().toISOString();
  store.writeVolatile(baseId, vol);
  // the comparison again, now without what changes by itself
  const after = buildReport({ store, baseId, headId, cfg });
  // reached by one run only (a limit is no reason: those are not reached, not unstable)
  const unstable = after.screens.filter((s) => s.status === 'new' || (s.status === 'bad' && !s.known)).map((s) => ({ name: s.name, status: s.status === 'bad' ? 'broken' : s.status, ...(s.reason ? { reason: s.reason } : {}) }));
  return { report: after, learned: learnedOf(vol, base, touched), unstable };
}

// What is learned for a baseline, per screen, for people and agents.
export function learnedOf(vol, base, touched = null) {
  if (!vol) return null;
  const byId = new Map(base.screens.map((s) => [s.id, s]));
  const screens = Object.entries(vol.screens).map(([id, v]) => {
    const s = byId.get(id);
    const share = coverage(v.areas, s?.size?.w, s?.pages?.length ? (s.pages.at(-1).offset + s.size.h) : s?.size?.h);
    return {
      id,
      name: v.name,
      areas: v.areas.length,
      pixels: `${Math.round(share * 100)} %`,
      ...(v.textAreas.length || v.texts.length ? { texts: v.texts.length } : {}),
      ...(v.buttons.length ? { buttons: v.buttons.length } : {}),
      ...(share > WHOLE ? { mostly: true } : {}),
      ...(touched?.includes(id) ? { now: true } : {}),
    };
  });
  return { baseline: base.meta.id, from: vol.from, screens };
}
