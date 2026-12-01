import path from 'node:path';
import { causeOf, incompleteOf, trustOf } from './causes.js';
import { decisionOf, hintLines, needsReview, reviewState } from './report.js';

// The result of a comparison for machines: coding agents (MCP, `--json`), CI and PR comments.
// Everything an agent needs to decide without looking at pictures first: what changed, in
// words, where the pictures are, and what to run next.
//
// verdict:  passed   nothing open (no changes, or all approved)
//           changes  changed or new screens wait for a decision (not necessarily bugs)
//           broken   a new crash or an unreachable screen that is not approved (a crash the
//                    baseline had too is listed with known: true, but is no reason for broken),
//                    or the app crashed while it started (launchCrashes, with the crash report)
//           failed   a change was rejected
// The CLI exit codes follow it: 0 passed, 1 broken or failed, 2 changes.
export const EXIT = { passed: 0, broken: 1, failed: 1, changes: 2, input: 3, setup: 4 };

export function summarize(report, store) {
  const state = reviewState(report);
  const changes = report.screens.filter(needsReview);
  const open = (s) => decisionOf(report, s) === 'open';
  // a crash the baseline had too is listed (known: true) but did not come with this change
  const launch = (report.launchCrashes?.head || []).map((x) => ({ after: x.after || '', ...(x.reason ? { reason: x.reason } : {}), ...(x.frame ? { frame: x.frame } : {}), ...(x.report ? { report: x.report } : {}) }));
  const broken = changes.some((s) => s.status === 'bad' && open(s) && !s.known) || launch.length > 0;
  const known = changes.filter((s) => s.known && open(s)).length;
  const verdict = state.rejected ? 'failed' : broken ? 'broken' : state.open > known ? 'changes' : 'passed';
  const file = (rel) => (rel ? path.join(store.root, rel) : null);
  const screens = changes.map((s) => {
    const words = s.texts && { added: s.texts.added.slice(0, 15), removed: s.texts.removed.slice(0, 15) };
    const cause = causeOf(s, { incomplete: incompleteOf(report) });
    return {
      id: s.id,
      name: s.name,
      status: s.status === 'bad' ? 'broken' : s.status,
      ...(s.reason ? { reason: s.reason } : {}),
      ...(s.known ? { known: true } : {}),
      ...(cause ? { cause } : {}),
      decision: decisionOf(report, s),
      path: ['start', ...s.path],
      ...(s.ratio != null ? { pixelsChanged: `${(s.ratio * 100).toFixed(2)} %` } : {}),
      ...(words ? { texts: words } : {}),
      ...(hintLines(s).length ? { buttons: hintLines(s) } : {}),
      ...(s.ignored?.length ? { ignoredAreas: s.ignored.length } : {}),
      ...(s.learned?.length ? { learnedAreas: s.learned.length } : {}),
      images: { base: file(s.baseImg), head: file(s.headImg), diff: file(s.diffImg) },
    };
  });
  const sum = report.summary;
  const left = leftAloneOf(report, store);
  const causes = {};
  for (const s of screens) if (s.cause) causes[s.cause.kind] = (causes[s.cause.kind] || 0) + 1;
  return {
    verdict,
    app: report.app,
    base: { run: report.base.id, label: report.base.label || '' },
    head: { run: report.head.id, label: report.head.label || '' },
    counts: { screens: sum.screens, same: sum.same, changed: sum.changed, new: sum.new, broken: sum.bad, notReached: sum.notReached || 0, oneTime: sum.skipped - (sum.notReached || 0) },
    review: { open: state.open, approved: state.approved, rejected: state.rejected },
    causes,
    trust: trustOf(report, screens),
    ...(left ? { leftAlone: left } : {}),
    ...(launch.length ? { launchCrashes: launch } : {}),
    ...(report.headFailed ? { runEndedEarly: report.headFailed } : {}),
    ...(report.nothingToTap ? { coverage: report.nothingToTap === 'inner' ? 'start screen only: the app opened on an inner screen it remembered' : 'start screen only: nothing on it the crawler could tap' } : {}),
    screens,
    next: nextSteps(verdict, screens, report),
  };
}

// What the new run did not tap on purpose: in test mode what would change data, always the
// blocklist. Per label, with the first screen it was on (at most 40 of each).
function leftAloneOf(report, store) {
  let run;
  try {
    run = store.readRun(report.head.id);
  } catch {
    return null;
  }
  const collect = (key) => {
    const seen = new Map();
    for (const s of run.screens || []) for (const l of s[key] || []) if (l && !seen.has(l)) seen.set(l, s.name);
    return [...seen].slice(0, 40).map(([label, screen]) => ({ label, screen }));
  };
  const testMode = collect('left');
  const blocklist = collect('blocked');
  return testMode.length || blocklist.length ? { testMode, blocklist } : null;
}

function nextSteps(verdict, screens, report) {
  const pair = `${report.base.id} ${report.head.id}`;
  const launch = report.launchCrashes?.head || [];
  const first = [];
  if (launch.length) first.push(`The app crashed ${launch.length === 1 ? 'once' : `${launch.length} times`} while starting${launch[0].after ? ` (first after tap ${launch[0].after})` : ''}: a bug in the app, often only now and then. ${launch[0].report ? `Crash report: ${launch[0].report}` : 'No crash report was found.'}`);
  if (report.nothingToTap === 'inner') first.push('Only the start screen was checked: the app opened on an inner screen it remembered (only a way back on it). A pass says little about the rest of the app. Bring the app to its start screen once (golden simulator: snappcrawl golden open, then close), then check again.');
  else if (report.nothingToTap) first.push('Only the start screen was checked: nothing on it can be tapped by a crawler (its controls are not visible to accessibility). A pass says little about the rest of the app. Give the controls accessibility labels and button traits, then crawl again.');
  if (report.summary?.notReached) first.push(`${report.summary.notReached} screen${report.summary.notReached === 1 ? ' was' : 's were'} not reached by one of the runs (limit, or the run ended early): not a change of the app. A higher --max-screens or --minutes reaches them.`);
  return [...first, ...nextStepsOf(verdict, screens, report, pair)];
}

function nextStepsOf(verdict, screens, report, pair) {
  if (verdict === 'passed') return [screens.some((s) => s.known) ? 'Nothing new: the app looks and navigates as in the baseline (its known crashes included).' : 'Nothing to do. The app looks and navigates as in the baseline.'];
  const out = [];
  if (screens.some((s) => s.known && s.decision === 'open')) out.push('Crashes marked known were in the baseline too: not caused by this change, but still bugs worth a ticket.');
  if (screens.some((s) => s.status === 'broken' && !s.known && s.decision === 'open')) out.push('Broken screens (crash, unreachable) are most likely bugs: fix them and run the check again.');
  if (screens.some((s) => s.decision === 'open' && s.status !== 'broken')) {
    out.push('Look at each open change (texts, buttons, the head and diff images). Intended: approve it. A bug: fix it, then check again.');
    out.push(`snappcrawl review <id|all> approve ${pair}  ·  snappcrawl review <id> reject ${pair}`);
  }
  out.push('Changes on every run without a change of the app (a clock, live data, an animation): check the build of the baseline once more with --learn (MCP learn: true), then they are left out. One area by hand: snappcrawl ignore "<screen>" --area x,y,w,h');
  out.push(`When the new state is the reference: snappcrawl baseline ${report.head.id}`);
  return out;
}

// The same as Markdown: for an agent's chat, a pull request comment or a CI summary.
export function summaryMarkdown(r) {
  const icon = { passed: 'passed', changes: 'changes to review', broken: 'broken', failed: 'failed' }[r.verdict];
  const c = r.counts;
  const lines = [`### snappcrawl · ${r.app} · ${icon}`, '', `${r.base.label || r.base.run} → ${r.head.label || r.head.run} · ${c.screens} screens · ${c.same} same · ${c.changed} changed · ${c.new} new · ${c.broken} broken${c.notReached ? ` · ${c.notReached} not reached` : ''}`, ''];
  for (const x of r.launchCrashes || []) lines.push(`**Crash on launch**${x.after ? ` after tap ${x.after}` : ''}${x.reason ? ` · ${x.reason}` : ''}${x.frame ? ` in ${x.frame}` : ''}${x.report ? ` · \`${x.report}\`` : ''}`, '');
  if (r.screens.length) {
    lines.push('| screen | status | pixels | decision | what changed |', '|---|---|---|---|---|');
    for (const s of r.screens) {
      const what = [
        s.cause ? `${s.cause.kind} (${s.cause.confidence})` : '',
        s.reason,
        s.texts?.added.length ? `new text: ${s.texts.added.slice(0, 4).map((t) => `"${t}"`).join(', ')}` : '',
        s.texts?.removed.length ? `gone: ${s.texts.removed.slice(0, 4).map((t) => `"${t}"`).join(', ')}` : '',
        ...(s.buttons || []).slice(0, 2),
      ].filter(Boolean).join(' · ').replace(/\|/g, '\\|');
      lines.push(`| ${s.name.replace(/\|/g, '\\|')} (${s.id}) | ${s.status} | ${s.pixelsChanged || ''} | ${s.decision} | ${what} |`);
    }
    lines.push('');
  }
  if (r.trust && r.trust.level !== 'high') lines.push(`**Trust: ${r.trust.level}** · ${r.trust.reasons.join(' ')}`, '');
  for (const n of r.next) lines.push(`- ${n}`);
  return lines.join('\n');
}
