import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import pngjs from 'pngjs';
import { DEFAULTS } from '../src/config.js';
import { crawl } from '../src/crawler.js';
import { buildReport } from '../src/diff.js';
import { contentBottom, floatingTop, mayScroll, shiftBetween, stitch, fixedOverlays } from '../src/scroll.js';
import { Store } from '../src/store.js';
import { FakeApp } from './fake-app.js';

const { PNG } = pngjs;
const el = (type, label, y, extra = {}) => ({ type, label, id: '', value: '', enabled: true, x: 0, y, w: 393, h: 44, ...extra });

test('scroll: shift measured on shared elements, the end of the content, bars left out', () => {
  const before = [el('Application', 'A', 0, { h: 852 }), el('Cell', 'Eins', 120), el('Cell', 'Zwei', 170), el('Cell', 'Drei', 800), el('Button', 'Start', 800, { tab: true })];
  const after = [el('Application', 'A', 0, { h: 852 }), el('Cell', 'Zwei', 30), el('Cell', 'Drei', 660), el('Cell', 'Vier', 710), el('Button', 'Start', 800, { tab: true })];
  assert.equal(shiftBetween(before, after), 140, 'median of Zwei and Drei; the tab does not count');
  assert.equal(shiftBetween(before, [el('Cell', 'Neu', 100)]), null);
  const size = { w: 393, h: 852 };
  assert.equal(contentBottom([el('Group', 'Tab-Leiste', 791, { bar: 'tab', h: 61 })], size), 791);
  assert.equal(contentBottom([], size), 818);
  assert.ok(mayScroll(before, size), 'Drei reaches the bottom');
  assert.ok(!mayScroll([el('Cell', 'Eins', 120)], size));
  assert.ok(mayScroll([el('Cell', 'Letzte', 770)], size), 'a row ending a few points above the bottom');
});

test('scroll: a search field floating over the bottom stays put while the list moves', () => {
  const size = { w: 402, h: 874 };
  const pill = el('SearchField', 'Suchen', 780, { h: 50 });
  const before = [el('Button', 'Bildschirmzeit', 762, { h: 52 }), el('Button', 'Kamera', 400, { h: 52 }), pill];
  const after = [el('Button', 'Bildschirmzeit', 412, { h: 52 }), el('Button', 'Kamera', 50, { h: 52 }), pill];
  assert.equal(floatingTop(before, after, size), 780);
  assert.equal(shiftBetween(before, after), 350, 'the field that did not move is no measure of the shift');
  assert.equal(floatingTop(before, before.map((e) => ({ ...e, y: e.y - 300 })), size), null);
});

test('scroll: pages joined into one tall picture: top of the first, what came up from below, the bottom bar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stitch-'));
  // a 10 × 400 content of rows with their own value, seen through a 10 × 100 window (bar 90–100)
  const page = (offset, file) => {
    const p = new PNG({ width: 10, height: 100 });
    for (let y = 0; y < 100; y++) for (let x = 0; x < 10; x++) p.data.set(y >= 90 ? [0, 0, 255, 255] : [y + offset, 0, 0, 255], (y * 10 + x) * 4);
    fs.writeFileSync(path.join(dir, file), PNG.sync.write(p));
    return { file: path.join(dir, file), offset };
  };
  const pages = [page(0, 'a.png'), page(60, 'b.png'), page(110, 'c.png')];
  const r = stitch(pages, { scale: 1, bottom: 90, out: path.join(dir, 'all.png'), edge: 0 });
  assert.deepEqual(r, { width: 10, height: 210 });
  const all = PNG.sync.read(fs.readFileSync(path.join(dir, 'all.png')));
  const red = (y) => all.data[(y * 10) * 4];
  assert.deepEqual([red(0), red(89), red(90), red(149), red(150), red(199)], [0, 89, 90, 149, 150, 199], 'continuous content');
  assert.equal(all.data[(205 * 10) * 4 + 2], 255, 'the bottom bar once, at the end (from the first page)');
  // a limit cuts the content at the same length, however far the swipes went
  const cut = stitch(pages, { scale: 1, bottom: 90, out: path.join(dir, 'cut.png'), limit: 170, edge: 0 });
  assert.deepEqual(cut, { width: 10, height: 180 }, '170 rows of content and the bar');
  const c = PNG.sync.read(fs.readFileSync(path.join(dir, 'cut.png')));
  assert.equal(c.data[(169 * 10) * 4], 169);
  // the blurred edge above the bar (10 rows here) is skipped, except at the end of the list
  const e = stitch(pages, { scale: 1, bottom: 90, out: path.join(dir, 'edge.png'), edge: 10, ended: true });
  assert.deepEqual(e, { width: 10, height: 210 }, 'the same length: the end comes from the last page');
  const ep = PNG.sync.read(fs.readFileSync(path.join(dir, 'edge.png')));
  assert.deepEqual([0, 79, 80, 139, 140, 199].map((y) => ep.data[(y * 10) * 4]), [0, 79, 80, 139, 140, 199], 'still continuous');
  // a floating index at x 8–10 shows only on the first page
  const o = stitch(pages, { scale: 1, bottom: 90, out: path.join(dir, 'ov.png'), edge: 0, overlays: [{ x: 8, y: 0, w: 2, h: 90 }] });
  assert.ok(o);
});

const run = async (store, app, crawlOpts = {}) => {
  const cfg = structuredClone(DEFAULTS);
  cfg.app.bundleId = 'com.pulse.app';
  Object.assign(cfg.auth, { username: app.user, password: app.pass, mfa: 'totp', totpSecret: app.secret });
  Object.assign(cfg.crawl, { settleMs: 0, launchMs: 0, scroll: true, maxScrollPages: 5 }, crawlOpts);
  const logs = [];
  const atlas = await crawl({ driver: app, cfg, store, io: { log: (l, m) => logs.push(m), ask: async () => '' } });
  return { atlas, logs };
};

test('scroll: a long list is crawled page by page; a row only below the fold is tapped; one tall picture', async () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure();
  const app = new FakeApp({ long: 20 });
  const { atlas, logs } = await run(store, app);
  assert.equal(atlas.meta.status, 'done');
  const list = atlas.screens.find((s) => s.name === 'Alle Übungen');
  assert.ok(list.pages?.length >= 1, 'pages below the first');
  assert.ok(list.actions.some((a) => a.label === 'Übung R' && a.page >= 1), 'an action from a page below');
  assert.ok(list.texts.includes('Übung T'), 'texts of every page');
  assert.ok(atlas.screens.some((s) => s.name === 'Geheim'), 'the screen behind row 18 (R) was reached');
  assert.ok(logs.some((m) => /screen\.new s\d+ "Alle Übungen" .* \d+ pages, \d+ pt/.test(m)));
  const pic = PNG.sync.read(fs.readFileSync(path.join(store.runDir(atlas.meta.id), list.screenshot)));
  assert.equal(pic.height, 120 + 20 * 50 + 34, 'the whole list in one picture: title, 20 rows, bottom');

  // without scroll: row 18 (R) is never seen
  const flat = await run(new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure(), new FakeApp({ long: 20 }), { scroll: false });
  assert.ok(!flat.atlas.screens.some((s) => s.name === 'Geheim'));

  // the same again: everything found, nothing changed; a row more: the list changed, in words too
  store.setBaseline(atlas.meta.id);
  const again = await run(store, new FakeApp({ long: 20 }));
  const same = buildReport({ store, baseId: atlas.meta.id, headId: again.atlas.meta.id, cfg: structuredClone(DEFAULTS) });
  assert.deepEqual([same.summary.new, same.summary.changed, same.summary.bad], [0, 0, 1], 'only the crash of the fake app');
  const longer = await run(store, new FakeApp({ long: 21 }));
  const r = buildReport({ store, baseId: atlas.meta.id, headId: longer.atlas.meta.id, cfg: structuredClone(DEFAULTS) });
  const s = r.screens.find((x) => x.name === 'Alle Übungen');
  assert.equal(s.status, 'changed');
  assert.deepEqual(s.texts.added, ['Übung U']);
});

test('scroll: a row further down that opens nothing leaves the list where it is · back to the top, no second list', async () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'snappcrawl-'))).ensure();
  const app = new FakeApp({ long: 20, dead: 'Übung S' });
  const { atlas } = await run(store, app);
  assert.equal(atlas.meta.status, 'done');
  assert.equal(atlas.screens.filter((s) => /^Alle Übungen/.test(s.name)).length, 1);
  assert.ok(atlas.screens.some((s) => s.name === 'Geheim'), 'row R after S still reached');
});

test('scroll: without a bar at the bottom, the end of the tall picture is plain, not rows of the first page again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stitch-'));
  const page = (offset, file) => {
    const p = new PNG({ width: 10, height: 100 });
    // the background at x 0, content (its row value) right of it
    for (let y = 0; y < 100; y++) for (let x = 0; x < 10; x++) p.data.set(x === 0 ? [7, 7, 7, 255] : [y + offset, 0, 0, 255], (y * 10 + x) * 4);
    fs.writeFileSync(path.join(dir, file), PNG.sync.write(p));
    return { file: path.join(dir, file), offset };
  };
  const pages = [page(0, 'a.png'), page(60, 'b.png')];
  stitch(pages, { scale: 1, bottom: 90, out: path.join(dir, 'p.png'), edge: 0, plainEnd: true });
  const all = PNG.sync.read(fs.readFileSync(path.join(dir, 'p.png')));
  for (let y = all.height - 10; y < all.height; y++) assert.equal(all.data[(y * 10 + 5) * 4], 7, `row ${y} is plain`);
  assert.equal(all.data[(149 * 10 + 5) * 4], 149, 'the content before it as it was');
});

test('dialog: an alert over another screen is compared alone, not the screen behind it', async () => {
  const { dialogOf } = await import('../src/crawler.js');
  const { comparePng } = await import('../src/diff.js');
  const size = { w: 402, h: 874 };
  const app = el('Application', 'Einstellungen', 0, { w: 402, h: 874 });
  const alert = [app, el('StaticText', 'Durch das Zurücksetzen …', 388, { x: 71, w: 260, h: 64 }), el('Button', 'Abbrechen', 472, { x: 57, w: 140, h: 48 }), el('Button', 'Zurücksetzen', 472, { x: 205, w: 140, h: 48 })];
  assert.deepEqual(dialogOf(alert, size), [{ x: 71, y: 394, w: 260, h: 51 }, { x: 92, y: 477, w: 70, h: 38 }, { x: 240, y: 477, w: 70, h: 38 }]);
  const back = el('Button', 'Zurück', 62, { x: 16, w: 44, h: 44, back: true });
  assert.equal(dialogOf([app, back, el('Button', 'Weiter', 400)], size), null, 'a screen of its own (with a back button)');
  assert.equal(dialogOf([app, el('Button', 'Start', 300, { h: 400 })], size), null, 'too large for a dialog');

  // two pictures that differ only outside the dialog
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-'));
  const pic = (file, shade) => {
    const p = new PNG({ width: 402, height: 874 });
    for (let y = 0; y < 874; y++) for (let x = 0; x < 402; x++) p.data.set(y >= 364 && y < 544 && x >= 33 && x < 369 ? [250, 250, 250, 255] : [shade, shade, shade, 255], (y * 402 + x) * 4);
    fs.writeFileSync(path.join(dir, file), PNG.sync.write(p));
    return path.join(dir, file);
  };
  const a = pic('a.png', 100);
  const b = pic('b.png', 160);
  assert.ok(comparePng(a, b, path.join(dir, 'd.png'), { points: 402 }).ratio > 0.5);
  assert.equal(comparePng(a, b, path.join(dir, 'd.png'), { points: 402, focus: dialogOf(alert, size) }).ratio, 0);
});

test('scroll: a section index that stays put is an overlay, a container behind the content is not', () => {
  const size = { w: 402, h: 874 };
  const index = { type: 'Other', label: 'Index', id: '', x: 380, y: 150, w: 20, h: 600 };
  const card = { type: 'Other', label: 'Kontaktkarte', id: '', x: 0, y: 0, w: 402, h: 874 };
  const row = (y) => ({ type: 'Cell', label: 'Mobil', id: '', x: 16, y, w: 370, h: 52 });
  const out = fixedOverlays([index, card, row(500)], [index, card, row(300)], size);
  assert.deepEqual(out, [{ x: 380, y: 150, w: 20, h: 600 }]);
});
