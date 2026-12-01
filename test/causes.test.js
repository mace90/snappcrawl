import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { causeOf, trustOf } from '../src/causes.js';
import { DEFAULTS } from '../src/config.js';
import { crawl } from '../src/crawler.js';
import { buildReport } from '../src/diff.js';
import { Store } from '../src/store.js';
import { summarize, summaryMarkdown } from '../src/summary.js';
import { FakeApp } from './fake-app.js';

const setup = (app) => {
  const cfg = structuredClone(DEFAULTS);
  cfg.app.bundleId = 'com.pulse.app';
  Object.assign(cfg.auth, { username: app.user, password: app.pass, mfa: 'totp', totpSecret: app.secret });
  Object.assign(cfg.crawl, { settleMs: 0, launchMs: 0 });
  return cfg;
};
const run = (store, app) => crawl({ driver: app, cfg: setup(app), store, io: { log: () => {}, ask: async () => '' } });
const newStore = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure();
const check = async (v2) => {
  const store = newStore();
  const base = await run(store, new FakeApp());
  const head = await run(store, v2);
  return summarize(buildReport({ store, baseId: base.meta.id, headId: head.meta.id, cfg: setup(v2) }), store);
};
const by = (r, name) => r.screens.find((s) => s.name === name);

test('causes: a button that leads elsewhere is navigation, and what hung below it is gone', async () => {
  const r = await check(new FakeApp({ changes: { home: { Profil: { to: 'news' } } } }));
  const now = by(r, 'Neuigkeiten');
  assert.equal(now.cause.kind, 'navigation');
  assert.equal(now.cause.confidence, 'high');
  assert.equal(now.cause.why, '"Profil" opens "Neuigkeiten" now, "Profil" in the baseline.');
  const edit = by(r, 'Profil bearbeiten');
  assert.equal(edit.cause.kind, 'unreachable');
  assert.equal(edit.cause.confidence, 'high');
  assert.match(edit.cause.why, /^"Bearbeiten" is not on "Profil" any more \(that tap shows "Neuigkeiten" now\)/);
  const deeper = by(r, 'Mitteilungen');
  assert.match(deeper.cause.why, /opened from \("Einstellungen"\) is not in this run/);
  assert.equal(r.causes.navigation, 1);
});

test('causes: a renamed button is text first, with buttons as a second signal', async () => {
  const r = await check(new FakeApp({ changes: { home: { Profil: { label: 'Mein Profil' } } } }));
  const home = r.screens.find((s) => s.cause?.kind === 'text');
  assert.ok(home, JSON.stringify(r.screens));
  assert.deepEqual(home.cause.signals, ['text', 'buttons']);
  assert.match(home.cause.why, /new "Mein Profil"; gone "Profil"/);
  assert.equal(r.trust.level, 'high');
  assert.match(summaryMarkdown(r), /\| text \(high\)/);
});

test('causes: a new crash and a known one', async () => {
  const r = await check(new FakeApp({ changes: { workouts: { Rücken: { to: 'CRASH' } } } }));
  const crashes = r.screens.filter((s) => s.cause?.kind === 'crash');
  assert.equal(crashes.length, 1);
  assert.match(crashes[0].cause.why, /^The app crashed after tap "Rücken" on the way "Los geht’s" > "Workouts"\.$/);
  const known = r.screens.filter((s) => s.cause?.kind === 'known-crash');
  assert.ok(known.every((s) => s.known));
});

const entry = (o) => ({ id: 's1', name: 'Home', status: 'changed', path: ['Start'], ratio: 0.01, boxes: [[0, 300, 300, 90]], size: [1206, 2622], pt: [402, 874], ...o });

test('causes: pixels only, by size and place', () => {
  assert.equal(causeOf(entry({})).kind, 'visual');
  assert.match(causeOf(entry({})).why, /not learned for this screen/);
  assert.equal(causeOf(entry({ ratio: 0.0008, boxes: [[30, 30, 30, 30]] })).kind, 'noise-likely');
  // next to a learned area (points: the box is 0,100 · 100×30)
  const v = causeOf(entry({ learned: [{ x: 0, y: 120, w: 200, h: 40 }] }));
  assert.equal(v.kind, 'volatile-likely');
  assert.equal(v.confidence, 'low');
  // far from it: a real change
  assert.equal(causeOf(entry({ learned: [{ x: 0, y: 700, w: 200, h: 40 }] })).kind, 'visual');
  assert.equal(causeOf(entry({ grew: -120 })).kind, 'layout');
  assert.match(causeOf(entry({ grew: -120 })).why, /120 pt shorter/);
  assert.equal(causeOf(entry({ sizeMismatch: true })).kind, 'device');
  assert.equal(causeOf(entry({ status: 'same', ratio: 0, boxes: [] })), null);
});

test('causes: an unreachable screen whose tap was not made says little', () => {
  const s = { id: 'base-s3', name: 'Profil', status: 'bad', reason: 'unreachable', path: ['Profil'], via: { screen: 'Home', button: 'Profil' } };
  assert.equal(causeOf({ ...s, notTapped: true }).confidence, 'low');
  assert.match(causeOf({ ...s, leftOut: 'test mode', notTapped: true }).why, /left alone in this run \(test mode\)/);
  assert.equal(causeOf(s).confidence, 'medium');
});

test('trust: high, medium and low', () => {
  const report = (o = {}) => ({ screens: [], summary: { notReached: 0 }, learned: 0, ...o });
  assert.deepEqual(trustOf(report(), []), { level: 'high', reasons: [] });
  const t = trustOf(report({ summary: { notReached: 2 } }), [{ cause: { kind: 'visual', confidence: 'medium' } }]);
  assert.equal(t.level, 'medium');
  assert.equal(t.reasons.length, 2);
  assert.match(t.reasons[1], /check --learn/);
  assert.equal(trustOf(report({ learned: 3 }), [{ cause: { kind: 'visual', confidence: 'medium' } }]).level, 'high');
  assert.equal(trustOf(report({ headFailed: 'stopped' }), []).level, 'low');
  assert.equal(trustOf(report({ launchCrashes: { head: [{}] } }), []).level, 'low');
});

test('causes: a new screen where the baseline got elsewhere with the same tap', () => {
  const s = { id: 's9', name: 'Angebote', status: 'new', path: ['Shop'], via: { screen: 'Home', button: 'Shop' } };
  assert.equal(causeOf({ ...s, before: 'Laden' }).why, '"Shop" on "Home" opened "Laden" in the baseline and opens this screen now.');
  assert.equal(causeOf(s).kind, 'new-screen');
});

test('causes: an incomplete run makes nothing but a crash sure, a button without a label is named', () => {
  const gone = { id: 'base-s1', name: 'Kalender', status: 'bad', reason: 'unreachable', path: [''], via: { screen: 'Heute', button: '' }, gone: true };
  const c = causeOf(gone, { incomplete: 'only its start screen was checked' });
  assert.equal(c.confidence, 'low');
  assert.match(c.why, /^a button without a label is not on "Heute" any more.* But this run is incomplete \(only its start screen was checked\)/);
  assert.equal(causeOf({ id: 'x1', name: 'Crash', status: 'bad', reason: 'crash', path: ['Pro'] }, { incomplete: 'it ended early' }).confidence, 'high');
});
