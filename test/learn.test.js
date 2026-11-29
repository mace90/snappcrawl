import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkResult } from '../src/check.js';
import { DEFAULTS } from '../src/config.js';
import { crawl } from '../src/crawler.js';
import { buildReport } from '../src/diff.js';
import { learnVolatile, learnedOf } from '../src/learn.js';
import { Store } from '../src/store.js';
import { summarize } from '../src/summary.js';
import { calmHints, calmTexts, coverage, mergeAreas } from '../src/volatile.js';
import { FakeApp } from './fake-app.js';

const setup = (app) => {
  const cfg = structuredClone(DEFAULTS);
  cfg.app.bundleId = 'com.pulse.app';
  Object.assign(cfg.auth, { username: app.user, password: app.pass, mfa: 'totp', totpSecret: app.secret });
  Object.assign(cfg.crawl, { settleMs: 0, launchMs: 0 });
  return cfg;
};
const run = async (store, app) => (await crawl({ driver: app, cfg: setup(app), store, io: { log: () => {}, ask: async () => '' } }));
const newStore = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure();
const home = (r) => r.screens.find((s) => s.path.length && s.texts?.some((t) => t.startsWith('SO ·'))) || r.screens.find((s) => s.name === 'Home');
const compare = (store, base, head) => summarize(buildReport({ store, baseId: base.meta.id, headId: head.meta.id, cfg: setup(new FakeApp()) }), store);

test('learn: a clock learned from two runs of the same build is no change at another time of day', async () => {
  const store = newStore();
  const base = await run(store, new FakeApp({ clock: 1 }));
  store.setBaseline(base.meta.id);
  const s = base.screens.find((x) => x.texts.some((t) => t.startsWith('SO ·')));
  assert.ok(s, 'home shows the clock');
  assert.deepEqual(s.textAt[s.texts.indexOf('SO · 19:57 · GOLDEN')], [20, 770, 300, 30]);

  // without learning: the clock is a change
  const later = await run(store, new FakeApp({ clock: 3 }));
  const before = compare(store, base, later);
  assert.equal(before.verdict, 'changes');
  assert.ok(before.screens.some((x) => x.texts?.added.includes('SO · 23:40 · NIGHT')));

  // learning: a second run of the same build, an hour later
  const second = await run(store, new FakeApp({ clock: 2 }));
  const { learned, unstable, report } = learnVolatile({ store, baseId: base.meta.id, headId: second.meta.id, cfg: setup(new FakeApp()) });
  assert.deepEqual(unstable, []);
  assert.equal(summarize(report, store).verdict, 'passed', 'the learning run itself passes now');
  const l = learned.screens.find((x) => x.id === s.id);
  assert.ok(l && l.now && l.areas >= 1 && l.texts >= 1, JSON.stringify(learned));
  assert.ok(!l.mostly);
  const vol = store.readVolatile(base.meta.id);
  assert.deepEqual(vol.from, [second.meta.id]);

  // the same run later in the day: passed, with the learned areas named
  const after = compare(store, base, later);
  assert.equal(after.verdict, 'passed', JSON.stringify(after.screens));
  const r = buildReport({ store, baseId: base.meta.id, headId: later.meta.id, cfg: setup(new FakeApp()) });
  assert.ok(r.screens.find((x) => x.baseScreen === s.id).learned.length >= 1);

  // forgotten: the clock counts again
  store.writeVolatile(base.meta.id, null);
  assert.equal(compare(store, base, later).verdict, 'changes');
});

test('learn: a real change next to a learned clock is still found', async () => {
  const store = newStore();
  const base = await run(store, new FakeApp({ clock: 1 }));
  const second = await run(store, new FakeApp({ clock: 2 }));
  learnVolatile({ store, baseId: base.meta.id, headId: second.meta.id, cfg: setup(new FakeApp()) });
  const changed = await run(store, new FakeApp({ clock: 3, extra: true })); // a new button "Aktuell" on home
  const r = compare(store, base, changed);
  assert.equal(r.verdict, 'changes');
  const h = r.screens.find((x) => x.texts?.added.includes('Aktuell'));
  assert.ok(h, JSON.stringify(r.screens));
  assert.ok(!h.texts.added.some((t) => t.startsWith('SO ·')), 'the clock is not part of it');
});

test('learn: check with learn makes the baseline first, then learns from the next run', async () => {
  const store = newStore();
  const cfg = setup(new FakeApp());
  const first = checkResult({ atlas: await run(store, new FakeApp({ clock: 1 })), store, cfg, learn: true });
  assert.equal(first.verdict, 'baseline');
  assert.ok(!first.next.some((n) => /--learn/.test(n)), 'no hint to learn while learning');
  const second = checkResult({ atlas: await run(store, new FakeApp({ clock: 2 })), store, cfg, learn: true });
  assert.equal(second.verdict, 'passed');
  assert.equal(second.learned.baseline, first.run);
  assert.ok(second.learned.screens.some((s) => s.now));
  assert.match(second.next[0], /^Learned what changes by itself on 1 screen/);
  // a plain check afterwards passes
  const third = checkResult({ atlas: await run(store, new FakeApp({ clock: 4 })), store, cfg });
  assert.equal(third.verdict, 'passed', JSON.stringify(third.screens));
  // learning again adds the next run
  learnVolatile({ store, baseId: first.run, headId: third.head.run, cfg });
  assert.equal(store.readVolatile(first.run).from.length, 2);
  assert.equal(learnedOf(store.readVolatile(first.run), store.readRun(first.run)).from.length, 2);
});

test('learn: a plain first check says how to learn', async () => {
  const store = newStore();
  const r = checkResult({ atlas: await run(store, new FakeApp()), store, cfg: setup(new FakeApp()) });
  assert.ok(r.next.some((n) => /learn/.test(n)));
});

test('learn: two runs that look the same learn nothing', async () => {
  const store = newStore();
  const base = await run(store, new FakeApp());
  const second = await run(store, new FakeApp());
  const { learned } = learnVolatile({ store, baseId: base.meta.id, headId: second.meta.id, cfg: setup(new FakeApp()) });
  assert.deepEqual(learned.screens, []);
  assert.throws(() => learnVolatile({ store, baseId: base.meta.id, headId: base.meta.id, cfg: setup(new FakeApp()) }), /second run/);
});

test('volatile: areas merge, texts and buttons that change by themselves are left out', () => {
  assert.deepEqual(mergeAreas([{ x: 0, y: 0, w: 10, h: 10 }, { x: 8, y: 8, w: 10, h: 10 }, { x: 50, y: 50, w: 5, h: 5 }]), [{ x: 0, y: 0, w: 18, h: 18 }, { x: 50, y: 50, w: 5, h: 5 }]);
  assert.equal(coverage([{ x: 0, y: 0, w: 100, h: 50 }], 100, 100), 0.5);
  const v = { textAreas: [{ x: 0, y: 760, w: 400, h: 50 }], texts: ['Heute # Uhr'], buttons: ['Start'] };
  const now = { texts: ['NIGHT', 'Neu', 'Heute 9:30 Uhr'], textAt: [[20, 770, 300, 30], [20, 200, 100, 30]] };
  const before = { texts: ['GOLDEN', 'Heute 8:15 Uhr'] }; // a run before texts had places: only the learned words count
  assert.deepEqual(calmTexts({ added: ['NIGHT', 'Neu', 'Heute 9:30 Uhr'], removed: ['GOLDEN', 'Heute 8:15 Uhr'] }, v, now, before), { added: ['Neu'], removed: ['GOLDEN'] });
  assert.equal(calmTexts({ added: ['NIGHT'], removed: [] }, v, now, before), null);
  assert.deepEqual(calmHints({ renamed: [{ from: 'Start', to: 'Stop' }], moved: [{ label: 'Weiter' }], removed: [] }, v), { renamed: [], moved: [{ label: 'Weiter' }], removed: [] });
});

test('learn: a crash on launch in the learning run is still said', async () => {
  const store = newStore();
  const cfg = setup(new FakeApp());
  checkResult({ atlas: await run(store, new FakeApp({ clock: 1 })), store, cfg, learn: true });
  const atlas = await crawl({ driver: new FakeApp({ clock: 2, crashOnLaunch: [1] }), cfg: { ...cfg, crawl: { ...cfg.crawl, launchMs: 1, launchTimeoutMs: 50 } }, store, io: { log: () => {}, ask: async () => '' } });
  const r = checkResult({ atlas, store, cfg, learn: true });
  assert.equal(r.verdict, 'broken');
  assert.ok(r.next.some((n) => /^The app crashed once while starting/.test(n)), r.next.join('\n'));
});
