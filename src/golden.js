// The golden simulator: prepared once, copied for every crawl (see src/drivers/ios-sim.js).
//   create  a golden simulator as a copy of one you have set up (or a new empty one of a model)
//   open    boot it to change it: install a build, go through the intro, decide permissions
//   close   shut it down again · copies can only be made of a shut down simulator
//   install put a build into it (boots it for that and shuts it down again)
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GOLDEN, isGolden, listSimulators, removeStaleCopies } from './drivers/ios-sim.js';

const exec = promisify(execFile);
const simctl = async (args, timeout = 240_000) => {
  try {
    return (await exec('xcrun', ['simctl', ...args], { timeout, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
  } catch (e) {
    throw new Error(`simctl ${args[0]} · ${String(e.stderr || e.message).trim().split('\n').pop()}`);
  }
};

export async function goldens() {
  return (await listSimulators()).filter(isGolden);
}

// The golden simulator a name or udid means; null when it names none.
export async function goldenOf(target = '') {
  if (!target || target === 'booted') return null;
  return (await goldens()).find((s) => s.udid === target || s.name === target) || null;
}

async function pick(target) {
  const all = await goldens();
  if (!all.length) throw new Error('no golden simulator yet · snappcrawl golden create <simulator>');
  if (!target) {
    if (all.length > 1) throw new Error(`${all.length} golden simulators · name one: ${all.map((s) => `"${s.name}"`).join(', ')}`);
    return all[0];
  }
  const g = all.find((s) => s.udid === target || s.name === target || s.name === `${GOLDEN} ${target}`);
  if (!g) throw new Error(`no golden simulator "${target}" · snappcrawl golden lists them`);
  return g;
}

// A golden simulator as a copy of `source` (a simulator you have set up: the app installed, its
// intro done). A booted source is shut down for the copy and booted again afterwards.
export async function createGolden(source, { name = '', log = () => {} } = {}) {
  const sims = await listSimulators();
  const src = sims.find((s) => s.udid === source || s.name === source);
  if (!src) throw new Error(`no simulator "${source}" · snappcrawl devices lists them`);
  if (isGolden(src)) throw new Error(`${src.name} already is a golden simulator`);
  const goldName = `${GOLDEN} ${name || src.name}`;
  if (sims.some((s) => s.name === goldName)) throw new Error(`"${goldName}" exists · another name: --name <text>, or snappcrawl golden rm "${goldName}"`);
  const wasBooted = src.state === 'Booted';
  if (wasBooted) {
    log('INFO', `shutting down ${src.name} for the copy · booted again afterwards`);
    await simctl(['shutdown', src.udid], 120_000);
  }
  try {
    const udid = await simctl(['clone', src.udid, goldName]);
    log('INFO', `golden simulator "${goldName}" · ${udid} · a copy of ${src.name}`);
    // its first start does one-time work (about a minute); done once here, every copy starts
    // without it (about 50 s instead of 90 s)
    log('INFO', 'starting it once, so its copies start faster · about a minute');
    await simctl(['boot', udid]);
    await simctl(['bootstatus', udid, '-b']);
    await simctl(['shutdown', udid], 120_000);
    return { udid, name: goldName, runtime: src.runtime, from: src.name };
  } finally {
    if (wasBooted) await simctl(['boot', src.udid]).catch(() => {});
  }
}

export async function openGolden(target, { log = () => {} } = {}) {
  const g = await pick(target);
  if (g.state !== 'Booted') await simctl(['boot', g.udid]);
  await exec('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', g.udid]).catch(() => {});
  log('INFO', `${g.name} is open · change what every run should start with, then: snappcrawl golden close`);
  return g;
}

export async function closeGolden(target, { log = () => {} } = {}) {
  const g = await pick(target);
  if (g.state !== 'Shutdown') await simctl(['shutdown', g.udid], 120_000);
  log('INFO', `${g.name} is shut down · crawls start on copies of it`);
  return g;
}

// Delete a golden simulator (its copies of running crawls are not touched).
export async function removeGolden(target, { log = () => {} } = {}) {
  const g = await pick(target);
  await simctl(['shutdown', g.udid], 120_000).catch(() => {});
  await simctl(['delete', g.udid], 120_000);
  log('INFO', `${g.name} deleted`);
  return g;
}

// A build into the golden simulator itself: booted for it, shut down again when it was before.
export async function installIntoGolden(target, appPath, { log = () => {} } = {}) {
  const g = await pick(target);
  const wasShut = g.state === 'Shutdown';
  if (wasShut) await simctl(['boot', g.udid]);
  try {
    await simctl(['bootstatus', g.udid, '-b']);
    await simctl(['install', g.udid, appPath]);
    log('INFO', `installed into ${g.name}`);
  } finally {
    if (wasShut) await simctl(['shutdown', g.udid], 120_000).catch(() => {});
  }
  return g;
}

export { removeStaleCopies };
