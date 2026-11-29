// What changes on a screen by itself, without a change of the app: a clock, live data, an
// animation, a gradient that renders a little differently each time. Learned from two runs of the
// same build (src/learn.js) and kept with the baseline it was learned for:
//   runs/<baseline>/volatile.json
//   { version, from: [run ids], screens: { <baseline screen id>: { name, areas, textAreas, texts, buttons } } }
//   areas      pixels that changed ({ x, y, w, h } in points on the whole page): left out of the pixel comparison
//   textAreas  places of texts that changed: a text there is no change, whatever it says
//   texts      the changed texts themselves (numbers as #), for runs that did not store places
//   buttons    labels of the baseline's buttons that were renamed, moved or gone in the learning run
// A comparison with another base than that baseline uses none of it.

export const PAD = 4; // points around a learned area: the same thing a few points off

// Numbers count as the same text: a clock or a counter is no change.
export const textKey = (t) => String(t).replace(/\d+([.,:]\d+)*/g, '#');

const inside = (x, y, r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

// Rectangles that overlap or touch become one, until none do.
export function mergeAreas(list) {
  const out = list.map((r) => ({ ...r }));
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i];
        const b = out[j];
        if (a.x > b.x + b.w || b.x > a.x + a.w || a.y > b.y + b.h || b.y > a.y + a.h) continue;
        const x = Math.min(a.x, b.x);
        const y = Math.min(a.y, b.y);
        out[i] = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
        out.splice(j, 1);
        merged = true;
        break;
      }
    }
  }
  return out.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v * 10) / 10])));
}

// A rectangle a little larger, kept on the page (x and y not below 0).
export function padded([x, y, w, h], pad = PAD) {
  const x0 = Math.max(0, x - pad);
  const y0 = Math.max(0, y - pad);
  return { x: x0, y: y0, w: x + w + pad - x0, h: y + h + pad - y0 };
}

// The texts of a comparison (textChanges) without those that change by themselves.
// now, before: the head and the baseline screen (their texts and textAt).
export function calmTexts(words, v, now, before) {
  if (!words || !v) return words;
  const keys = new Set(v.texts || []);
  const areas = v.textAreas || [];
  const moving = (t, s) => {
    if (keys.has(textKey(t))) return true;
    const f = s.textAt?.[s.texts.indexOf(t)];
    return !!f && areas.some((r) => inside(f[0] + f[2] / 2, f[1] + f[3] / 2, r));
  };
  const added = words.added.filter((t) => !moving(t, now));
  const removed = words.removed.filter((t) => !moving(t, before));
  return added.length || removed.length ? { added, removed } : null;
}

// The button hints of a comparison (actionHints) without the baseline's buttons that changed by
// themselves in the learning run (all hints name the baseline's label: renamed.from, moved.label,
// removed).
export function calmHints(hints, v) {
  if (!hints || !v?.buttons?.length) return hints;
  const learned = new Set(v.buttons);
  const known = (label) => learned.has(textKey(label));
  const renamed = hints.renamed.filter((r) => !known(r.from));
  const moved = hints.moved.filter((m) => !known(m.label));
  const removed = hints.removed.filter((l) => !known(l));
  return renamed.length || moved.length || removed.length ? { renamed, moved, removed } : null;
}

// The share of a screen (w × h points) the areas cover, 0 … 1 (overlaps are merged first).
export function coverage(areas, w, h) {
  if (!(w > 0 && h > 0)) return 0;
  const sum = mergeAreas(areas).reduce((n, r) => n + Math.max(0, Math.min(w, r.x + r.w) - r.x) * Math.max(0, Math.min(h, r.y + r.h) - r.y), 0);
  return Math.min(1, sum / (w * h));
}
