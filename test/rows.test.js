import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULTS } from '../src/config.js';
import { crawl, textRows } from '../src/crawler.js';
import { Store } from '../src/store.js';
import { FakeApp } from './fake-app.js';

const size = { w: 402, h: 874 };
const t = (label, x, y, w, h) => ({ type: 'StaticText', label, value: '', id: '', enabled: true, x, y, w, h });

test('rows: plain text rows of a list (iOS 26 Contacts) count, footers and paragraphs do not', () => {
  // as read from Contacts: a row per contact, 384 × 60 at x 2
  const els = [t('John Appleseed', 2, 154, 384, 60), t('Kate Bell', 2, 252, 384, 60), t('Anna Haro', 2, 350, 384, 60),
    // a Settings footer: narrower, at x 20, tall and long
    t('Die Spracheingaben werden auf dem iPhone verarbeitet, es werden aber Transkripte deiner Anfragen an Apple gesendet.', 20, 707, 362, 80),
    // a title and a single full-width line: no list
    t('Kontakte', 165, 74, 71, 21), t('Allein', 2, 700, 384, 30)];
  assert.deepEqual([...textRows(els, size)].map((e) => e.label), ['John Appleseed', 'Kate Bell', 'Anna Haro']);
  assert.equal(textRows([t('Nur einer', 2, 154, 384, 60)], size).size, 0, 'one row alone is no list');
});

test('rows: a list of plain text rows is crawled like cells', async () => {
  const app = new FakeApp({ long: 4, textList: true });
  const cfg = structuredClone(DEFAULTS);
  cfg.app.bundleId = 'com.pulse.app';
  Object.assign(cfg.auth, { username: app.user, password: app.pass, mfa: 'totp', totpSecret: app.secret });
  Object.assign(cfg.crawl, { settleMs: 0, launchMs: 0 });
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure();
  const atlas = await crawl({ driver: app, cfg, store, io: { log: () => {}, ask: async () => '' } });
  const list = atlas.screens.find((s) => s.name === 'Alle Übungen');
  assert.deepEqual(list.actions.map((a) => [a.label, a.tier]).filter(([l]) => l.startsWith('Übung')), [['Übung A', 'item'], ['Übung B', 'item'], ['Übung C', 'item'], ['Übung D', 'item']]);
  assert.ok(app.taps.includes('Übung A'), 'tapped');
  assert.ok(atlas.edges.some((e) => e.from === list.id && e.action.label === 'Übung A'), 'and leads somewhere');
});
