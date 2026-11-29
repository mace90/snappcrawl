import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULTS } from '../src/config.js';
import { crawl, writes } from '../src/crawler.js';
import { Store } from '../src/store.js';
import { FakeApp } from './fake-app.js';

const run = async (app, crawlOpts = {}) => {
  const cfg = structuredClone(DEFAULTS);
  cfg.app.bundleId = 'com.pulse.app';
  Object.assign(cfg.auth, { username: app.user, password: app.pass, mfa: 'totp', totpSecret: app.secret });
  Object.assign(cfg.crawl, { settleMs: 0, launchMs: 0 }, crawlOpts);
  const logs = [];
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure();
  const atlas = await crawl({ driver: app, cfg, store, io: { log: (l, m) => logs.push(m), ask: async () => '' } });
  return { atlas, logs };
};

test('mode: what would change data, as whole words and symbols', () => {
  const yes = ['Neue Erinnerung für Heute', 'Neuer Eintrag', 'Sprache hinzufügen …', 'Add to cart', 'Senden', 'Teilen', 'Siri- und Diktierverlauf löschen', 'Ausgeblendete Vorschläge zurücksetzen', 'Speichern', 'New Message', '\uFFFCHinzufügen', 'plus', 'square.and.pencil', 'trash', '+'];
  const no = ['Neuigkeiten', 'News', 'Adresse', 'Einstellungen', 'Sprache', 'Details', 'Allgemein', 'Datenschutz & Sicherheit', 'Sendungen', 'circle.dotted', 'Teilnehmer', 'Löschfristen'];
  for (const l of yes) assert.ok(writes({ label: l }), l);
  for (const l of no) assert.ok(!writes({ label: l }), l);
  assert.ok(writes({ label: '', id: 'plus.circle.fill' }), 'by its symbol id');
});

test('mode: a test (the default) taps nothing that creates something; explore does', async () => {
  const app = new FakeApp({ writer: true });
  const { atlas, logs } = await run(app);
  assert.equal(atlas.meta.status, 'done');
  assert.equal(app.entries, 0, 'nothing created');
  assert.equal(atlas.meta.limits.mode, 'test');
  const home = atlas.screens.find((s) => s.left);
  assert.deepEqual(home.left, ['Neuer Eintrag', 'plus']);
  assert.ok(logs.some((m) => m === 'test mode · not tapped, would change data: "Neuer Eintrag", "plus"'), logs.join('\n'));

  const free = new FakeApp({ writer: true });
  const r = await run(free, { mode: 'explore' });
  assert.ok(free.entries >= 2, 'explore taps them');
  assert.equal(r.atlas.meta.limits.mode, 'explore');
});
