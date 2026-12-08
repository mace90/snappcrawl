import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULTS } from '../src/config.js';
import { crawl, nameOf } from '../src/crawler.js';
import { buildReport } from '../src/diff.js';
import { Store } from '../src/store.js';
import { FakeApp } from './fake-app.js';
import { TabApp } from './fake-tabs.js';

// From a real run of a banking app on an iPhone: 49 screens in 47 minutes, 50 restarts (each
// with the PIN), because the crawl did not find its way back.
const run = async (app, bundleId = 'com.pulse.app', crawlCfg = {}, store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure()) => {
  let launches = 0;
  const launch = app.launch.bind(app);
  app.launch = async (...a) => (launches++, launch(...a));
  const cfg = structuredClone(DEFAULTS);
  cfg.app.bundleId = bundleId;
  Object.assign(cfg.auth, { username: app.user, password: app.pass, mfa: 'totp', totpSecret: app.secret });
  Object.assign(cfg.crawl, { settleMs: 0, launchMs: 0 }, crawlCfg);
  const logs = [];
  const atlas = await crawl({ driver: app, cfg, store, io: { log: (l, m) => logs.push(m), ask: async () => '' } });
  return { atlas, logs, launches, store };
};

test('back: an iPhone back button, labelled with the screen before and named BackButton, is used', async () => {
  const plain = await run(new FakeApp());
  const app = new FakeApp({ iosBack: true });
  const ios = await run(app);
  assert.equal(ios.atlas.meta.status, 'done');
  assert.deepEqual(ios.atlas.screens.map((s) => s.name), plain.atlas.screens.map((s) => s.name));
  assert.ok(ios.launches <= plain.launches, `${ios.launches} launches, ${plain.launches} with a "Back" button (12 before)`);
  assert.ok(!app.taps.includes('Hallo, Lena'), 'the back button is not tapped as a button of its own');
});

test('back: to a tab’s screen through its tab, not a restart', async () => {
  const { atlas, logs, launches } = await run(new TabApp(), 'com.tabs.app');
  assert.equal(atlas.meta.status, 'done');
  assert.ok(logs.some((m) => /^back to s000 through the tab "Start"$/.test(m)));
  assert.ok(launches <= 2, `${launches} launches (6 before)`);
});

test('lists: entries that open the same kind of screen, only the first two', async () => {
  const app = new FakeApp({ items: 6 });
  const { atlas, logs } = await run(app);
  assert.equal(atlas.meta.status, 'done');
  // Ganzkörper and Rücken open a workout: the six entries after them would only open it again
  assert.deepEqual(app.taps.filter((t) => /^Workout [A-Z]/.test(t)), []);
  assert.ok(logs.some((m) => /^list on s\d+: 2 entries opened the same kind of screen \("Workout"\) · 6 more left out/.test(m)));
  const all = new FakeApp({ items: 6 });
  await run(all, 'com.pulse.app', { maxSameItems: 0 });
  assert.equal(all.taps.filter((t) => /^Workout [A-Z]/.test(t)).length, 6, 'maxSameItems 0: every entry');
});

test('lists: a baseline that opened every entry, compared with a run that opened two: nothing missing', async () => {
  const base = await run(new FakeApp({ items: 3 }), 'com.pulse.app', { maxSameItems: 0 });
  base.store.setBaseline(base.atlas.meta.id);
  const head = await run(new FakeApp({ items: 3 }), 'com.pulse.app', {}, base.store);
  const report = buildReport({ store: base.store, baseId: base.atlas.meta.id, headId: head.atlas.meta.id, cfg: structuredClone(DEFAULTS) });
  assert.deepEqual(report.screens.filter((s) => s.reason === 'unreachable' || s.notReached).map((s) => s.name), []);
});

test('the system keyboard is not the app: its keys and dictation are never tapped', async () => {
  const app = new FakeApp({ keyboard: true });
  const { atlas } = await run(app);
  assert.equal(atlas.meta.status, 'done');
  assert.deepEqual(app.taps.filter((t) => /^(q|Next keyboard|Dictate)$/.test(t)), []);
});

test('an app that does not start again in the middle of a run: the run keeps what it has', async () => {
  const { atlas, logs } = await run(new FakeApp({ stuckFrom: 4 }), 'com.pulse.app', { launchMs: 1, launchTimeoutMs: 300 });
  assert.equal(atlas.meta.status, 'done');
  assert.equal(atlas.meta.stopped, 'launch');
  assert.ok(atlas.screens.filter((s) => !s.crash).length >= 4);
  assert.ok(logs.some((m) => /did not come to the front .* the run ends here with the \d+ screens it has/.test(m)));
});

test('screen names: no identifiers or class names from code', () => {
  const size = { w: 393, h: 852 };
  const bar = (label, id = '') => ({ type: 'NavigationBar', label, id, x: 0, y: 50, w: 393, h: 44, enabled: true, value: '' });
  const title = { type: 'StaticText', label: 'Umsätze', id: '', x: 20, y: 110, w: 200, h: 34, enabled: true, value: '' };
  assert.equal(nameOf([bar('AGREEMENTS_ACCESSIBILITY_IDENTIFIER'), title], size), 'Umsätze');
  assert.equal(nameOf([bar('_TtGC7SwiftUI19UIHostingControllerVS_7AnyView_'), title], size), 'Umsätze');
  assert.equal(nameOf([bar('', 'overview.screen'), title], size), 'Umsätze');
  assert.equal(nameOf([bar('Insight'), title], size), 'Insight');
  assert.equal(nameOf([bar('ACCOUNT_SCREEN', 'Girokonto'), title], size), 'Girokonto');
});
