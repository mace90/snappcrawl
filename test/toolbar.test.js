import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IosSimulator } from '../src/drivers/ios-sim.js';

// what idb lists for iOS 26 Calendar, seconds after its start and right at it
const el = (type, label, x, y, w, h, extra = {}) => ({ type, AXLabel: label, frame: { x, y, width: w, height: h }, ...extra });
const collapsed = [el('Application', 'Kalender', 0, 0, 402, 874), el('Heading', 'Dienstag – 1. Dez. 2026', 16, 60, 300, 40), el('Group', 'Symbolleiste', 0, 788, 402, 86)];
const expanded = [...collapsed, el('Button', 'Heute', 33, 803, 69, 38), el('Button', '', 252, 803, 57, 38), el('Button', 'Eingang', 322, 803, 47, 38)];
const xctest = [el('Group', 'Symbolleiste', 0, 788, 402, 86), el('Button', 'Heute', 33, 803, 69, 38), el('Button', 'Kalender', 252, 803, 57, 38), el('Button', 'Eingang', 322, 803, 47, 38), el('Button', 'Kalender', 252, 803, 57, 38), el('Button', 'Woche', 10, 300, 60, 30)];

const driver = (trees) => {
  const d = new IosSimulator({ udid: 'x', bundleId: 'com.apple.mobilecal' });
  d.reads = 0;
  d.describe = async () => trees.shift();
  d.fast = async () => {
    d.reads++;
    return xctest;
  };
  return d;
};
const buttons = (els) => els.filter((e) => e.type === 'Button').map((e) => e.label);

test('toolbar: a bar listed without its buttons gets them from the automation tree', async () => {
  const d = driver([collapsed]);
  assert.deepEqual(buttons(await d.elements()), ['Heute', 'Kalender', 'Eingang']);
});

test('toolbar: a button without a label is named the same way, once, by its place', async () => {
  const d = driver([expanded, expanded, collapsed]);
  assert.deepEqual(buttons(await d.elements()), ['Heute', 'Kalender', 'Eingang']);
  assert.deepEqual(buttons(await d.elements()), ['Heute', 'Kalender', 'Eingang']);
  assert.equal(d.reads, 1, 'the name is kept, not read again');
  assert.deepEqual(buttons(await d.elements()), ['Heute', 'Kalender', 'Eingang'], 'collapsed later: the same buttons');
});

test('toolbar: a bar with labelled buttons is left alone', async () => {
  const full = [...collapsed, el('Button', 'Heute', 33, 803, 69, 38)];
  const d = driver([full]);
  assert.deepEqual(buttons(await d.elements()), ['Heute']);
  assert.equal(d.reads, 0);
});
