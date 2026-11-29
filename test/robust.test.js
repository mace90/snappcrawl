import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULTS } from '../src/config.js';
import { crawl } from '../src/crawler.js';
import { buildReport } from '../src/diff.js';
import { Store } from '../src/store.js';
import { summarize } from '../src/summary.js';
import { FakeApp } from './fake-app.js';

const setup = (app, crawlOpts = {}) => {
  const cfg = structuredClone(DEFAULTS);
  cfg.app.bundleId = 'com.pulse.app';
  Object.assign(cfg.auth, { username: app.user, password: app.pass, mfa: 'totp', totpSecret: app.secret });
  Object.assign(cfg.crawl, { settleMs: 0, launchMs: 0 }, crawlOpts);
  return cfg;
};
const run = async (store, app, crawlOpts = {}) => {
  const logs = [];
  const atlas = await crawl({ driver: app, cfg: setup(app, crawlOpts), store, io: { log: (l, m) => logs.push(`${l} ${m}`), ask: async () => '' } });
  return { atlas, logs };
};
const newStore = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure();

test('robust: a crash while the app starts is noted with its report and the app started again', async () => {
  const store = newStore();
  // launch 3 is a relaunch in the middle of the crawl
  const app = new FakeApp({ crashOnLaunch: [3] });
  const { atlas, logs } = await run(store, app, { launchMs: 1, launchTimeoutMs: 50 });
  assert.equal(atlas.meta.status, 'done', logs.join('\n'));
  assert.equal(atlas.meta.launchCrashes.length, 1);
  const x = atlas.meta.launchCrashes[0];
  assert.equal(x.reason, 'EXC_BAD_ACCESS SIGSEGV');
  assert.equal(x.report, '/tmp/Pulse-crash.ips');
  assert.match(x.after, /^".+" on s\d+$/);
  assert.ok(logs.some((m) => /^ERROR app\.crash on launch \(after tap ".+" on s\d+\) · EXC_BAD_ACCESS SIGSEGV in SwiftData · \/tmp\/Pulse-crash\.ips · starting it again \(2\/3\)$/.test(m)), logs.join('\n'));
  assert.ok(logs.some((m) => /crawl\.done .* · 1 on launch · run/.test(m)));

  // compared with a clean run: broken, with the crash report for an agent
  const clean = await run(store, new FakeApp(), { launchMs: 1, launchTimeoutMs: 50 });
  const r = summarize(buildReport({ store, baseId: clean.atlas.meta.id, headId: atlas.meta.id, cfg: setup(app) }), store);
  assert.equal(r.verdict, 'broken');
  assert.equal(r.launchCrashes[0].report, '/tmp/Pulse-crash.ips');
  assert.match(r.next[0], /crashed once while starting/);
});

test('robust: three crashed starts in a row end the run', async () => {
  const { atlas } = await run(newStore(), new FakeApp({ crashOnLaunch: [1, 2, 3] }), { launchMs: 1, launchTimeoutMs: 50 });
  assert.equal(atlas.meta.status, 'failed');
  assert.match(atlas.meta.error, /did not come to the front/);
  assert.equal(atlas.meta.launchCrashes.length, 2);
});

test('robust: screens one run did not get to are "not reached", not new or broken', async () => {
  const store = newStore();
  const full = await run(store, new FakeApp());
  const short = await run(store, new FakeApp(), { maxScreens: 3, follow: false });
  assert.equal(short.atlas.meta.stopped, 'screens');
  // the short run as the baseline: what the full run has beyond it was not reached by the baseline
  const a = buildReport({ store, baseId: short.atlas.meta.id, headId: full.atlas.meta.id, cfg: setup(new FakeApp()) });
  assert.equal(a.summary.new, 0, JSON.stringify(a.screens.map((s) => [s.name, s.status, s.reason])));
  assert.ok(a.summary.notReached > 0);
  assert.ok(a.screens.filter((s) => s.notReached).every((s) => /^not reached by the baseline \(its screen limit\)$/.test(s.reason)));
  const sa = summarize(a, store);
  // no change to review; only the fake app's crash (beyond the short run's reach) is broken
  assert.ok(sa.screens.every((s) => s.status !== 'new' && s.status !== 'changed'), JSON.stringify(sa.screens));
  assert.ok(sa.screens.filter((s) => s.status === 'broken').every((s) => s.reason === 'crash'));
  assert.equal(sa.counts.notReached, a.summary.notReached);
  // the other way round: the head stopped early, the baseline's other screens are not reached
  const b = buildReport({ store, baseId: full.atlas.meta.id, headId: short.atlas.meta.id, cfg: setup(new FakeApp()) });
  assert.ok(b.screens.filter((s) => s.status === 'bad').every((s) => s.reason === 'crash'), 'none unreachable');
  assert.ok(b.summary.notReached > 0);
});

test('robust: nothing to tap on the start screen is said, not passed quietly', async () => {
  const store = newStore();
  const blank = () => Object.assign(new FakeApp(), { elements: async () => [{ type: 'Application', label: 'Pulse', x: 0, y: 0, w: 402, h: 874, enabled: true, value: '', id: '' }, { type: 'Image', label: 'iPodBodySilver', x: 0, y: 191, w: 402, h: 492, enabled: true, value: '', id: '' }] });
  const one = await run(store, blank());
  assert.equal(one.atlas.meta.nothingToTap, 'drawn');
  assert.ok(one.logs.some((m) => /^WARN nothing to tap on the start screen \(2 elements/.test(m)), one.logs.join('\n'));
  const two = await run(store, blank());
  const r = summarize(buildReport({ store, baseId: one.atlas.meta.id, headId: two.atlas.meta.id, cfg: setup(new FakeApp()) }), store);
  assert.equal(r.coverage, 'start screen only: nothing on it the crawler could tap');
  assert.match(r.next[0], /^Only the start screen was checked/);
});

test('robust: an app that opens on an inner screen (only a way back) is told apart from drawn controls', async () => {
  const store = newStore();
  const inner = () => Object.assign(new FakeApp(), { elements: async () => [{ type: 'Application', label: 'Pulse', x: 0, y: 0, w: 402, h: 874, enabled: true, value: '', id: '' }, { type: 'Button', label: 'Zurück', x: 16, y: 62, w: 44, h: 44, enabled: true, value: '', id: 'BackButton', back: true }, { type: 'StaticText', label: '1. Advent', x: 20, y: 120, w: 300, h: 30, enabled: true, value: '', id: '' }] });
  const one = await run(store, inner());
  assert.equal(one.atlas.meta.nothingToTap, 'inner');
  assert.ok(one.logs.some((m) => /^WARN the app opened on an inner screen \(".+", only a way back\)/.test(m)), one.logs.join('\n'));
  const two = await run(store, inner());
  const r = summarize(buildReport({ store, baseId: one.atlas.meta.id, headId: two.atlas.meta.id, cfg: setup(new FakeApp()) }), store);
  assert.equal(r.coverage, 'start screen only: the app opened on an inner screen it remembered');
});

test('robust: a launch command that fails (a busy simulator) is tried again', async () => {
  const { atlas, logs } = await run(newStore(), new FakeApp({ launchFails: [1] }), { launchMs: 1, launchTimeoutMs: 50 });
  assert.equal(atlas.meta.status, 'done', logs.join('\n'));
  assert.ok(logs.some((m) => /^WARN app\.launch failed · .*Command failed · trying again \(2\/3\)$/.test(m)), logs.join('\n'));
  assert.equal(atlas.meta.launchCrashes.length, 0, 'not a crash');
});

test('robust: following the baseline, a button that comes late is waited for, not taken as gone', async () => {
  const store = newStore();
  const base = await run(store, new FakeApp());
  store.setBaseline(base.atlas.meta.id);
  const app = new FakeApp({ late: 4 });
  const late = await run(store, app);
  const home = late.atlas.screens.find((s) => s.name === 'Hallo, Lena');
  assert.ok(home.actions.some((a) => a.label === 'Profil'), 'Profil kept on the start screen');
  const r = buildReport({ store, baseId: base.atlas.meta.id, headId: late.atlas.meta.id, cfg: setup(app) });
  assert.equal(r.screens.filter((s) => s.reason === 'unreachable').length, 0, JSON.stringify(r.screens.map((s) => [s.name, s.status, s.reason])));
});
