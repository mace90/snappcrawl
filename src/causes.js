// What a change most likely is, for agents: one class per screen and how sure snappcrawl is that
// it is a change of the app itself (and not of the device, the crawl or content that moves by
// itself). Only from what the comparison measured: texts and buttons from accessibility, pixels,
// the taps of both runs. No model involved.
//
// cause: { kind, confidence, why, signals }
//   kind        crash · known-crash · navigation · unreachable · new-screen · device · text ·
//               buttons · layout · visual · volatile-likely · noise-likely
//   confidence  high | medium | low: how sure it is a change of the app
//   why         one sentence, with the names and labels involved
//   signals     every class that applies, the first is kind
//
// trust: { level, reasons } for the whole result: high (nothing in the way), medium (a part not
// compared, or changes that may be noise), low (the run ended early, only the start screen, a crash
// while starting). An agent can approve or fix with high trust, and should look closer with less.

const NOISE_RATIO = 0.002; // below: a few pixels, unless texts or buttons say more
const NEAR = 24; // points: changed pixels this close to a learned area belong to it

const quote = (t) => (String(t ?? '').trim() ? `"${String(t).slice(0, 60)}"` : 'a button without a label');
const list = (a, n = 3) => a.slice(0, n).map(quote).join(', ') + (a.length > n ? ` and ${a.length - n} more` : '');

// Rectangles of changed pixels in points ([x, y, w, h] in pixels in the report).
function boxesInPoints(s) {
  const scale = s.size?.[0] && s.pt?.[0] ? s.size[0] / s.pt[0] : 3;
  return (s.boxes || []).map(([x, y, w, h]) => ({ x: x / scale, y: y / scale, w: w / scale, h: h / scale }));
}

const touches = (a, b, pad) => !(a.x > b.x + b.w + pad || b.x > a.x + a.w + pad || a.y > b.y + b.h + pad || b.y > a.y + a.h + pad);

// incomplete: why the new run is not complete (it ended early, only its start screen): then
// nothing but a crash is sure, what is missing may be missing from the run, not from the app.
export function causeOf(s, { incomplete = '' } = {}) {
  const signals = [];
  const add = (kind, confidence, why) => signals.push({ kind, confidence, why });
  if (s.status === 'bad' && s.reason === 'crash') {
    if (s.known) add('known-crash', 'high', 'The app crashed here in the baseline too: a bug, but not from this change.');
    else add('crash', 'high', `The app crashed after tap ${quote(s.path.at(-1) || '')}${s.path.length > 1 ? ` on the way ${s.path.slice(0, -1).map(quote).join(' > ')}` : ''}.`);
  } else if (s.status === 'bad') {
    const via = s.via ? `${quote(s.via.button)} on ${quote(s.via.screen)}` : 'the tap that led here';
    if (s.ledTo) add('navigation', 'high', `${via} leads to ${s.ledTo === 'a crash' ? 'a crash' : quote(s.ledTo)} now, not to this screen.`);
    else if (s.gone) add('unreachable', 'high', `${quote(s.via.button)} is not on ${quote(s.via.screen)} any more${s.nowName ? ` (that tap shows ${quote(s.nowName)} now)` : ''}, so this screen cannot be reached.`);
    else if (s.parentMissing) add('unreachable', 'medium', `The screen this one is opened from (${quote(s.via.screen)}) is not in this run: it follows from that change.`);
    else if (s.leftOut) add('unreachable', 'low', `${via} was left alone in this run (${s.leftOut}): not a sign of a change.`);
    else if (s.notTapped) add('unreachable', 'low', `This run did not tap ${via} (another order, a limit): look before calling it broken.`);
    else add('unreachable', 'medium', `The way here (${via}) was not found in this run: the screen it starts from changed or was not reached.`);
  } else if (s.status === 'new') {
    const via = s.via ? `${quote(s.via.button)} on ${quote(s.via.screen)}` : 'a tap';
    if (s.reason === 'was a crash in baseline') add('navigation', 'high', `${via} crashed the app in the baseline and opens this screen now.`);
    else if (s.before) add('navigation', 'high', `${via} opened ${quote(s.before)} in the baseline and opens this screen now.`);
    else add('new-screen', 'medium', `A screen the baseline did not have, reached with ${via}.`);
  }
  if (s.status === 'changed' || s.status === 'same') {
    // matched by the tap that leads here, but another screen: another title and most texts other
    const other = s.baseName && s.name !== s.baseName && s.texts && s.texts.removed.length + s.texts.added.length > 2;
    if (other) add('navigation', 'high', `${s.path.length ? `${quote(s.path.at(-1))} opens` : 'The start is'} ${quote(s.name)} now, ${quote(s.baseName)} in the baseline.`);
    if (s.sizeMismatch) add('device', 'low', 'The pictures have another width: the runs were on different devices, the pixels cannot be compared.');
    if (s.texts) {
      const parts = [s.texts.added.length ? `new ${list(s.texts.added)}` : '', s.texts.removed.length ? `gone ${list(s.texts.removed)}` : ''].filter(Boolean);
      add('text', 'high', `Texts changed: ${parts.join('; ')}.`);
    }
    if (s.hints) {
      const parts = [...s.hints.renamed.map((r) => `${quote(r.from)} renamed to ${quote(r.to)}`), ...s.hints.moved.map((m) => `${quote(m.label)} moved`), ...s.hints.removed.map((l) => `${quote(l)} gone`)];
      add('buttons', 'high', `Buttons changed: ${parts.slice(0, 4).join(', ')}${parts.length > 4 ? ` and ${parts.length - 4} more` : ''}.`);
    }
    if (s.grew) add('layout', 'medium', `The page is ${Math.abs(s.grew)} pt ${s.grew > 0 ? 'longer' : 'shorter'}: rows added or removed, or a scroll that reached less far.`);
    if (s.ratio != null && s.ratio > 0 && !s.texts && !s.hints && !s.sizeMismatch && !s.grew) {
      const boxes = boxesInPoints(s);
      const learned = s.learned || [];
      const pct = `${(s.ratio * 100).toFixed(2)} %`;
      if (learned.length && boxes.length && boxes.every((b) => learned.some((a) => touches(a, b, NEAR)))) add('volatile-likely', 'low', `Only pixels (${pct}), all next to areas learned as changing by themselves: most likely the same live content in another state. Learning from one more run adds it.`);
      else if (s.ratio < NOISE_RATIO) add('noise-likely', 'low', `Only a few pixels (${pct}), texts and buttons the same: rendering noise, or a small icon or colour change.`);
      else add('visual', 'medium', `Only pixels (${pct}), texts and buttons the same: a colour, an image, an icon or a layout change${learned.length ? '' : ', or content that changes by itself (not learned for this screen)'}.`);
    }
  }
  if (!signals.length) return null;
  const [first] = signals;
  const unsure = incomplete && !/crash/.test(first.kind);
  return { kind: first.kind, confidence: unsure ? 'low' : first.confidence, why: unsure ? `${first.why} But this run is incomplete (${incomplete}): it may be missing from the run, not from the app.` : first.why, signals: signals.map((x) => x.kind) };
}

// How far the whole result can be trusted. screens: the screens of summarize(), with their cause.
// Why the new run of a report is incomplete, or '' when it is not.
export function incompleteOf(report) {
  if (report.headFailed) return 'it ended early';
  if (report.nothingToTap) return 'only its start screen was checked';
  return '';
}

export function trustOf(report, screens) {
  const low = [];
  const medium = [];
  if (report.headFailed) low.push(`The run ended early (${report.headFailed}): what it did not get to is not compared.`);
  if (report.nothingToTap) low.push('Only the start screen was checked.');
  if (report.launchCrashes?.head?.length) low.push('The app crashed while starting: screens after it may be missing.');
  const sizes = report.screens.filter((s) => s.sizeMismatch).length;
  if (sizes) low.push(`${sizes} screen${sizes === 1 ? '' : 's'} on another device size: their pixels cannot be compared.`);
  const notReached = report.summary?.notReached || 0;
  if (notReached) medium.push(`${notReached} screen${notReached === 1 ? ' was' : 's were'} not reached by one of the runs and not compared.`);
  const maybe = screens.filter((s) => s.cause && ['volatile-likely', 'noise-likely', 'unreachable'].includes(s.cause.kind) && s.cause.confidence === 'low').length;
  if (maybe) medium.push(`${maybe} change${maybe === 1 ? ' is' : 's are'} most likely not a change of the app (see cause).`);
  const pixelsOnly = screens.filter((s) => s.cause?.kind === 'visual').length;
  if (pixelsOnly && !report.learned) medium.push(`${pixelsOnly} change${pixelsOnly === 1 ? ' is' : 's are'} pixels only, and nothing is learned for this baseline: content that changes by itself looks the same. check --learn (MCP learn: true) on the baseline's build tells them apart.`);
  return { level: low.length ? 'low' : medium.length ? 'medium' : 'high', reasons: [...low, ...medium] };
}
