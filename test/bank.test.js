import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { dryRunResult } from '../src/check.js';
import { DEFAULTS } from '../src/config.js';
import { crawl, writes } from '../src/crawler.js';
import { buildReport } from '../src/diff.js';
import { Store } from '../src/store.js';
import { summarize } from '../src/summary.js';
import { FakeApp } from './fake-app.js';

const setup = (app, crawl = {}) => {
  const cfg = structuredClone(DEFAULTS);
  cfg.app.bundleId = 'com.pulse.app';
  Object.assign(cfg.auth, { username: app.user, password: app.pass, mfa: 'totp', totpSecret: app.secret });
  Object.assign(cfg.crawl, { settleMs: 0, launchMs: 0 }, crawl);
  return cfg;
};
const newStore = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure();
const run = (store, app, opts) => crawl({ driver: app, cfg: setup(app, opts), store, io: { log: () => {}, ask: async () => '' } });

test('bank: test mode leaves money, approvals and orders alone, lists are still opened', () => {
  for (const l of ['Überweisen', 'Neue Überweisung', 'Freigeben', 'Freigabe erteilen', 'Bestätigen', 'Jetzt kaufen', 'Verkaufen', 'Order aufgeben', 'Sparplan anlegen', 'Kredit beantragen', 'Depot eröffnen', 'Jetzt zahlen', 'Pay', 'Transfer money', 'Approve']) assert.ok(writes({ label: l }), l);
  for (const l of ['Überweisungen', 'Freigaben', 'Umsätze', 'Konto', 'Ordner', 'Zahlungen', 'Depot', 'Kauf-Historie', 'Einstellungen']) assert.ok(!writes({ label: l }), l);
});

test('bank: the blocklist holds what leaves a test account unusable, in any mode', async () => {
  for (const w of ['sperren', 'kündigen', 'widerrufen', 'close account']) assert.ok(DEFAULTS.crawl.blocklist.includes(w), w);
  const test = new FakeApp({ bank: true });
  await run(newStore(), test);
  assert.deepEqual(test.done, [], 'test mode: nothing done to the account');
  const explore = new FakeApp({ bank: true });
  const atlas = await run(newStore(), explore, { mode: 'explore' });
  assert.ok(!explore.done.includes('Karte sperren'), 'never, also when exploring');
  assert.ok(explore.done.includes('Überweisen'), 'explore may transfer (test data)');
  assert.ok(atlas.screens.some((s) => s.name === 'Mitteilungen'), 'Umsätze was opened');
});

test('bank: the result lists what was left alone, with the screen', async () => {
  const store = newStore();
  const base = await run(store, new FakeApp({ bank: true }));
  const head = await run(store, new FakeApp({ bank: true }));
  const r = summarize(buildReport({ store, baseId: base.meta.id, headId: head.meta.id, cfg: setup(new FakeApp()) }), store);
  assert.deepEqual(r.leftAlone.testMode.filter((x) => x.screen === 'Überweisungen').map((x) => x.label), ['Überweisen', 'Freigeben']);
  assert.deepEqual(r.leftAlone.blocklist, [{ label: 'Karte sperren', screen: 'Überweisungen' }, { label: 'Abmelden', screen: 'Einstellungen' }]);
});

test('bank: a dry run reads the start screen, taps nothing, says what it would do', async () => {
  const app = new FakeApp({ bank: true });
  const atlas = await run(newStore(), app, { maxDepth: 0, maxScreens: 1, follow: false });
  const r = dryRunResult(atlas);
  assert.equal(r.verdict, 'dry-run');
  assert.deepEqual(r.wouldTap, ['Los geht’s']);
  assert.equal(app.taps.length, 0, JSON.stringify(app.taps));
  assert.match(r.next[0], /^On "Pulse" a check would tap 1 button and leave 0 alone\. Nothing was tapped/);
});
