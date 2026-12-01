import fs from 'node:fs';
import pngjs from 'pngjs';
import { buildReport } from './diff.js';
import { learnVolatile } from './learn.js';
import { summarize } from './summary.js';

const { PNG } = pngjs;

// The end of a check (CLI `snappcrawl check`, MCP `check`): the first run of an app becomes its
// baseline, every later one is compared with it.
// learn: the run is of the same build as the baseline; what differs changed by itself and is
// learned (src/learn.js) instead of reported. The result has `learned` and `unstable`.
export function checkResult({ atlas, pair = null, store, cfg, learn = false }) {
  if (atlas.meta.status !== 'done') {
    const error = atlas.meta.error || 'the crawl did not finish';
    return { verdict: /^needs a person/.test(error) ? 'input' : 'error', app: atlas.meta.app, run: atlas.meta.id, error };
  }
  const baseline = pair ? pair.base?.meta.id : store.baselineFor(cfg.crawl.against || atlas.meta.app);
  if (!pair && (!baseline || baseline === atlas.meta.id)) {
    store.setBaseline(atlas.meta.id);
    const crashes = atlas.screens.filter((x) => x.crash).length;
    return {
      verdict: 'baseline',
      app: atlas.meta.app,
      run: atlas.meta.id,
      screens: atlas.screens.length,
      crashes,
      next: [
        crashes ? `${crashes} screen${crashes === 1 ? '' : 's'} crashed the app already in this first run: look at them before trusting the baseline.` : 'The app was crawled without a crash.',
        'This first run is now the baseline. Change the app, then check again to compare every screen with it.',
        ...(learn ? [] : ['Clocks, live data or animations in the app: check once more with the same build and learn (CLI --learn, MCP learn: true), so what changes by itself is left out from then on.']),
      ],
    };
  }
  if (learn && !pair) {
    const { report, learned, unstable } = learnVolatile({ store, baseId: baseline, headId: atlas.meta.id, cfg });
    const r = summarize(report, store);
    const now = learned.screens.filter((s) => s.now);
    const mostly = learned.screens.filter((s) => s.mostly);
    r.learned = learned;
    if (unstable.length) r.unstable = unstable;
    r.next = [
      now.length ? `Learned what changes by itself on ${now.length} screen${now.length === 1 ? '' : 's'} (${now.map((s) => s.name).join(', ')}): left out of every comparison with this baseline from now on.` : 'Nothing changed by itself: the two runs of the same build look the same.',
      ...(mostly.length ? [`Mostly changing by itself, so their pixels say little (their texts and buttons are still compared): ${mostly.map((s) => `${s.name} (${s.pixels})`).join(', ')}.`] : []),
      ...(unstable.length ? [`${unstable.length} screen${unstable.length === 1 ? ' was' : 's were'} reached by only one of the two runs of the same build (${unstable.map((s) => s.name).join(', ')}): the crawl takes another way now and then there. Not learned; a higher limit, or --prefer for the way to it, makes it steady.`] : []),
      'Learned for the baseline only: a new baseline starts without it. Learning again with one more run adds to it.',
      // what the comparison says first (a crash on launch, only the start screen, not reached) stays
      ...r.next.filter((n) => /^The app crashed|^Only the start screen|not reached by one of the runs/.test(n)),
    ];
    return r;
  }
  const report = pair?.report || buildReport({ store, baseId: baseline, headId: atlas.meta.id, cfg });
  return summarize(report, store);
}

// A dry run (CLI --dry-run, MCP dryRun): the start screen only, nothing tapped (a login is filled
// in, it is not a tap of the app's buttons). What a check would tap there, and what it leaves alone:
// in test mode what would change data (money, orders, approvals, new entries …), always what is on
// the blocklist (a card lock, a cancellation …). For a first look at an app before a real run.
export function dryRunResult(atlas) {
  const s = atlas.screens[0];
  if (atlas.meta.status !== 'done' || !s) return { verdict: 'error', app: atlas.meta.app, error: atlas.meta.error || 'the start screen was not read' };
  const label = (a) => a.label || a.id || a.type;
  return {
    verdict: 'dry-run',
    app: atlas.meta.app,
    mode: atlas.meta.limits?.mode || 'test',
    screen: s.name,
    wouldTap: s.actions.map(label),
    leftAlone: { testMode: s.left || [], blocklist: s.blocked || [] },
    next: [
      `On "${s.name}" a check would tap ${s.actions.length} button${s.actions.length === 1 ? '' : 's'} and leave ${(s.left || []).length + (s.blocked || []).length} alone. Nothing was tapped and nothing is kept: this was only a look.`,
      'A button that must never be tapped: --block "<word>" (crawl.blocklist, any mode). A run that may change data: --explore (blocklist still applies).',
    ],
  };
}

// The limits of the app's baseline run: a check with smaller ones would miss its screens.
export function baselineLimits(store, app) {
  const id = store.baselineFor(app);
  if (!id) return null;
  try {
    return store.readRun(id).meta.limits || null;
  } catch {
    return null;
  }
}

// A screenshot made small for a model: at most `width` pixels wide (box filter), as PNG bytes.
export function thumbnail(file, width = 360) {
  const src = PNG.sync.read(fs.readFileSync(file));
  const f = Math.max(1, Math.ceil(src.width / width));
  if (f === 1) return fs.readFileSync(file);
  const w = Math.floor(src.width / f);
  const h = Math.floor(src.height / f);
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sum = [0, 0, 0, 0];
      for (let dy = 0; dy < f; dy++) {
        for (let dx = 0; dx < f; dx++) {
          const i = ((y * f + dy) * src.width + x * f + dx) * 4;
          for (let k = 0; k < 4; k++) sum[k] += src.data[i + k];
        }
      }
      const o = (y * w + x) * 4;
      for (let k = 0; k < 4; k++) out.data[o + k] = Math.round(sum[k] / (f * f));
    }
  }
  return PNG.sync.write(out);
}
