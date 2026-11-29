import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULTS } from '../src/config.js';
import { crawl } from '../src/crawler.js';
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

test('settings: a switch tapped and a choice made are set back; the app ends as it began', async () => {
  const app = new FakeApp({ prefs: true });
  const { atlas, logs } = await run(app);
  assert.equal(atlas.meta.status, 'done');
  assert.ok(app.taps.includes('Töne') && app.taps.includes('Pfund') && app.taps.includes('Stein') && app.taps.includes('Rot'), 'everything was still tapped');
  assert.equal(app.sound, true, 'the switch is on again');
  assert.equal(app.unit, 'Kilogramm', 'the choice (value field) is the old one again');
  assert.equal(app.color, 'Blau', 'the choice (value in the label) is the old one again');
  assert.deepEqual(atlas.screens.find((s) => s.name === 'Farbe').entry, { key: 'Farbe', value: 'Blau' });
  const unit = atlas.screens.find((s) => s.name === 'Einheit');
  assert.deepEqual(unit.entry, { key: 'Einheit', value: 'Kilogramm' });
  assert.ok(logs.some((m) => /switch "Töne" on s\d+ set back to on/.test(m)), logs.join('\n'));
  assert.ok(logs.some((m) => /changed "Einheit" to "(Pfund|Stein)" · choosing "Kilogramm" again/.test(m)));
  assert.ok(atlas.meta.settings.length >= 3 && atlas.meta.settings.every((x) => x.restored));
  assert.equal(atlas.screens.filter((s) => /^Einstellungen/.test(s.name)).length, 1, 'no second settings screen for a changed value');

  // off: the app is left as the taps made it
  const loose = new FakeApp({ prefs: true });
  await run(loose, { keepSettings: false });
  assert.ok(loose.unit !== 'Kilogramm' || loose.color !== 'Blau' || loose.sound !== true);
});

test('settings: a choice that opens a page about it, and a switch further down a long list, are set back', async () => {
  const app = new FakeApp({ prefs: true, long: 20 });
  const { atlas, logs } = await run(app, { scroll: true });
  assert.equal(atlas.meta.status, 'done');
  assert.ok(app.taps.includes('Stein') && app.taps.includes('Ton am Ende'), 'both were tapped');
  assert.ok(atlas.screens.some((s) => s.name === 'Stein'), 'the page about the choice is a screen of its own');
  assert.equal(app.unit, 'Kilogramm', 'the choice is the old one again, though the tap opened a page');
  assert.equal(app.endSound, true, 'the switch below the screen is on again');
  assert.ok(logs.some((m) => /switch "Ton am Ende" on s\d+ set back to on/.test(m)), logs.join('\n'));
  assert.ok(atlas.meta.settings.every((x) => x.restored), JSON.stringify(atlas.meta.settings));
});

// the picker comes a few reads after its tap: right away, or only when the next tap on the screen
// is due (3), which is what happened in Settings > Siri > "Meine Informationen"
test('settings: a picker of another process that comes late is closed, never tapped into blindly', async () => {
  for (const picker of [1, 2, 3]) {
    const app = new FakeApp({ prefs: true, picker });
    const { atlas, logs } = await run(app);
    assert.equal(atlas.meta.status, 'done');
    assert.ok(app.taps.includes('Meine Karte, Keine'));
    assert.equal(app.contact, null, `picker after ${picker} reads: no contact chosen\n${logs.join('\n')}`);
    assert.ok(!app.taps.includes('(picker)'));
    if (picker === 3) assert.ok(logs.some((m) => /"Meine Karte, Keine" on s\d+ opened a view the app does not list/.test(m)), logs.join('\n'));
  }
});
