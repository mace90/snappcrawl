import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { signature, similarity, tabsOf } from './signature.js';
import { DEFAULT_DISMISS, alertFromElements, consentAccept, dismissButton, introButtons, isConsent, isPermissionAlert, isWebLink, pickButton } from './interrupts.js';
import { totp } from './totp.js';
import { describeMove, pairActions } from './pairing.js';
import { fileHasScrollBar } from './scrollbar.js';
import { EDGE, contentBottom, fixedOverlays, floatingTop, mayScroll, shiftBetween, stitch } from './scroll.js';
import { comparePng } from './diff.js';

// where a run's time goes: per driver call and waiting, in ms (atlas.meta.timing)
let timing = null;
const sleep = (ms) => {
  if (timing && ms > 0) timing.wait = (timing.wait || 0) + ms;
  return new Promise((r) => setTimeout(r, ms));
};

const TAPPABLE = /^(button|cell|link|tab|tabbarbutton|menuitem|checkbox)$/i;
const BACK = /^(back|zurück|close|schließen|cancel|abbrechen|done|fertig)$/i;
const SUBMIT = /^(log ?in|sign ?in|anmelden|einloggen|continue|weiter|next|submit|verify|bestätigen|ok)$/i;
const OTP = /(code|otp|2fa|one[- ]?time|verification|bestätigung)/i;
const PIN = /\b(pin|passcode|geheimzahl|zugangscode|sicherheitscode|entsperrcode|app[- ]?code)\b/i;
const DIGIT = /^\s*(\d)(\s+[a-z+]*)?\s*$/i; // "5", or "5 JKL" on a phone-style keypad
// a key of an app's own number pad without a label, named by its id: "key_5", "pinpad.digit5", "Ziffer 5"
const DIGIT_ID = /(?:^|[^a-z\d])(?:key|digit|ziffer|taste|num(?:ber)?|button|btn|pad)[^a-z\d]?(\d)$/i;
// what a lock screen with a number pad says when it does not say PIN
const PAD_WORDS = /\b(code|passwort|password|kennwort|entsperren|unlock|freischalten)\b/i;

const isText = (e) => /statictext/i.test(e.type);
const isField = (e) => /textfield|textview|searchfield/i.test(e.type);
const isSecure = (e) => /securetextfield/i.test(e.type);
const norm = (s) => String(s).toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const center = (e) => ({ x: e.x + e.w / 2, y: e.y + e.h / 2 });
const clip = (s, n = 32) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/**
 * A screen's identity: the structure of its accessibility tree, not its pixels.
 * Numbers are masked so clocks, counters and prices do not create "new" screens.
 * Web content (ad banners, embedded pages) is left out: it rotates while the screen stays the same.
 * Only a screen that is nothing but web content is identified by it.
 */
export function fingerprint(els) {
  const tabs = tabsOf(els); // by place, like in the signature
  const part = (e) => (e.tab ? `Tab:#${tabs.indexOf(e) + 1}` : isText(e) ? 't:' + norm(e.label).slice(0, 40) : `${e.type}:${e.id || norm(e.label)}`);
  const relevant = els.filter((e) => !/^(application|window|other|webview)$/i.test(e.type));
  const own = relevant.filter((e) => !e.web);
  const parts = (own.length ? own : relevant).map(part);
  return crypto.createHash('sha1').update(parts.sort().join('|')).digest('hex').slice(0, 12);
}

function screenSize(els) {
  const app = els.find((e) => /application/i.test(e.type));
  return { w: app?.w || 393, h: app?.h || 852 };
}

/**
 * A readable screen name, ignoring web content:
 * navigation bar title → a heading at the top → selected tab → first large text near the top → the action that led here.
 */
// A name from code, not for people: an accessibility identifier ("AGREEMENTS_ACCESSIBILITY_IDENTIFIER",
// "overview.screen") or a class name ("_TtGC7SwiftUI19UIHostingController…"), as a navigation bar
// is named when it has no title
const CODE_NAME = /^\S+$/;
const isCodeName = (t) => !t || (CODE_NAME.test(t) && (/[_.]/.test(t) || /^_?\$?s?Tt[A-Z0-9]|UIHosting|Controller$/.test(t)));
export function nameOf(els, size, via) {
  const own = els.filter((e) => !e.web);
  const nav = own.find((e) => /navigationbar/i.test(e.type) && [e.label, e.id].some((t) => !isCodeName(t)));
  if (nav) return clip(isCodeName(nav.label) ? nav.id : nav.label);
  // iOS 26 lists a SwiftUI navigation title as a heading, not inside a navigation bar
  const heading = own.find((e) => /^heading$/i.test(e.type) && !e.tab && e.label.length > 1 && e.label.length <= 40 && e.y < size.h * 0.35);
  if (heading) return clip(heading.label);
  const tab = own.find((e) => e.tab && e.selected && e.label);
  if (tab) return clip(tab.label);
  const texts = own
    .filter((e) => (isText(e) || /^(heading|header)$/i.test(e.type)) && !e.tab && e.label.length > 1 && e.label.length <= 40 && e.y < size.h * 0.35)
    .sort((a, b) => (b.header === true) - (a.header === true) || a.y - b.y);
  const big = texts.find((e) => e.header || e.h >= 20);
  if (big) return clip(big.label);
  if (via) return clip(via);
  return texts[0] ? clip(texts[0].label) : 'Start';
}

// A dialog over another screen (an alert, a small sheet): iOS lists only the dialog's elements,
// not the screen dimmed behind it. The parts to compare (frames in points), or null. Compared alone, so
// the screen behind it in whatever scroll position does not count.
export function dialogOf(els, size) {
  const own = els.filter((e) => !/^(application|window)$/i.test(e.type) && e.w > 0 && e.h > 0 && !(e.w >= size.w * 0.95 && e.h >= size.h * 0.9));
  if (!own.length || !own.some((e) => /^button$/i.test(e.type))) return null;
  if (own.some((e) => e.tab || e.bar || e.back || /^(navigationbar|tabbar|toolbar)$/i.test(e.type))) return null; // a back button lies at the top: see below
  const x0 = Math.min(...own.map((e) => e.x));
  const y0 = Math.min(...own.map((e) => e.y));
  const x1 = Math.max(...own.map((e) => e.x + e.w));
  const y1 = Math.max(...own.map((e) => e.y + e.h));
  if (y0 < size.h * 0.15 || (x1 - x0) * (y1 - y0) > size.w * size.h * 0.4) return null;
  // iOS 26 dialogs are glass: what is behind shines through around the texts and at the edges of
  // the buttons. Compared: the texts, and the middle of each button (its label).
  return own.map((e) => {
    const k = /^button$/i.test(e.type) ? 0.25 : 0;
    return { x: Math.round(e.x + e.w * k), y: Math.round(e.y + e.h * 0.1), w: Math.round(e.w * (1 - 2 * k)), h: Math.round(e.h * 0.8) };
  });
}

// "Profil", "Profil (2)", "Profil (3)" within one run.
export function uniqueName(seen, name) {
  const n = (seen.get(name) || 0) + 1;
  seen.set(name, n);
  return n === 1 ? name : `${name} (${n})`;
}

// What is tapped first. Navigation shows the main areas of an app, so it comes before
// everything else; list cells come last because a list usually leads to one kind of screen.
//   prefer  labels from crawl.prefer, in the order given
//   nav     tab bar, navigation bar, toolbar, segmented control, menu buttons
//   button  every other button
//   item    list cells and links
export const TIERS = ['prefer', 'nav', 'button', 'item'];
const MENU = /^(menu|menü|more|mehr|☰|≡)$/i;
const MENU_ID = /menu|hamburger|sidebar|drawer/i;
const LISTS = /^(table|collectionview)$/i;
const BAR_TYPES = { navigationbar: 'nav', tabbar: 'tab', toolbar: 'tool', segmentedcontrol: 'segment' };
const barOf = (e) => e.bar || BAR_TYPES[String(e.type).toLowerCase()] || null;
const inside = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
// most of e lies in r (a row that only slides under a toolbar is not part of it)
// the tabs of a tab bar: flagged by the driver, of a tab type, or buttons inside a tab bar
const tabEls = (els) => {
  const bars = els.filter((b) => barOf(b) === 'tab');
  return els.filter((e) => e.tab || /^(tab|tabbarbutton)$/i.test(e.type) || (/button/i.test(e.type) && bars.some((b) => b !== e && within(e, b))));
};
const within = (e, r) => {
  const w = Math.min(e.x + e.w, r.x + r.w) - Math.max(e.x, r.x);
  const h = Math.min(e.y + e.h, r.y + r.h) - Math.max(e.y, r.y);
  return w > 0 && h > 0 && (w * h) / (e.w * e.h) >= 0.75;
};
// A back button: its label, or (an iPhone through WebDriverAgent, where the back button is
// labelled with the title of the screen before, "Overview") its identifier "BackButton"
const BACK_ID = /^(back|backbutton|navigationbackbutton|nav[._-]?back|.*[._-]back(button)?)$/i;
const KEYBOARD = /^(next keyboard|nächste tastatur|dictate|diktieren|dictation|diktierfunktion|emoji|hide keyboard|tastatur ausblenden)$/i;
const isBack = (e) => !!e.back || BACK.test(e.label) || BACK_ID.test(e.id || '');
// One key per tab across the whole run: the tab bar looks the same on every screen.
const tabKey = (a) => `tab:${a.id || norm(a.label) || Math.round(a.x)}`;

// crawl.mode "test" (the default): a run changes no data. Buttons that create, send, share or
// delete something are left alone ("Neue Erinnerung", "Sprache hinzufügen …", "Senden",
// "Verlauf löschen", "Vorschläge zurücksetzen", a "+" or a trash can). As a whole word, so
// "Neuigkeiten" or "Adresse" stay. crawl.mode "explore" taps them too, for a full mind map,
// best on a copy of a golden simulator.
// (a word boundary is anything but a letter or a digit: "￼Hinzufügen" in Calendar has a symbol
// placeholder, U+FFFC, right before the word)
// Banking (a check of a banking app with a test account): money, orders, approvals and contracts
// too. Whole words only, so a tab "Überweisungen" or "Freigaben" (a list) is still opened, the
// button "Überweisen" or "Freigeben" is not.
export const WRITES = /(^|[^\p{L}\p{N}])(neue?[rsnm]?|new|hinzufügen|add|erstellen|create|anlegen|verfassen|compose|senden|send|abschicken|teilen|share|posten|veröffentlichen|publish|hochladen|upload|löschen|delete|entfernen|remove|zurücksetzen|reset|speichern|save|abonnieren|subscribe|überweisen|überweisung|transfer|freigeben|freigabe|approve|autorisieren|authorize|bestätigen|confirm|ausführen|execute|kaufen|buy|verkaufen|sell|ordern?|handeln|trade|zahlen|bezahlen|pay|einzahlen|auszahlen|abheben|withdraw|deposit|investieren|invest|beantragen|apply|eröffnen|abschließen|unterschreiben|signieren|einlösen|redeem|aktivieren|activate|deaktivieren|deactivate)(?=$|[^\p{L}\p{N}])/iu;
export const WRITE_SYMBOLS = /^(plus|plus\.circle(\.fill)?|plus\.app(\.fill)?|square\.and\.pencil|square\.and\.arrow\.up|trash(\.fill|\.circle(\.fill)?)?|paperplane(\.fill)?|arrow\.up\.circle\.fill|minus\.circle(\.fill)?|\+)$/i;
// Lists whose rows are plain text (SwiftUI, iOS 26 Contacts: "John Appleseed" as StaticText,
// 384 × 60 pt): full width, a row's height, a short label, at least two of the same size. A
// footer or a paragraph is narrower, taller or longer.
export function textRows(els, size) {
  const cand = els.filter((e) => /^statictext$/i.test(e.type) && e.label && e.label.length <= 60 && e.x <= 8 && e.w >= size.w * 0.9 && e.h >= 40 && e.h <= 100);
  const key = (e) => `${Math.round(e.w)}:${Math.round(e.h)}`;
  const n = new Map();
  for (const e of cand) n.set(key(e), (n.get(key(e)) || 0) + 1);
  return new Set(cand.filter((e) => n.get(key(e)) >= 2));
}

export const writes = (e) => WRITES.test(e.label || '') || WRITE_SYMBOLS.test(e.label || '') || WRITE_SYMBOLS.test(e.id || '');

function actionsOf(els, size, blocklist, { webLinks = 'skip', prefer = [], maxPerList = 0, explore = false } = {}) {
  const seen = new Set();
  const actions = [];
  const blocked = [];
  const left = []; // test mode: would change data
  const web = [];
  const bars = els.filter(barOf);
  const lists = els.filter((e) => LISTS.test(e.type)).sort((a, b) => a.w * a.h - b.w * b.h); // innermost first
  const wanted = prefer.map((p) => String(p).trim().toLowerCase()).filter(Boolean);
  const rows = textRows(els, size);
  for (const e of els) {
    if (!(TAPPABLE.test(e.type) || rows.has(e)) || !e.enabled || e.w < 8 || e.h < 8) continue;
    const c = center(e);
    if (c.x < 0 || c.y < 0 || c.x > size.w || c.y > size.h) continue;
    if (webLinks !== 'tap' && isWebLink(e)) {
      web.push(e.label || e.id || 'link');
      continue;
    }
    const label = e.label.toLowerCase();
    if (label && blocklist.some((b) => label.includes(b.toLowerCase()))) {
      blocked.push(e.label);
      continue;
    }
    if (isBack(e)) continue;
    // the system keyboard is not the app: its keys, dictation (a system prompt) and the globe key
    if (e.keyboard || /^key$/i.test(e.type) || KEYBOARD.test(e.label)) continue;
    if (!explore && writes(e)) {
      left.push(e.label || e.id);
      continue;
    }
    const key = `${e.type}:${e.id || norm(e.label) || `${Math.round(c.x)},${Math.round(c.y)}`}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const bar = barOf(bars.find((b) => b !== e && within(e, b)) || {});
    const tab = !!e.tab || /^(tab|tabbarbutton)$/i.test(e.type) || bar === 'tab';
    const nav = tab || !!bar || MENU.test(e.label) || MENU_ID.test(e.id);
    const text = `${e.label} ${e.id}`.toLowerCase();
    const rank = wanted.findIndex((w) => text.includes(w));
    const cell = /^cell$/i.test(e.type) || !!e.cell || rows.has(e);
    const tier = rank >= 0 ? 'prefer' : nav ? 'nav' : cell || /^link$/i.test(e.type) ? 'item' : 'button';
    const list = cell && tier === 'item' ? (() => {
      const i = lists.findIndex((l) => l !== e && inside(c, l));
      return i >= 0 ? `list${i}` : `col${Math.round(e.x)}:${Math.round(e.w)}`; // no list container: same column and width
    })() : null;
    actions.push({ type: e.type, label: e.label, id: e.id, x: c.x, y: c.y, tier, ...(tab ? { tab: true } : {}), _rank: rank, _list: list });
  }
  actions.sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || a._rank - b._rank || a.y - b.y || a.x - b.x);
  // crawl.maxPerList: only the first n cells of each list
  const perList = new Map();
  let limited = 0;
  const kept = actions.filter((a) => {
    if (!maxPerList || !a._list) return true;
    const n = (perList.get(a._list) || 0) + 1;
    perList.set(a._list, n);
    if (n <= maxPerList) return true;
    limited++;
    return false;
  });
  for (const a of kept) {
    // the list an item belongs to stays known for the run (crawl.maxSameItems), not saved
    if (a._list) Object.defineProperty(a, 'list', { value: a._list, enumerable: false });
    delete a._rank;
    delete a._list;
  }
  return { actions: kept, blocked, web: [...new Set(web)], limited, left: [...new Set(left)] };
}

const appLabel = (els) => els.find((e) => /^application$/i.test(e.type))?.label || '';

// Find the element an earlier action pointed at; fall back to its old coordinates.
function locate(els, ref) {
  const m = (ref.id && els.find((e) => e.id === ref.id)) || els.find((e) => e.type === ref.type && e.label && e.label === ref.label);
  return m ? center(m) : { x: ref.x, y: ref.y };
}

// "~4 min", "<1 min", "estimating" for an estimate in milliseconds.
export const formatEta = (ms) => (ms == null ? 'estimating' : ms < 60_000 ? '<1 min' : `~${Math.round(ms / 60_000)} min`);

const refOf = (a) => ({ type: a.type, label: a.label, id: a.id, x: a.x, y: a.y, ...(a.page ? { page: a.page } : {}) });

/**
 * Breadth-first exploration of an app: level by level, navigation first (see TIERS).
 *
 * io: { log(level, msg), ask(kind, prompt) -> Promise<string>, event(type, data), aborted() }
 * Returns the atlas (also written to <outDir>/runs/<id>/atlas.json while crawling).
 */
export async function crawl({ driver, cfg, store, io, label = '' }) {
  const c = cfg.crawl;
  const auth = cfg.auth;
  const log = (lvl, msg) => io.log(lvl, msg);
  const event = (type, data) => io.event?.(type, data);
  const settle = (f = 1) => sleep(c.settleMs * f);
  // Every call that can change what is on screen counts as a move. A read with no move since
  // needs no second read (each idb or WebDriverAgent call costs a few hundred ms).
  let moves = 0;
  let lastObs = null;
  const MOVES = new Set(['tap', 'swipe', 'launch', 'type', 'alertAction', 'activate', 'resetData', 'reinstall']);
  const raw = driver;
  timing = {};
  driver = new Proxy(raw, {
    get(t, k) {
      const v = Reflect.get(t, k);
      if (typeof v !== 'function') return v;
      return (...a) => {
        if (MOVES.has(k)) moves++;
        if (k === 'launch' || k === 'activate' || k === 'resetData' || k === 'reinstall') alertDue = true;
        const t0 = Date.now();
        const r = v.apply(t, a);
        if (!r || typeof r.then !== 'function') return r;
        const add = () => {
          const m = (timing[k] ??= { n: 0, ms: 0 });
          m.n++;
          m.ms += Date.now() - t0;
        };
        return r.then((x) => (add(), x), (e) => (add(), Promise.reject(e)));
      };
    },
  });

  const runId = store.newRunId(label);
  const dir = store.runDir(runId);
  fs.mkdirSync(path.join(dir, 'screens'), { recursive: true });

  const started = Date.now();
  const deadline = started + c.timeLimitMin * 60_000;
  const atlas = {
    version: 1,
    meta: { id: runId, label, created: new Date(started).toISOString(), app: cfg.app.bundleId, device: null, status: 'running', limits: { maxDepth: c.maxDepth, maxScreens: c.maxScreens, timeLimitMin: c.timeLimitMin, maxPerList: c.maxPerList || 0, prefer: c.prefer || [], mode: c.mode === 'explore' ? 'explore' : 'test', ...(c.scroll ? { scroll: true, maxScrollPages: Number(c.maxScrollPages) || 5 } : {}) } },
    screens: [],
    edges: [],
  };
  const save = () => store.writeRun(runId, atlas);

  // Progress is an estimate: nobody knows how many screens an app has until they are found.
  // done/total counts taps tried against taps known so far. The time left is whichever ends
  // the crawl first: the known taps at the pace so far, the screen limit, or the time limit.
  // pct = elapsed / (elapsed + time left), so the percentage and the time left always agree.
  const prog = { done: 0, total: 0, t0: null };
  function progress(final = false) {
    const now = Date.now();
    const elapsed = prog.t0 ? now - prog.t0 : 0;
    const screens = atlas.screens.filter((x) => !x.crash).length;
    let eta = final ? 0 : null;
    let bound = 'taps';
    if (!final && prog.done > 0) {
      const options = [['taps', (prog.total - prog.done) * (elapsed / prog.done)], ['time', deadline - now]];
      if (screens > 1) options.push(['screens', (c.maxScreens - screens) * (elapsed / (screens - 1))]);
      [bound, eta] = options.reduce((a, b) => (b[1] < a[1] ? b : a));
      eta = Math.max(0, Math.round(eta));
    }
    const pct = final ? 100 : eta == null || elapsed + eta === 0 ? 0 : Math.min(99, Math.round((100 * elapsed) / (elapsed + eta)));
    const p = { pct, done: prog.done, total: prog.total, screens, maxScreens: c.maxScreens, elapsedMs: elapsed, etaMs: eta, bound };
    atlas.meta.progress = p;
    event('progress', p);
    return p;
  }
  const byFp = new Map();
  // Tabs are tapped once per run: the first time shows where each one leads, after that the
  // same tab on another screen only gets the known transition, without a tap. And the way back
  // to a tab's screen is a tap on that tab, not a restart.
  const tabs = new Map(); // tabKey → id of the screen it leads to, or null
  const byId = new Map();
  const names = new Map();
  const dismissWords = c.dismiss || DEFAULT_DISMISS;
  const alertMode = c.systemAlerts || 'dismiss'; // dismiss | accept | pause
  atlas.meta.warnings = [];
  const warn = (msg) => {
    atlas.meta.warnings.push(msg);
    log('WARN', msg);
  };
  let root = null;
  let entry = null; // where the app opens: the root, or a later "launch screen" once the root was one-time
  let rootApp = ''; // Application label of the app, to notice when another app is in front
  const threshold = c.matchThreshold ?? 0.8;
  // crawl.against: this run is compared with the baseline of another app (a second build
  // installed under its own bundle id), else with the baseline of this app
  const compareApp = c.against || cfg.app.bundleId;

  // How well what is on screen matches a known screen: 1 for the same fingerprint, else the
  // similarity of their signatures (stable parts only, see signature.js).
  // a screen scrolled down (crawl.scroll) is still that screen: its pages count too
  const score = (o, s) => (!s || s.crash ? 0 : o.fp === s.fp || s.pages?.some((p) => p.fp === o.fp) ? 1 : Math.max(similarity(o.sig, s.sig), ...(s.pages || []).map((p) => similarity(o.sig, p.sig))));
  const is = (o, s) => score(o, s) >= threshold;
  // a read (or a kept screen) with nothing in it but the app element itself
  const bare = (x) => (Array.isArray(x.els) ? !x.els.some((e) => !/^application$/i.test(e.type)) : x.elements <= 1);
  function known(o) {
    const exact = byFp.get(o.fp);
    if (exact && !exact.crash) return exact;
    let best = null;
    let top = threshold;
    for (const s of atlas.screens) {
      const v = score(o, s);
      if (v >= top) [best, top] = [s, v];
    }
    return best;
  }

  // Answer a permission prompt as configured. WDA has alert endpoints; on the simulator the
  // prompt is in the accessibility tree.
  async function answerAlert(a) {
    if (alertMode === 'pause') {
      await manual(`System alert "${clip(a.text.replace(/\s+/g, ' '), 80)}". Answer it on the device, then continue.`, 'alert');
      return;
    }
    const button = pickButton(a.buttons, alertMode);
    log('INFO', `alert "${clip(a.text.replace(/\s+/g, ' '), 60)}" → ${alertMode}${button ? ` "${button}"` : ''}`);
    if (a.els) {
      const el = a.els.find((e) => e.label === button) || (alertMode === 'accept' ? a.els.at(-1) : a.els[0]);
      await tapEl(el);
    } else await driver.alertAction(alertMode === 'accept' ? 'accept' : 'dismiss', button);
    await settle();
  }

  // WebDriverAgent asks for a system alert in a call of its own (about 0.4 s on an iPhone). A
  // permission prompt comes after a start, or after a tap that opens the camera, the location …:
  // it is asked for after a start, when a tap seems to have done nothing (the prompt is in the
  // way), and before the picture of a new screen. Not before every read.
  let alertDue = true;
  const observe = async () => {
    for (let i = 0; ; i++) {
      if (driver.alert && i < 3 && alertDue) {
        alertDue = false;
        const a = await driver.alert().catch(() => null);
        if (a && isPermissionAlert(a.buttons)) {
          await answerAlert(a);
          continue;
        }
      }
      const t0 = Date.now();
      const els = await driver.elements();
      took('read', t0);
      const a = !driver.alert && i < 3 ? alertFromElements(els) : null;
      if (a) {
        await answerAlert(a);
        continue;
      }
      const o = { els, fp: fingerprint(els), sig: signature(els) };
      lastObs = { o, moves };
      return o;
    }
  };
  // what is on screen: the last read when nothing was tapped since, else a new one
  const current = () => (lastObs && lastObs.moves === moves ? lastObs.o : observe());

  // After a tap or a launch the screen may still be moving (during a push animation the old and
  // the new list are both on screen) or loading (nearly empty). Read until two reads in a row
  // agree and the screen is not empty, at most 5 more reads.
  // Same structure is not enough: mid-animation two reads list the same elements at other
  // places. So the layout is compared: type, position and size of every element (2 pt grid),
  // without texts, so a changing feed text or clock does not count as movement.
  const layout = (els) => els.map((e) => `${e.type}@${Math.round(e.x / 2)},${Math.round(e.y / 2)},${Math.round(e.w / 2)},${Math.round(e.h / 2)}`).sort().join('|');
  // between two reads: short, a read itself takes a few hundred ms (more on an iPhone)
  const POLL = Math.min(150, c.settleMs / 3);
  // How the crawl knows a screen stands still: two reads of the screen that agree (tree), or two
  // pictures that agree and then one read (picture). On an iPhone a read takes about 2 s
  // (WebDriverAgent walks the whole tree), a picture a fraction of that. crawl.settleBy "auto":
  // on an iPhone both are measured during the run, and pictures are taken once two of them (and
  // their comparison) cost less than one read. In the simulator reads: measured there, pictures
  // were not faster (Settings, 20 screens: 158 s against about 140 s).
  const cost = { read: [0, 0], shot: [0, 0] }; // [ms, count]
  const took = (k, t0) => {
    cost[k][0] += Date.now() - t0;
    cost[k][1]++;
  };
  const avg = (k) => cost[k][0] / cost[k][1];
  const byPicture = () => {
    const mode = c.settleBy || 'auto';
    if (mode !== 'auto') return mode === 'picture';
    return (driver.platform === 'ios-device' || c.settleAuto === 'any') && cost.read[1] >= 3 && cost.shot[1] >= 3 && 2 * avg('shot') < avg('read');
  };
  let pictureLogged = false;
  let stillShot = null; // { file, moves }: the last picture that stood still
  async function stillPicture() {
    const a = path.join(dir, '.still-a.png');
    const b = path.join(dir, '.still-b.png');
    await driver.screenshot(a);
    // an animation that never stops (a spinner, a live chart): the last picture after about 4 s
    for (let i = 0, t0 = Date.now(); i < 12 && Date.now() - t0 < 4000; i++) {
      await sleep(POLL);
      const t1 = Date.now();
      await driver.screenshot(b);
      const still = comparePng(a, b, null, { threshold: cfg.diff.threshold, minChangedRatio: Infinity }).ratio < cfg.diff.minChangedRatio;
      took('shot', t1);
      fs.renameSync(b, a);
      if (still) {
        stillShot = { file: a, moves };
        return true;
      }
    }
    stillShot = null;
    return false;
  }
  async function observeSettled(first = null) {
    if (c.settleMs > 0 && byPicture()) {
      if (!pictureLogged && (c.settleBy || 'auto') === 'auto') {
        pictureLogged = true;
        log('INFO', `a read of the screen takes ${(avg('read') / 1000).toFixed(1)} s, a picture ${(avg('shot') / 1000).toFixed(1)} s · waiting for a still picture from now on, then one read`);
      }
      await stillPicture();
      const o = await observe();
      // nearly empty: the screen is still loading its content, which a picture may not show
      if (o.els.length > 2 || (rootApp && appLabel(o.els) && appLabel(o.els) !== rootApp)) return o;
      return readsAgree(o);
    }
    return readsAgree(first || (await observe()));
  }
  async function readsAgree(o) {
    for (let i = 0; i < 5; i++) {
      await sleep(POLL);
      const n = await observe();
      const still = layout(n.els) === layout(o.els);
      o = n;
      if (still && o.els.length > 2) return o;
      if (still && rootApp && appLabel(o.els) && appLabel(o.els) !== rootApp) return o; // another app in front (a crash: the home screen)
    }
    return o;
  }
  // After a tap: a short wait, then reads until the layout stands still. Most taps start their
  // transition at once, so this is done after about half of settleMs. Only while the screen still
  // looks as before the tap is the full settleMs waited for, so a transition that starts late
  // (the app asks its server first) is not taken for a tap that did nothing.
  async function afterTap(before) {
    const t0 = Date.now();
    await sleep(POLL);
    if (c.settleMs > 0 && byPicture()) {
      let n = await observeSettled();
      if (before && layout(n.els) === layout(before.els)) {
        alertDue = true; // nothing moved: a system prompt may be in the way
        const left = c.settleMs - (Date.now() - t0);
        if (left > 0) await sleep(left);
        n = await observeSettled();
      }
      return n;
    }
    const first = await observe();
    // exactly a screen already kept, and not the one before the tap (going back, a tab): it is
    // there and complete, a second read would only say so again. Mid-transition both screens
    // are listed, so this is never the case while the screen still moves.
    // Its buttons must also be where they were kept: a screen still sliding in (no Reduce Motion)
    // can already be listed alone, at other places.
    const k = before && first.fp !== before.fp && byFp.get(first.fp);
    const placed = (a) => first.els.some((e) => (e.label || '') === (a.label || '') && (e.id || '') === (a.id || '') && Math.abs(e.x + e.w / 2 - a.x) <= 4 && Math.abs(e.y + e.h / 2 - a.y) <= 4);
    const fixed = k?.actions?.filter((a) => !a.page && Number.isFinite(a.x));
    if (k && !k.crash && first.els.length > 2 && fixed?.length && fixed.every(placed)) return first;
    let n = await observeSettled(first);
    const left = c.settleMs - (Date.now() - t0);
    if (before && layout(n.els) === layout(before.els)) {
      alertDue = true; // nothing moved: a system prompt may be in the way
      if (left > 0) await sleep(left);
      if (left > 0 || driver.alert) n = await observeSettled();
    }
    return n;
  }

  // Tap away onboarding sheets and hints until a wanted screen (predicate) is on screen, or
  // nothing is left to dismiss. Cookie and privacy screens are never touched.
  async function dismissInterstitials(o, want, why) {
    for (let i = 0; i < 3; i++) {
      if (want && want(o)) return o;
      if (isConsent(o.els)) return o;
      const b = dismissButton(o.els, dismissWords);
      if (!b) return o;
      log('INFO', `dismiss "${b.label}" (${why})`);
      await tapEl(b);
      await settle(1.5);
      o = await observeSettled();
    }
    return o;
  }

  const tapEl = async (e) => {
    const p = center(e);
    await driver.tap(p.x, p.y);
  };

  const submit = async (els) => {
    const buttons = els.filter((e) => /button/i.test(e.type) && e.enabled);
    const b = buttons.find((e) => SUBMIT.test(e.label)) || buttons.at(-1);
    if (b) await tapEl(b);
  };

  // A PIN prompt: the app's own number pad (buttons 0–9) or the system number pad (keys 0–9),
  // or a field, on a screen that says PIN (passcode, Geheimzahl, …), or a number pad next to a
  // secure field. A form with a user name and a password is a login, not a PIN.
  // The keys may be buttons, keys, or (an app's own pad drawn by hand) texts, cells or plain views;
  // labelled with their digit or, unlabelled, named by their id. Ten digits laid out as a pad (1–9
  // in three rows and three columns), so a calendar's day numbers or a list of digits are no pad.
  const digitOf = (e) => {
    if (!e.enabled || isField(e) || /^(application|window|image)$/i.test(e.type)) return null;
    return DIGIT.exec(e.label || '')?.[1] ?? (e.label ? null : DIGIT_ID.exec(e.id || '')?.[1] ?? null);
  };
  const keypadOf = (els) => {
    const pad = new Map();
    for (const e of els) {
      const d = digitOf(e);
      if (d === null) continue;
      const had = pad.get(d);
      // a button or key over a text with the same digit (a key with its label inside)
      if (!had || (!/^(button|key)$/i.test(had.type) && /^(button|key)$/i.test(e.type))) pad.set(d, e);
    }
    if (pad.size !== 10) return null;
    const mid = (e, k) => e[k] + e[k === 'x' ? 'w' : 'h'] / 2;
    const lines = (k) => {
      const v = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => mid(pad.get(String(d)), k)).sort((a, b) => a - b);
      return v.filter((x, i) => i === 0 || x - v[i - 1] > 8).length;
    };
    return lines('x') === 3 && lines('y') === 3 ? pad : null;
  };
  const pinField = (els) => els.find((e) => isSecure(e) || (isField(e) && PIN.test(`${e.label} ${e.value} ${e.id}`)));
  // A number pad is a PIN prompt when the screen says PIN (or code, password, unlock …), has a
  // secure field, or when a PIN is set for this run: then any number pad gets it, also one on a
  // screen that says only "Willkommen zurück".
  const isPin = (els) => {
    if (els.some(isSecure) && els.some((e) => isField(e) && !isSecure(e))) return false;
    const says = (re) => els.some((e) => re.test(`${e.label} ${e.value || ''} ${e.id || ''}`));
    const pad = keypadOf(els);
    if (says(PIN)) return !!(pad || pinField(els));
    return !!pad && (els.some(isSecure) || says(PAD_WORDS) || !!String(auth.pin ?? '').trim());
  };
  const isLogin = (els) => els.some(isSecure) && !isPin(els);
  const isOtp = (els) => !isLogin(els) && !isPin(els) && els.some((e) => isField(e) && OTP.test(`${e.label} ${e.value} ${e.id}`));

  async function manual(prompt, kind = 'manual') {
    log('WAIT', prompt);
    event('ask', { kind, prompt });
    await io.ask(kind, prompt);
    await settle(1.5);
  }

  async function login(els) {
    if (auth.mfa === 'manual' || !auth.username || !auth.password) {
      await manual('Login screen detected. Log in on the device, then continue.');
      return;
    }
    log('AUTH', 'login form detected · filling credentials');
    const user = els.find((e) => isField(e) && !isSecure(e));
    const pass = els.find(isSecure);
    if (user) {
      await tapEl(user);
      await driver.type(auth.username);
    }
    await tapEl(pass);
    await driver.type(auth.password);
    await submit((await observe()).els);
    await settle(2);

    let o = await observe();
    if (isOtp(o.els)) {
      let code;
      if (auth.mfa === 'totp' && auth.totpSecret) {
        code = totp(auth.totpSecret);
        log('AUTH', '2fa · totp code generated');
      } else {
        log('WAIT', '2fa · code required');
        event('ask', { kind: 'code', prompt: 'Enter the 2FA code you received.' });
        code = String(await io.ask('code', 'Enter the 2FA code you received.')).trim();
      }
      const field = o.els.find(isField);
      if (field) await tapEl(field);
      await driver.type(code);
      await submit((await observe()).els);
      await settle(2);
      o = await observe();
    }

    if (isLogin(o.els) || isOtp(o.els)) {
      if (!auth.fallbackManual) throw new Error('Automatic login failed and manual fallback is disabled.');
      log('WARN', 'auto-login failed · falling back to manual login');
      await manual('Automatic login failed. Log in on the device, then continue.');
    } else {
      log('AUTH', 'logged in · session kept for the rest of the run');
    }
  }

  // auth.pin: typed into a field, or tapped digit by digit on a number pad. Never retried with
  // the same PIN on the same prompt (a wrong PIN may lock the account); a second prompt that
  // looks different ("confirm your PIN") gets it once more.
  async function enterPin(o) {
    const pin = String(auth.pin ?? '').trim();
    if (!pin) {
      await manual('PIN screen detected. Enter the PIN on the device (or set auth.pin / SNAPPCRAWL_PIN), then continue.');
      return observeSettled();
    }
    const seen = new Set();
    for (let round = 0; round < 2 && isPin(o.els) && !seen.has(o.fp); round++) {
      seen.add(o.fp);
      const pad = keypadOf(o.els);
      const field = pinField(o.els);
      if (pad && /^\d+$/.test(pin)) {
        log('AUTH', `pin screen · tapping ${pin.length} digits on the number pad`);
        for (const d of pin) {
          await tapEl(pad.get(d));
          await settle(0.3);
        }
      } else if (field) {
        log('AUTH', `pin screen · typing ${pin.length} characters`);
        await tapEl(field);
        await settle(0.3);
        await driver.type(pin);
      } else break;
      await settle(1.5);
      o = await observeSettled();
      // no automatic submit on this screen: a button like "OK" or "Weiter"
      const ok = isPin(o.els) ? o.els.find((e) => /button/i.test(e.type) && e.enabled && SUBMIT.test(e.label)) : null;
      if (ok) {
        await tapEl(ok);
        await settle(1.5);
        o = await observeSettled();
      }
    }
    if (isPin(o.els)) {
      if (!auth.fallbackManual) throw new Error('The PIN was not accepted and manual fallback is disabled.');
      warn('the PIN was not accepted · not tried again (a wrong PIN may lock the account) · enter it on the device');
      await manual('Enter the PIN on the device, then continue.');
      o = await observeSettled();
    } else log('AUTH', 'pin accepted');
    return o;
  }

  // a login, a PIN, or a login followed by a PIN
  async function ensureAuth(o) {
    for (let i = 0; i < 3; i++) {
      if (isPin(o.els)) o = await enterPin(o);
      else if (isLogin(o.els)) {
        await login(o.els);
        o = await observeSettled();
      } else break;
    }
    return o;
  }

  /* ---------- the app intro: screens an app shows only on its first start ----------
   * keep   as it comes: an intro on a fresh app is crawled and marked one-time
   * skip   a warm-up first: tap through the intro, allow permission prompts, accept cookie
   *        banners, restart; repeated until the app opens the same way twice. Then the crawl.
   * fresh  reset the app first (simulator: its data and permissions; --reinstall: uninstall and
   *        install the given build; else you are asked to), so every run starts with the intro
   * Not set: the mode of the app's baseline, so a comparison run starts the same way. */
  function introMode() {
    if (c.intro && !['keep', 'skip', 'fresh'].includes(c.intro)) throw new Error(`intro must be keep, skip or fresh, not "${c.intro}"`);
    if (c.intro) return { mode: c.intro, inherited: false };
    const base = store.baselineFor?.(compareApp);
    let mode = null;
    try {
      mode = base ? store.readRun(base).meta.intro : null;
    } catch {}
    return { mode: mode || 'keep', inherited: !!mode && mode !== 'keep' };
  }

  async function resetApp() {
    const name = atlas.meta.appName || cfg.app.bundleId;
    if (c.reinstall) {
      if (!driver.reinstall) throw new Error('this device cannot install apps · leave out --reinstall');
      log('INFO', `intro.fresh reinstalling ${name} from ${path.basename(c.reinstall)}`);
      await driver.reinstall(c.reinstall);
    } else if (driver.resetData) {
      log('INFO', `intro.fresh resetting ${name} · documents, settings, caches, permissions`);
      await driver.resetData();
    } else {
      await manual(`Delete ${name} on the iPhone and install it again, so it starts like the first time (or crawl with --reinstall <App.app>). Then continue.`, 'prepare');
    }
  }

  const autoConsent = () => atlas.meta.intro === 'skip' || atlas.meta.intro === 'fresh';
  const hasTabBar = (els) => els.some((e) => e.tab || barOf(e) === 'tab');

  // Start the app and wait until it is in front. For a moment after a launch the simulator still
  // shows what was in front before (another app, or the home screen, whose label is empty), on a
  // cold start for several seconds; taken for the app's first screen, every tap after it would
  // look like a crash. Later launches wait for the app's own label.
  // An app that crashes while it starts (a fault in its startup, often only now and then) is
  // noted as a crash on launch, with the crash report when there is one, and started again: a
  // run is not lost to it. After three failed starts in a row the run stops.
  const launchCrashes = (atlas.meta.launchCrashes = []);
  let lastTap = ''; // '"Einstellungen" on s000': what came before a crash on launch
  async function launchApp() {
    for (let attempt = 1; ; attempt++) {
      const t0 = Date.now();
      try {
        return await launchOnce();
      } catch (e) {
        if (attempt >= 3) throw e;
        if (!e.notInFront) {
          // the launch command itself failed (a busy simulator): once more after a moment
          log('WARN', `app.launch failed · ${clip(e.message, 120)} · trying again (${attempt + 1}/3)`);
          await sleep(3000);
          continue;
        }
        const running = await (driver.appState ? driver.appState().then((x) => Number(x) >= 2) : driver.isRunning()).catch(() => true);
        const report = await driver.crashReport?.(t0).catch(() => null);
        if (running && !report) throw e; // started, but something else is in front: not a crash
        launchCrashes.push({ after: lastTap, at: new Date().toISOString(), ...(report ? { report: report.file, reason: report.reason, frame: report.frame } : {}) });
        log('ERROR', `app.crash on launch${lastTap ? ` (after tap ${lastTap})` : ''}${report ? ` · ${report.reason}${report.frame ? ` in ${report.frame}` : ''} · ${report.file}` : ''} · starting it again (${attempt + 1}/3)`);
      }
    }
  }
  async function launchOnce() {
    const before = c.launchMs ? appLabel((await observe()).els) : '';
    // the app itself in front before: the same label afterwards is the app, started again
    const itself = c.launchMs && !rootApp && before && (await driver.isRunning?.().catch(() => false));
    await driver.launch();
    await sleep(c.launchMs);
    if (!c.launchMs) return;
    const inFront = (l) => (rootApp ? l === rootApp : !!l && (l !== before || itself || l === atlas.meta.appName));
    const wait = c.launchTimeoutMs || Math.max(15_000, c.launchMs * 6);
    const until = Date.now() + wait;
    let label = appLabel((await observe()).els);
    if (!inFront(label)) log('INFO', `waiting for ${atlas.meta.appName || cfg.app.bundleId} to come to the front (${label || 'home screen'} still showing)`);
    while (!inFront(label) && Date.now() < until) {
      await sleep(500);
      label = appLabel((await observe()).els);
    }
    if (!inFront(label)) throw Object.assign(new Error(`${atlas.meta.appName || cfg.app.bundleId} did not come to the front within ${Math.round(wait / 1000)} s after the launch (${label || 'the home screen'} is showing) · does it start when you open it by hand in this simulator?`), { notInFront: true });
  }

  // One launch: tap through what is in the way until the app's own screens (a tab bar, a
  // login, nothing left to tap). Returns the number of taps and the first screen's fingerprint.
  async function throughIntro() {
    await launchApp();
    const tried = new Set();
    let taps = 0;
    let first = null;
    for (let i = 0; i < 25; i++) {
      if (driver.alert) {
        const a = await driver.alert().catch(() => null);
        if (a && isPermissionAlert(a.buttons)) {
          const b = pickButton(a.buttons, 'accept');
          log('INFO', `intro.skip alert "${clip(a.text.replace(/\s+/g, ' '), 50)}" → allow${b ? ` "${b}"` : ''}`);
          await driver.alertAction('accept', b);
          await settle();
          taps++;
          continue;
        }
      }
      const els = await driver.elements();
      const a = driver.alert ? null : alertFromElements(els);
      if (a) {
        const b = a.els.find((e) => e.label === pickButton(a.buttons, 'accept')) || a.els.at(-1);
        log('INFO', `intro.skip alert "${clip(a.text.replace(/\s+/g, ' '), 50)}" → allow "${b.label}"`);
        await tapEl(b);
        await settle();
        taps++;
        continue;
      }
      const fp = fingerprint(els);
      first ??= fp;
      if (isLogin(els) || isPin(els)) break; // the login and the PIN are handled by the crawl
      const consent = consentAccept(els);
      const b = consent || (hasTabBar(els) ? null : introButtons(els, { dismiss: dismissWords, blocklist: c.blocklist }).find((x) => !tried.has(`${fp}:${x.label}`)));
      if (!b) break;
      tried.add(`${fp}:${b.label}`);
      log('INFO', `intro.skip tap "${clip(b.label)}"${consent ? ' (cookie banner · accept)' : ''}`);
      await tapEl(b);
      await settle(1.5);
      taps++;
    }
    return { taps, first };
  }

  async function skipIntro() {
    let prev = null;
    let total = 0;
    for (let round = 1; round <= 4; round++) {
      const { taps, first } = await throughIntro();
      total += taps;
      if (taps === 0 || first === prev) break; // opens the same way as last time: nothing left
      prev = first;
    }
    log('INFO', `intro.skip done · ${total} tap${total === 1 ? '' : 's'} · restarting the app for the crawl`);
    atlas.meta.introTaps = total;
  }

  // First start: optional manual preparation, otherwise dismiss whatever covers the start screen.
  async function start() {
    const { mode, inherited } = introMode();
    atlas.meta.intro = mode;
    if (inherited) log('INFO', `intro ${mode} · like the baseline of this app`);
    if (mode === 'fresh') await resetApp();
    if (mode === 'skip') await skipIntro();
    await launchApp();
    let o = await ensureAuth(await observeSettled());
    if (c.prepare) {
      await manual('Bring the app to the screen where the crawl should start, then continue.', 'prepare');
      o = await ensureAuth(await observeSettled());
    } else if (atlas.meta.intro !== 'fresh') o = await dismissInterstitials(o, null, 'start'); // fresh: the intro is what you want to see
    rootApp = appLabel(o.els);
    return o;
  }

  // Later starts should reach one of `targets` (the screens of the path being replayed):
  // dismiss what is in the way, leave privacy decisions to the user.
  async function relaunch(targets) {
    await launchApp();
    let o = await ensureAuth(await observeSettled());
    const hit = (x) => targets.some((t) => is(x, t));
    if (hit(o)) return o;
    // just after a start the tree can still hold parts of the screen the app was on before
    // (Contacts: two elements of the contact it showed): once more after a moment, before taking
    // it for another screen and going back from it
    if (!known(o)) {
      await settle();
      o = await ensureAuth(await observeSettled());
      if (hit(o)) return o;
    }
    // Apps that remember where they were (iOS Settings) open on that screen again: a screen
    // with a back button. Back to the path, rather than taking it for a new launch screen
    // (an intro shown once ends on a screen without a back button).
    for (let i = 0; i < 4 && !hit(o) && !is(o, entry); i++) {
      const k = known(o);
      const back = !k?.oneTime && o.els.find((e) => /button/i.test(e.type) && (e.back || /^(back|zurück)$/i.test(e.label)));
      if (!back) break;
      if (i === 0) log('INFO', `opened on ${k ? `${k.id} "${clip(k.name, 40)}"` : `"${clip(nameOf(o.els, screenSize(o.els)), 40)}"`} · it remembers where it was · going back`);
      const before = o;
      await tapEl(back);
      await settle();
      o = await observeSettled();
      if (o.fp === before.fp) break;
    }
    if (hit(o)) return o;
    o = await dismissInterstitials(o, hit, 'after launch');
    if (!hit(o) && isConsent(o.els)) {
      if (c.prepare) {
        await manual('A cookie or privacy screen appeared. Decide on the device, bring the app back to the start screen, then continue.', 'prepare');
        o = await ensureAuth(await observeSettled());
      } else warn('cookie or privacy screen after launch · not decided automatically (decide once on the device, or use --prepare)');
    }
    return o;
  }

  /* ---------- following the baseline ----------
   * With a baseline for this app (and crawl.follow not false), a run repeats the baseline:
   * its screens first, in its order, each with its actions in its order; a tap that lands
   * somewhere else than in the baseline is tried once more after a fresh start. Only then the
   * rest is explored. Each screen keeps the baseline screen it matches (s.base), the diff uses it. */
  let follow = null;
  const akey = (a) => `${a.type}:${a.label}`;
  const pathKeyOf = (refs) => refs.map((r) => `${r.type}:${r.id || r.label}`).join(' > ');
  const usedBase = new Set();
  // per screen: its action (by akey) → the baseline action it is, by label or by place
  const pairOf = new Map();
  const pairFor = (s, act) => pairOf.get(s.id)?.get(akey(act)) || null;
  function loadFollow() {
    if (c.follow === false) return;
    const id = store.baselineFor?.(compareApp);
    if (!id) return;
    let b;
    try {
      b = store.readRun(id);
    } catch {
      return;
    }
    const screens = (b.screens || []).filter((x) => !x.crash);
    if (!screens.length) return;
    // the order in which the baseline explored its screens (meta.order), else the order it found them
    const explored = b.meta?.order || [];
    const index = new Map(screens.map((x, i) => [x.id, explored.includes(x.id) ? explored.indexOf(x.id) : explored.length + i]));
    follow = { id, screens, byId: new Map(screens.map((x) => [x.id, x])), index, edges: b.edges || [] };
    atlas.meta.followed = id;
    log('INFO', `follow baseline ${id} · its ${screens.length} screens first, in its order`);
  }
  // Where the baseline went with this action from this screen.
  function expected(s, act) {
    if (!follow || !s?.base) return null;
    const was = pairFor(s, act)?.base || act; // a renamed button: where its old label led
    const e = follow.edges.find((x) => x.from === s.base && akey(x.action) === akey(was));
    return e ? follow.byId.get(e.to) || null : null;
  }
  // The baseline screen o is: where the baseline's tap led, the same path, or the most similar.
  function matchBase(o, pathRefs, parent, act) {
    if (!follow) return null;
    const free = (b) => b && !usedBase.has(b.id);
    const exp = parent && act ? expected(parent, act) : null;
    // where the baseline's tap led, possibly changed: the same tolerance as for a second try
    if (free(exp) && score(o, exp) >= threshold * 0.75) return exp;
    const pk = pathKeyOf(pathRefs);
    const byPath = follow.screens.find((b) => free(b) && !b.oneTime && pathKeyOf(b.path || []) === pk && score(o, b) > 0);
    if (byPath) return byPath;
    let best = null;
    let top = threshold;
    for (const b of follow.screens) {
      if (!free(b)) continue;
      const v = score(o, b);
      if (v >= top) [best, top] = [b, v];
    }
    return best;
  }

  // A picture that differs between runs only by timing is noise in every comparison. It is kept
  // once a second picture a moment later agrees with it and it shows no scroll bar (iOS shows a
  // list's scroll bar for a moment when the list appears or grows). This also waits out the
  // last points of a sheet sliding in and system colors fading. A screen that never stands
  // still (an animation) keeps its last picture, after about 3 s.
  async function steadyShot(shot, size) {
    // the picture that stood still a moment ago, nothing tapped since, no scroll bar showing
    if (stillShot && stillShot.moves === moves && fs.existsSync(stillShot.file) && !fileHasScrollBar(stillShot.file, size?.w)) {
      fs.copyFileSync(stillShot.file, shot);
      return true;
    }
    await driver.screenshot(shot);
    for (let i = 0; i < 6 && c.settleMs > 0; i++) {
      const bar = fileHasScrollBar(shot, size?.w);
      await sleep(bar ? 500 : 200);
      const again = `${shot}.next.png`;
      const t1 = Date.now();
      await driver.screenshot(again);
      const still = !bar && comparePng(shot, again, null, { threshold: cfg.diff.threshold, minChangedRatio: Infinity }).ratio < cfg.diff.minChangedRatio;
      took('shot', t1);
      fs.renameSync(again, shot);
      if (still) break;
    }
  }

  /* ---------- scrolling (crawl.scroll) ----------
   * A slow swipe over 30 % of the height (a fast one flings the list so far that nothing is on
   * both reads). How far the content really moved is measured on the elements both reads have.
   * Pages end when nothing moves any more, at crawl.maxScrollPages, or when no element is on
   * both reads (then the pictures cannot be joined). Afterwards the screen is scrolled back up. */
  const SCROLL = c.scroll ? Math.max(1, Number(c.maxScrollPages) || 5) : 0;
  const EXPLORE = c.mode === 'explore'; // else a test: nothing that would change data is tapped (see WRITES)
  const swipeUp = (size) => driver.swipe(size.w / 2, size.h * 0.7, size.w / 2, size.h * 0.4, { duration: 1 });
  const swipeDown = (size) => driver.swipe(size.w / 2, size.h * 0.4, size.w / 2, size.h * 0.7, { duration: 1 });
  async function scrollPages(o, size, shot) {
    // how far down: a fixed length (crawl.maxScrollPages half screens), not a number of swipes,
    // whose reach varies with the momentum; what lies beyond is cut off in every run alike
    const reach = SCROLL * size.h * 0.5;
    const pages = [];
    let prev = o;
    let offset = 0;
    for (let p = 1; p <= SCROLL * 3 && offset < reach; p++) {
      await swipeUp(size);
      let n = await observeSettled();
      if (appLabel(n.els) !== appLabel(o.els)) break; // the swipe left the screen (a sheet closed)
      if (p === 1) {
        const top = floatingTop(o.els, n.els, size);
        if (top) pages.bottom = Math.min(contentBottom(o.els, size), top);
        pages.overlays = fixedOverlays(o.els, n.els, size).filter((r) => !top || r.y < top);
      }
      let moved = shiftBetween(prev.els, n.els);
      if (moved == null && p === 1) {
        // the first read may still have held parts of the screen before (a push animating in):
        // nothing in common with it says nothing; back up and measure from a fresh read
        await swipeDown(size);
        prev = await observeSettled();
        await swipeUp(size);
        n = await observeSettled();
        moved = shiftBetween(prev.els, n.els);
      }
      if (moved == null) break; // too far to join
      if (moved < 4) {
        pages.ended = true; // the end of the content
        break;
      }
      const file = `${shot}.p${p}.png`;
      await steadyShot(file, size);
      // measured again after the picture: the last points of the deceleration would put the seam
      // a pixel or two off
      const m = await observe();
      const d = shiftBetween(prev.els, m.els) ?? shiftBetween(prev.els, n.els);
      offset += d;
      pages.push({ els: m.els, fp: m.fp, sig: m.sig, offset, file });
      prev = m;
    }
    // back up (a little more than down: the list bounces at the top)
    for (let i = 0; i <= pages.length; i++) await swipeDown(size);
    await observeSettled();
    if (pages.length) {
      const scale = await pngScale(shot, size);
      const bottom = pages.bottom || contentBottom(o.els, size);
      // something at the bottom that is not content (a search field, a toolbar): it changes while
      // scrolling, so nothing of the lower pages near it is used
      const busy = !!pages.bottom || o.els.some((e) => /^(searchfield|textfield|toolbar)$/i.test(e.type) && e.y + e.h / 2 > size.h * 0.75);
      const ok = stitch([{ file: shot, offset: 0 }, ...pages], { scale, bottom, out: shot, limit: bottom + reach, overlays: pages.overlays || [], ended: !!pages.ended, keepEnd: !busy, plainEnd: !pages.bottom && contentBottom(o.els, size) === size.h - 34 });
      pages.calm = bottom - EDGE; // on the lower pages, only what lies above this line counts
      pages.endsCalm = !!pages.ended && !busy; // except on the last one at the end of a list without a floating bar
      pages.limit = bottom + reach; // the content ends here (points), for actions and texts too
      if (!ok) log('WARN', `pages of different sizes · only the first one is kept as the picture`);
    }
    for (const p of pages) fs.rmSync(p.file, { force: true });
    return pages;
  }
  // Back to the top of a screen that is shown scrolled down (iOS keeps a list's place): swipe down
  // until nothing moves any more.
  async function toTop(o, size) {
    for (let i = 0; i < SCROLL * 3 + 2; i++) {
      await swipeDown(size);
      const n = await observeSettled();
      const d = shiftBetween(o.els, n.els);
      o = n;
      if (d == null || d > -4) break;
    }
    return o;
  }
  const pngScale = async (file, size) => {
    const b = fs.readFileSync(file);
    return b.readUInt32BE(16) / size.w; // PNG width from the IHDR chunk
  };

  // Bring an action of a page below into view: scroll toward its page until it is visible.
  const findEl = (els, a) => (a.id && els.find((e) => e.id === a.id)) || els.find((e) => e.type === a.type && e.label && e.label === a.label);
  const pageOf = (o, s) => {
    let best = 0;
    let top = score({ ...o, fp: '' }, { ...s, pages: [] });
    for (const [i, p] of (s.pages || []).entries()) {
      const v = o.fp === p.fp ? 1 : similarity(o.sig, p.sig);
      if (v > top) [best, top] = [i + 1, v];
    }
    return best;
  };
  // Before a tap: the element must be in the open part of the screen, not under a bar or a
  // floating search field. Scroll toward it: by its place when it is listed, else toward its page.
  async function seek(o, a, s) {
    if (!SCROLL || !s) return o;
    const size = s.size || screenSize(o.els);
    const top = size.h * 0.12;
    // a search or text field floating over the bottom of the list covers what lies under it
    const field = () => Math.min(Infinity, ...o.els.filter((e) => /^(searchfield|textfield)$/i.test(e.type) && e.y > size.h * 0.6).map((e) => e.y));
    const bottom = () => Math.min(s.bottom || Infinity, field(), contentBottom(o.els, size)) - 8;
    for (let i = 0; i < ((s.pages?.length || 0) + 1) * 2; i++) {
      const e = findEl(o.els, a);
      const y = e && e.y + e.h / 2;
      if (e && y > top && y < bottom()) return o;
      if (!e && !a.page) return o; // not listed and on the first page: nothing to scroll to
      if (!s.pages && !(e && y >= bottom())) return o;
      const up = e ? y >= bottom() : pageOf(o, s) < a.page;
      await (up ? swipeUp(size) : swipeDown(size));
      const n = await observeSettled();
      if (n.fp === o.fp) return n; // nothing moved: as far as it goes
      o = n;
    }
    return o;
  }


  async function register(o, depth, pathRefs, via, parent = null, base = null) {
    // following the baseline: buttons it had here and that are missing now may only come a
    // moment later (Calendar on a copy just booted hangs its toolbar in seconds after the rest).
    // Read again a few times before the screen is kept without them.
    if (base?.actions?.length) {
      const missing = (x) => base.actions.filter((a) => !a.page && !a.tab && !findEl(x.els, a)).length;
      for (let i = 0; i < 3 && missing(o); i++) {
        await sleep(c.settleMs);
        const n = await observeSettled();
        if (!n.els.length || appLabel(n.els) !== appLabel(o.els)) break;
        if (missing(n) < missing(o)) o = n;
      }
    }
    const size = screenSize(o.els);
    const id = `s${String(atlas.screens.length).padStart(3, '0')}`;
    const file = `screens/${id}.png`;
    const shot = path.join(dir, file);
    // a permission prompt over a new screen (the camera, the location): answered before its picture
    if (driver.alert) {
      const a = await driver.alert().catch(() => null);
      if (a && isPermissionAlert(a.buttons)) {
        await answerAlert(a);
        const n = await observeSettled();
        if (n.els.length && appLabel(n.els) === appLabel(o.els)) o = n;
      }
    }
    const reused = await steadyShot(shot, size);
    // read once more now that the picture is steady: a read just after a tap can still hold parts
    // of the screen before (its texts, its search bar), which would end up in this screen's texts
    // and in where its tall picture ends. Not needed when the read came after a still picture.
    const now = reused ? o : await observe();
    if (now.fp !== o.fp && now.els.length && appLabel(now.els) === appLabel(o.els)) o = { ...o, els: now.els, fp: now.fp, sig: now.sig };
    // crawl.scroll: the pages below, their actions and texts, one tall picture
    const pages = SCROLL && !isConsent(o.els) && mayScroll(o.els, size) ? await scrollPages(o, size, shot) : [];
    const consent = isConsent(o.els);
    // with --intro skip or fresh you asked for cookie banners to be accepted: the banner is
    // kept as a screen whose only action is accepting it
    const yes = consent && autoConsent() ? consentAccept(o.els) : null;
    const pick = (els) => actionsOf(els, size, c.blocklist, { webLinks: c.webLinks, prefer: [].concat(c.prefer || []), maxPerList: Number(c.maxPerList) || 0, explore: EXPLORE });
    const { actions, blocked, web, limited, left = [] } = yes ? { actions: [{ type: yes.type, label: yes.label, id: yes.id, x: center(yes).x, y: center(yes).y, tier: 'nav' }], blocked: [], web: [], limited: 0 } : consent ? { actions: [], blocked: [], web: [], limited: 0 } : pick(o.els);
    if (depth < c.maxDepth) prog.total += actions.length;
    let paired = null;
    if (base) {
      // each action is paired with the baseline's by label or by place (renamed, moved);
      // the baseline's order first, actions it did not have after them
      paired = pairActions(actions, size, base.actions || [], base.size);
      const byKey = new Map(paired.pairs.map((p) => [akey(p.cur), p]));
      const order = new Map((base.actions || []).map((a, i) => [a, i]));
      const rank = (a) => order.get(byKey.get(akey(a))?.base) ?? 1e9;
      actions.sort((a, b) => rank(a) - rank(b));
      pairOf.set(id, byKey);
    }
    // what the screen says, for comparisons in words (what an agent reads instead of pixels)
    // a page's elements up to the cut of the tall picture (see scrollPages)
    const upTo = (p) => p.els.filter((e) => (!pages.limit || e.y + e.h / 2 + p.offset <= pages.limit) && (!pages.calm || e.y + e.h / 2 <= pages.calm || (pages.endsCalm && p === pages.at(-1) && e.y + e.h / 2 <= pages.calm + EDGE)));
    // where each text is (points on the whole page, the first time it occurs): a text that changes
    // by itself (a clock, live data) is recognised by its place when it is learned (src/learn.js)
    const allEls = [...o.els.map((e) => [e, 0]), ...pages.flatMap((p) => upTo(p).map((e) => [e, p.offset]))];
    const textAt = new Map();
    for (const [e, dy] of allEls) {
      if (e.web || /^(application|window|other)$/i.test(e.type)) continue;
      const t = clip(String(e.label || e.value || '').replace(/\s+/g, ' ').trim(), 80);
      if (t && !textAt.has(t) && textAt.size < 200) textAt.set(t, [e.x, e.y + dy, e.w, e.h].map(Math.round));
    }
    const texts = [...textAt.keys()];
    // the actions of the pages below, with their page and their place on the whole page
    if (pages.length && !consent) {
      const seen = new Set(actions.map(akey));
      for (const [i, p] of pages.entries()) {
        const r = pick(upTo(p));
        for (const l of r.left) if (!left.includes(l)) left.push(l);
        for (const a of r.actions) {
          if (a.tab || seen.has(akey(a))) continue;
          seen.add(akey(a));
          actions.push({ ...a, y: a.y + p.offset, page: i + 1 });
          if (depth < c.maxDepth) prog.total++;
        }
      }
    }
    const s = { id, name: uniqueName(names, nameOf(o.els, size, via)), fp: o.fp, sig: o.sig, depth, path: pathRefs, parent, screenshot: file, elements: o.els.length, size, actions, blocked, texts, textAt: [...textAt.values()] };
    // the selected tab leads here (the first screen kept with it selected is the tab's own; the
    // start screen's tab is never tapped): the way back to it, see goTo
    const selTab = tabEls(o.els).find((e) => e.selected);
    if (selTab && !tabs.has(tabKey(selTab))) tabs.set(tabKey(selTab), id);
    if (left.length) s.left = left; // test mode: would change data, not tapped
    const focus = dialogOf(o.els, size);
    if (focus && !pages.length) s.focus = focus;
    if (pages.length) s.pages = pages.map((p) => ({ offset: Math.round(p.offset), fp: p.fp, sig: p.sig }));
    if (pages.bottom) s.bottom = Math.round(pages.bottom); // where a floating bar covers the content
    if (base) {
      s.base = base.id;
      usedBase.add(base.id);
    }
    if (consent) s.consent = true;
    if (limited) s.limited = limited;
    atlas.screens.push(s);
    byFp.set(o.fp, s);
    for (const p of s.pages || []) if (!byFp.has(p.fp)) byFp.set(p.fp, s);
    byId.set(id, s);
    save();
    log('INFO', `screen.new ${id} "${s.name}" · ${o.els.length} elements · ${actions.length} actions · depth ${depth}${pages.length ? ` · ${pages.length + 1} pages, ${Math.round(pages.at(-1).offset + size.h)} pt` : ''}`);
    for (const b of blocked) log('WARN', `action.skip "${b}" (blocklist)`);
    if (s.left) log('STEP', `test mode · not tapped, would change data: ${s.left.map((l) => `"${clip(l, 40)}"`).join(', ')}`);
    for (const w of web) log('STEP', `action.skip "${clip(w)}" (web link)`);
    if (limited) log('STEP', `action.skip ${limited} more list item${limited === 1 ? '' : 's'} (max ${c.maxPerList} per list)`);
    for (const p of paired?.pairs.filter((x) => x.hint) || []) {
      if (p.kind === 'renamed') log('INFO', `follow ${id} "${clip(p.base.label)}" is now "${clip(p.cur.label)}" · same place · tapped as in the baseline`);
      else log('INFO', `follow ${id} "${clip(p.cur.label)}" moved · ${describeMove({ dx: Math.round(p.cur.x - p.base.x), dy: Math.round(p.cur.y - p.base.y) })} · tapped as in the baseline`);
    }
    event('screen', { id, name: s.name, depth, screenshot: file, elements: s.elements });
    return s;
  }

  function addEdge(from, to, act) {
    if (atlas.edges.some((e) => e.from === from.id && e.to === to.id)) return;
    const edge = { from: from.id, to: to.id, action: { type: act.type, label: act.label }, label: `tap ${clip(act.label || act.type, 18)}` };
    atlas.edges.push(edge);
    event('edge', edge);
  }

  // Screens from the entry point to s, following the screen each one was discovered from.
  const chain = (s) => {
    const out = [];
    for (let x = s; x; x = x === entry ? null : x.parent ? byId.get(x.parent) : null) out.unshift(x);
    return out;
  };
  const ancestry = (s) => {
    const ids = [];
    for (let x = s; x; x = x.parent ? byId.get(x.parent) : null) ids.push(x.id);
    return ids;
  };

  // The app no longer opens on the entry screen, twice in a row on the same other screen
  // (typically an onboarding that is shown once): that screen becomes the launch screen and
  // everything only reachable through the old entry is one-time. Not a warning.
  let miss = null;
  async function checkEntry(o) {
    if (is(o, entry) || isConsent(o.els)) {
      miss = null;
      return;
    }
    const k = known(o);
    if (k?.oneTime) return;
    const key = k ? k.id : `new:${o.fp}`;
    miss = miss?.key === key ? { key, n: miss.n + 1 } : { key, n: 1 };
    if (miss.n < 2) return;
    miss = null;
    const next = k || (await register(o, 0, [], null, null, matchBase(o, [], null, null)));
    const cut = next.path.length;
    let n = 0;
    for (const s of atlas.screens) {
      if (ancestry(s).includes(next.id)) s.path = s.path.slice(cut); // paths relative to the launch screen
      else if (!s.oneTime) {
        s.oneTime = true;
        n++;
      }
    }
    next.launch = true;
    next.parent = null;
    entry = next;
    log('INFO', `launch screen is now ${next.id} "${next.name}" · ${n} one-time screen${n === 1 ? '' : 's'} before it`);
    event('launch', { id: next.id });
    save();
  }

  // From screens[k] (on screen now) along the taps to the last of screens. Every step is
  // checked by similarity; a step that lands elsewhere gets the dismiss treatment.
  // An element not there (yet): a toolbar that comes a moment after the rest of the screen
  // (Calendar on a copy just booted). A few reads more before tapping at the place it had,
  // where there may be nothing now.
  async function untilThere(o, ref) {
    for (let i = 0; i < 3 && !ref.page && !findEl(o.els, ref); i++) {
      await sleep(c.settleMs);
      const n = await observeSettled();
      if (!n.els.length || appLabel(n.els) !== appLabel(o.els)) break;
      o = n;
    }
    return o;
  }

  // Nearly screen t (a part of it missing): it may still be coming together, a toolbar hung in
  // late after a start. Read again a few times before calling it another screen.
  async function nearly(o, t) {
    let m = score(o, t);
    for (let i = 0; i < 3 && m < threshold && m >= threshold * 0.6; i++) {
      await sleep(c.settleMs);
      const n = await observeSettled();
      const v = score(n, t);
      if (v > m) [o, m] = [n, v];
    }
    return o;
  }

  async function replayFrom(o, steps, k) {
    for (let i = k + 1; i < steps.length; i++) {
      o = await untilThere(await seek(o, steps[i].path.at(-1), steps[i - 1]), steps[i].path.at(-1));
      const p = locate(o.els, steps[i].path.at(-1));
      await driver.tap(p.x, p.y);
      await settle();
      o = await nearly(await ensureAuth(await observeSettled()), steps[i]);
      if (!is(o, steps[i])) o = await dismissInterstitials(o, (x) => is(x, steps[i]), 'replay');
      if (!is(o, steps[i])) return { o, ok: false };
    }
    return { o, ok: true };
  }
  const deepest = (o, steps) => {
    for (let j = steps.length - 1; j >= 0; j--) if (is(o, steps[j])) return j;
    return -1;
  };

  // Bring the app to screen s. Without a restart first: stay, or from the screen that is
  // showing, or after going back up to 3 times, follow the path from a screen on it (the
  // screens from the entry point to s). Else relaunch and replay the path from the deepest
  // screen of it that is showing; a failed replay is retried once from a fresh start.
  // fresh: always restart (a second try of a tap that led elsewhere).
  /* ---------- keeping settings as they were (crawl.keepSettings) ----------
   * The crawl taps nearly everything, but it should map the app, not change it: a run that
   * leaves a switch flipped or another language chosen changes what the next run finds.
   * After each tap: a switch that changed is tapped back; on a choice screen (reached through
   * "Sprache, Deutsch"), the row it was reached through is read again and, when its value
   * changed, the old value is chosen again. What cannot be set back is reported. */
  const SWITCH = /^(switch|checkbox|toggle)$/i;
  const settings = (atlas.meta.settings = []);
  // a row's setting: its label and value, or "Label, Value" in the label alone
  const settingOf = (e) => {
    if (e.value && e.label) return { key: e.label, value: String(e.value) };
    const m = /^(.+?), (.+)$/.exec(e.label || '');
    return m ? { key: m[1], value: m[2] } : null;
  };
  const valueOf = (e) => settingOf(e)?.value ?? '';
  const rowOf = (els, key) => els.find((e) => TAPPABLE.test(e.type) && settingOf(e)?.key === key);
  async function findRow(o, label, size) {
    for (let i = 0; i <= (SCROLL || 3); i++) {
      const e = o.els.find((x) => x.label === label && x.y > size.h * 0.1 && x.y + x.h / 2 < contentBottom(o.els, size));
      if (e) return e;
      await swipeUp(size);
      const n = await observeSettled();
      if (n.fp === o.fp) return null;
      o = n;
    }
    return null;
  }
  async function keepSettings(s, act, before) {
    const size = s.size || screenSize(before.els);
    if (SWITCH.test(act.type)) {
      const was = findEl(before.els, act)?.value;
      // the switch where it can be tapped: further down a long screen it is scrolled to first
      // (a tap at a place below the screen would hit the bar there, or nothing)
      let o = await current();
      if (!is(o, s)) o = await goTo(s);
      if (!o) return;
      o = await seek(o, act, s);
      const e = findEl(o.els, act);
      if (!e) return void warn(`switch "${clip(act.label, 50)}" on ${s.id} not found again · not checked`);
      if (e.value === was) return;
      await tapEl(e);
      // read again where it is: a list that reloads on the tap may be at its top again
      let n = await observeSettled();
      if (!findEl(n.els, act)) {
        const back = is(n, s) ? n : await goTo(s);
        if (back) n = await seek(back, act, s);
      }
      const ok = findEl(n.els, act)?.value === was;
      settings.push({ screen: s.id, name: s.name, setting: act.label, from: was, to: e.value, restored: ok });
      if (ok) log('INFO', `switch "${clip(act.label, 50)}" on ${s.id} set back to ${was === '1' ? 'on' : 'off'}`);
      else warn(`switch "${clip(act.label, 50)}" on ${s.id} changed and could not be set back`);
      return;
    }
    const parent = s.entry && byId.get(s.parent);
    if (!parent) return;
    // after every tap here, wherever it led: a choice may stay, close the picker or open a page
    // about what was chosen (Siri > Sprache > "Englisch (Indien)")
    let o = await goTo(parent);
    const row = o && rowOf(o.els, s.entry.key);
    if (!row || valueOf(row) === s.entry.value) return;
    const changed = valueOf(row);
    log('INFO', `"${clip(act.label, 40)}" on ${s.id} changed "${s.entry.key}" to "${clip(changed, 40)}" · choosing "${clip(s.entry.value, 40)}" again`);
    await tapEl(row);
    o = await observeSettled();
    const old = await findRow(o, s.entry.value, size);
    if (old) {
      await tapEl(old);
      await settle();
    }
    o = await goTo(parent);
    const after = o && rowOf(o.els, s.entry.key);
    const ok = !!after && valueOf(after) === s.entry.value;
    settings.push({ screen: s.id, name: s.name, setting: s.entry.key, from: s.entry.value, to: changed, restored: ok });
    if (!ok) warn(`"${s.entry.key}" changed to "${clip(changed, 40)}" by a tap on ${s.id} and could not be set back to "${clip(s.entry.value, 40)}"`);
  }

  async function goTo(s, { fresh = false } = {}) {
    if (s.oneTime) return null;
    const steps = chain(s);
    let o = await current();
    if (!fresh) {
      if (is(o, s)) return o;
      for (let backs = 0; backs <= 3; backs++) {
        const k = deepest(o, steps);
        if (k >= 0) {
          const r = await replayFrom(o, steps, k);
          if (r.ok) {
            log('STEP', `replay ${s.id} ok · from ${steps[k].id} without a restart`);
            return r.o;
          }
          break; // off the path: restart
        }
        // a tab of the tab bar that leads to a screen on the path (the deepest one): one tap there
        const onPath = (e) => (e.selected ? -1 : steps.findIndex((x) => x.id === tabs.get(tabKey(e))));
        const tab = backs < 3 ? tabEls(o.els).filter((e) => onPath(e) >= 0).sort((a, b) => onPath(b) - onPath(a))[0] : null;
        if (tab) {
          const before = o;
          await tapEl(tab);
          o = await afterTap(before);
          log('STEP', `back to ${byId.get(tabs.get(tabKey(tab))).id} through the tab "${clip(tab.label || tab.id, 40)}"`);
          if (is(o, s)) return o;
          if (o.fp === before.fp) break;
          continue;
        }
        const back = backs < 3 && o.els.find((e) => /button/i.test(e.type) && isBack(e));
        if (!back) break;
        const before = o;
        await tapEl(back);
        o = await afterTap(before);
        if (is(o, s)) return o;
        if (o.fp === before.fp) break; // going back did nothing: restart
      }
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      o = await relaunch(steps);
      await checkEntry(o);
      if (s.oneTime) return null;
      const path = chain(s); // the entry point may have moved
      let k = deepest(o, path);
      // no screen of the path recognised: it may still be coming together after the start
      for (let i = 0; i < 3 && k < 0; i++) {
        await sleep(c.settleMs);
        o = await observeSettled();
        k = deepest(o, path);
      }
      if (k >= 0) o = (await replayFrom(o, path, k)).o;
      o = await nearly(o, s);
      const m = score(o, s);
      if (m >= threshold) {
        log('STEP', `replay ${s.id} ok · match ${m.toFixed(2)}`);
        return o;
      }
      if (attempt === 1) log('INFO', `replay to ${s.id} landed elsewhere (match ${m.toFixed(2)}) · starting the app once more`);
    }
    warn(`replay to ${s.id} "${s.name}" failed twice · skipping its remaining actions`);
    return null;
  }

  // 4 = in front. Drivers without app state: running or not, plus who owns the screen.
  const appState = async () => (driver.appState ? Number(await driver.appState()) : (await driver.isRunning()) ? 4 : 1);

  try {
    await driver.resolve();
    atlas.meta.device = { platform: driver.platform, name: driver.name, runtime: driver.runtime, udid: driver.udid };
    if (driver.statusBar) atlas.meta.device.statusBar = driver.statusBar; // points, used to mask it in diffs
    log('INFO', `device ${driver.name} · ${driver.runtime} · ${driver.udid}`);
    if (driver.copied) {
      atlas.meta.device.golden = driver.copied.udid; // the run started from its state
      log('INFO', `a fresh copy of the golden simulator · reduce motion on · deleted after the run`);
    }
    // an iPhone's settings cannot be changed from here: Reduce Motion is switched on by hand
    if (driver.platform === 'ios-device') log('INFO', 'faster on an iPhone with Reduce Motion on: Settings > Accessibility > Motion (Einstellungen > Bedienungshilfen > Bewegung)');
    try {
      atlas.meta.appName = (await driver.listApps()).find((a) => a.bundleId === cfg.app.bundleId)?.name || '';
    } catch {}
    log('INFO', `app.launch ${atlas.meta.appName ? atlas.meta.appName + ' · ' : ''}${cfg.app.bundleId}`);
    event('run', { id: runId, device: atlas.meta.device });
    if (c.against) {
      const id = store.baselineFor?.(c.against);
      if (!id) throw new Error(`no baseline for ${c.against} · crawl it first (or both at once: crawl --bundle ${c.against} --then ${cfg.app.bundleId})`);
      Object.assign(atlas.meta, { against: c.against, baseline: id });
      log('INFO', `compared with the baseline of ${c.against} · ${id}`);
    }

    loadFollow();
    const first = await start();
    root = await register(first, 0, [], null, null, matchBase(first, [], null, null));
    entry = root;
    if (root.consent && !root.actions.length) warn(`the start screen asks for a cookie or privacy decision · not decided automatically. Decide once on the device, or crawl with --prepare`);
    // nothing on it a crawler can tap: drawn controls without accessibility (an image of a
    // click wheel), or a list the tree does not show as one. Such a check only compares this one
    // screen, which it says, instead of passing quietly.
    else if (!root.actions.length && !root.left?.length) {
      // only a back button: the app opened on an inner screen it remembered (Calendar on an event)
      const inner = first.els.some((e) => /button/i.test(e.type) && isBack(e));
      atlas.meta.nothingToTap = inner ? 'inner' : 'drawn';
      if (inner) warn(`the app opened on an inner screen ("${clip(root.name, 40)}", only a way back) · it remembers where it was, so the run only covers this screen. Bring the app to its start screen once (on a golden simulator: snappcrawl golden open, then close)`);
      else warn(`nothing to tap on the start screen (${first.els.length} elements, no button, cell or link) · its controls are not visible to accessibility, so the run only covers this screen. Give them accessibility labels and traits (.accessibilityLabel, .accessibilityAddTraits(.isButton))`);
    }
    // Level by level (breadth-first). Within a level, screens reached through navigation are
    // explored before those reached through buttons, and those before list items.
    const queue = [root];
    const reachedBy = new Map(); // screen id → tier of the action that found it
    const rankOf = (x) => TIERS.indexOf(reachedBy.get(x.id) || 'nav');
    // following a baseline: its screens first, in its order; then the rest
    const order = (x) => (x.base && follow ? [0, follow.index.get(x.base)] : [1, x.depth, rankOf(x)]);
    const before = (a, b) => {
      const [x, y] = [order(a), order(b)];
      for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
      return false;
    };
    const next = () => {
      let b = 0;
      for (let i = 1; i < queue.length; i++) if (before(queue[i], queue[b])) b = i;
      return queue.splice(b, 1)[0];
    };
    let tabsSaved = 0; // tab taps saved (see tabs)
    // crawl.maxSameItems: when the first n entries of a list (transactions, messages, accounts)
    // each open the same kind of screen, the others would only open it again: they are left out.
    // An entry the baseline tapped is still tapped, so a comparison keeps its screens.
    const SAME = c.maxSameItems === undefined ? 2 : Number(c.maxSameItems) || 0;
    const itemsOpened = new Map(); // "screen|list" → screens its entries opened
    const sameSkipped = new Map(); // "screen|list" → entries left out
    const sameKind = (list) => list.length >= SAME && list.every((t) => !t.crash && t !== list[0] ? similarity(t.sig, list[0].sig) >= 0.6 : !t.crash);
    // The screen limit: following a baseline, its screens are always visited; the limit
    // applies to everything new.
    const full = () => atlas.screens.length >= c.maxScreens;
    const over = () => Date.now() > deadline || io.aborted?.();
    let skippedNew = 0;

    outer: while (queue.length) {
      const s = next();
      if (s.depth >= c.maxDepth) continue;
      (atlas.meta.order ||= []).push(s.id); // the exploration order, for a run that follows this one
      if (full() && !(follow && s.base)) {
        log('WARN', 'limit reached · stopping');
        atlas.meta.stopped = 'screens';
        break;
      }
      if (s.oneTime) {
        prog.done += s.actions.length; // never shown again, nothing left to try
        progress();
        continue;
      }
      for (const [i, act] of s.actions.entries()) {
        let tapped = null; // the screen as it was before the tap, for keepSettings
        try {
          if (over() || (full() && !follow)) {
            log('WARN', 'limit reached · stopping');
            atlas.meta.stopped = over() ? 'time' : 'screens';
            break outer;
          }
          if (full() && !expected(s, act)) {
            prog.done++; // screen limit: only the baseline's way on
            continue;
          }
          prog.t0 ??= Date.now();
          if (act.tab && tabs.has(tabKey(act))) {
            const to = byId.get(tabs.get(tabKey(act)));
            if (to && to !== s) addEdge(s, to, act);
            tabsSaved++;
            prog.done++;
            progress();
            continue;
          }
          const listKey = act.list && `${s.id}|${act.list}`;
          if (SAME && listKey && !expected(s, act) && sameKind(itemsOpened.get(listKey) || [])) {
            sameSkipped.set(listKey, (sameSkipped.get(listKey) || 0) + 1);
            prog.done++;
            progress();
            continue;
          }
          const o = await goTo(s);
          if (!o) {
            prog.done += s.actions.length - i; // the rest of this screen is given up
            progress();
            break;
          }
          prog.done++;
          progress();
          let at = await untilThere(await seek(o, act, s), act);
          // nothing listed but the app itself: a view of another process covers the screen (the
          // contact picker of Settings > Siri > "Meine Informationen" comes seconds after its tap,
          // and its rows are not in the app's tree). A tap now would choose in it blindly: the
          // picker is closed with a fresh start first.
          if (bare(at) && !bare(s)) {
            log('INFO', `${s.id} is covered by a view the app does not list (a picker of another process) · closing it with a fresh start`);
            const o2 = await goTo(s, { fresh: true });
            at = o2 && (await seek(o2, act, s));
            if (!at || bare(at)) {
              warn(`"${clip(act.label || act.type, 60)}" on ${s.id} not tapped · the screen stays covered`);
              continue;
            }
          }
          const p = locate(at.els, act);
          log('STEP', `tap "${clip(act.label || act.type, 60)}" on ${s.id}`);
          lastTap = `"${clip(act.label || act.type, 50)}" on ${s.id}`;
          const tapAt = Date.now();
          if (act.tab) tabs.set(tabKey(act), null);
          event('tap', { screen: s.id, x: p.x, y: p.y, size: s.size });
          await driver.tap(p.x, p.y);
          tapped = at;

          // still the app's own screen: neither crashed nor left, no need to ask for the app state
          let n = await afterTap(at);
          const state = rootApp && appLabel(n.els) === rootApp ? 4 : await appState();
          if (state !== 4 && state > 1) {
            // Safari or another app came to the front: note it, go back, register nothing
            warn(`left app after tap "${clip(act.label || act.type, 60)}" on ${s.id} · returning`);
            await (driver.activate ? driver.activate() : driver.launch());
            await settle();
            continue;
          }
          if (state <= 1) {
            const fp = `crash:${s.id}:${act.label}`;
            let cs = byFp.get(fp);
            if (!cs) {
              cs = { id: `x${String(atlas.screens.length).padStart(3, '0')}`, name: 'Crash', crash: true, fp, depth: s.depth + 1, path: [...s.path, refOf(act)], parent: s.id, screenshot: null, elements: 0, actions: [], blocked: [] };
              byId.set(cs.id, cs);
              atlas.screens.push(cs);
              byFp.set(fp, cs);
              event('screen', { id: cs.id, name: cs.name, depth: cs.depth, crash: true });
            }
            addEdge(s, cs, act);
            const report = await driver.crashReport?.(tapAt).catch(() => null);
            if (report) Object.assign(cs, { report: report.file, reason: report.reason, frame: report.frame });
            log('ERROR', `app.crash after tap "${clip(act.label || act.type, 60)}" on ${s.id}${report ? ` · ${report.reason}${report.frame ? ` in ${report.frame}` : ''} · ${report.file}` : ''}`);
            save();
            continue;
          }

          n = await ensureAuth(n);
          // a tap further down that left the screen as it was, only scrolled (a link that opens
          // nothing here): back to the top, where it is recognized; never on what only looks a
          // little alike (a sheet would close with the swipe)
          if (at !== o && !is(n, s) && score(n, s) >= threshold * 0.6) {
            n = await toTop(n, s.size || screenSize(n.els));
          }
          // the baseline went somewhere else with this tap: once more, after a fresh start
          const exp = expected(s, act);
          const hitsExp = (x) => {
            const k = known(x);
            // the expected screen, possibly changed (a new button, other texts): no second try
            return k ? k.base === exp.id : score(x, exp) >= threshold * 0.75;
          };
          // a button that only shares the place with the baseline's (renamed) may well be another
          // button: where it leads is kept as it is, no second try
          const renamed = pairFor(s, act)?.kind === 'renamed';
          if (exp && renamed) log('INFO', hitsExp(n) ? `"${clip(act.label)}" on ${s.id} leads where "${clip(pairFor(s, act).base.label)}" led · the same button, renamed` : `"${clip(act.label)}" on ${s.id} leads elsewhere than "${clip(pairFor(s, act).base.label)}" did · another button at the same place`);
          // the baseline's screen may only be slow to come (the app asks its server first): a while
          // longer before calling it a different place
          for (const t0 = Date.now(); exp && !renamed && exp.id !== s.base && !hitsExp(n) && Date.now() - t0 < c.settleMs * 2.5; ) {
            await sleep(c.settleMs / 3);
            n = await ensureAuth(await observeSettled());
          }
          if (exp && !renamed && exp.id !== s.base && !hitsExp(n)) {
            log('INFO', `tap "${clip(act.label || act.type)}" on ${s.id} led elsewhere than in the baseline ("${exp.name}") · once more after a fresh start`);
            const o2 = await goTo(s, { fresh: true });
            if (o2) {
              const o3 = await seek(o2, act, s);
              const p2 = locate(o3.els, act);
              await driver.tap(p2.x, p2.y);
              const n2 = await afterTap(o3);
              if ((rootApp && appLabel(n2.els) === rootApp) || (await appState()) === 4) {
                n = await ensureAuth(n2);
                log('INFO', hitsExp(n) ? `retry on ${s.id} · as in the baseline` : `retry on ${s.id} · different again, kept as it is`);
              }
            }
          }
          if (rootApp && appLabel(n.els) && appLabel(n.els) !== rootApp) {
            warn(`left app after tap "${clip(act.label || act.type, 60)}" on ${s.id} (${appLabel(n.els)} in front) · returning`);
            await (driver.activate ? driver.activate() : driver.launch());
            await settle();
            continue;
          }
          if (is(n, s)) {
            if (act.tab) tabs.set(tabKey(act), s.id); // the tab of this screen
            // a row that seems to open nothing may still be opening a view of another process (the
            // contact picker of Siri > "Meine Informationen" comes seconds later): one more look
            // before the next tap here, which would otherwise land in it. Not after a switch.
            if (!SWITCH.test(act.type) && !bare(s)) {
              await sleep(c.settleMs);
              if (bare(await observe())) {
                log('INFO', `tap "${clip(act.label || act.type, 60)}" on ${s.id} opened a view the app does not list (a picker of another process) · closing it with a fresh start`);
                await goTo(s, { fresh: true });
              }
            }
            continue; // tap did not navigate (or only changed content)
          }
          let t = known(n);
          if (!t && isConsent(n.els) && !(autoConsent() && consentAccept(n.els))) {
            warn(`cookie or privacy screen after tap "${clip(act.label || act.type, 60)}" on ${s.id} · skipped, not decided automatically`);
            continue;
          }
          if (!t) {
            const refs = [...s.path, refOf(act)];
            const base = matchBase(n, refs, s, act);
            if (follow && !base && full()) {
              skippedNew++; // a new screen, but the limit is reached: the baseline's screens first
              continue;
            }
            t = await register(n, s.depth + 1, refs, act.label, s.id, base);
            // reached through a row that shows a value ("Sprache" · "Deutsch (Deutschland)", or
            // "Stimme, Deutsch (Stimme 2)") and that value is a row here: a choice, which a tap
            // here may change (see keepSettings)
            const via = findEl(at.els, act);
            const entry = via && !SWITCH.test(via.type) && settingOf(via);
            if (entry && t.texts.includes(clip(entry.value, 80))) t.entry = entry;
            reachedBy.set(t.id, act.tier);
            queue.push(t);
          }
          if (act.tab) tabs.set(tabKey(act), t.id);
          if (listKey && t !== s) itemsOpened.set(listKey, [...(itemsOpened.get(listKey) || []), t]);
          addEdge(s, t, act);
        } finally {
          if (tapped && c.keepSettings !== false) await keepSettings(s, act, tapped).catch((e) => warn(`setting back after "${clip(act.label, 40)}" on ${s.id} failed · ${e.message}`));
        }
      }
    }
    for (const [k, n] of sameSkipped) {
      const [id] = k.split('|');
      const kind = itemsOpened.get(k)[0];
      log('INFO', `list on ${id}: ${SAME} entries opened the same kind of screen ("${clip(kind.name, 40)}") · ${n} more left out (crawl.maxSameItems, 0 = all)`);
    }
    if (skippedNew) log('INFO', `${skippedNew} new screen${skippedNew === 1 ? '' : 's'} not kept · screen limit reached, the baseline's screens came first`);
    if (follow) {
      const missing = follow.screens.filter((b) => !usedBase.has(b.id) && !b.oneTime).length;
      log('INFO', `baseline followed · ${usedBase.size} of ${follow.screens.length} screens found again${missing ? ` · ${missing} not reached` : ''}`);
    }
    if (tabsSaved) log('INFO', `tabs tapped once each · ${tabsSaved} repeated tab tap${tabsSaved === 1 ? '' : 's'} saved`);
    atlas.meta.status = 'done';
    progress(true);
  } catch (e) {
    if (e.notInFront && atlas.screens.some((x) => !x.crash && x.depth > 0)) {
      // the app does not start again in the middle of a run (a system prompt over it, the
      // iPhone locked): the run ends here with what it has, instead of losing it
      warn(`${e.message.split(' · ')[0]} · the run ends here with the ${atlas.screens.length} screens it has; what it did not reach is not counted as broken`);
      atlas.meta.stopped = 'launch';
      atlas.meta.status = 'done';
      progress(true);
    } else {
      atlas.meta.status = 'failed';
      atlas.meta.error = e.message;
      log('ERROR', e.message);
    }
  } finally {
    await driver.release?.().catch((e) => log('WARN', `the copy of the golden simulator was not deleted · ${e.message}`));
    atlas.meta.finished = new Date().toISOString();
    atlas.meta.durationMs = Date.now() - started;
    atlas.meta.timing = Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, typeof v === 'number' ? { ms: v } : v]).sort((a, b) => b[1].ms - a[1].ms));
    save();
  }
  const top = Object.entries(atlas.meta.timing).slice(0, 5).map(([k, v]) => `${k} ${(v.ms / 1000).toFixed(1)} s${v.n ? ` (${v.n}×)` : ''}`);
  if (top.length) log('INFO', `time · ${(atlas.meta.durationMs / 1000).toFixed(0)} s in all · ${top.join(' · ')}`);
  const once = atlas.screens.filter((s) => s.oneTime).length;
  if (once && atlas.meta.intro === 'keep') log('INFO', `${once} one-time screen${once === 1 ? '' : 's'} (app intro) · a later run will not see ${once === 1 ? 'it' : 'them'} · --intro fresh shows the intro in every run, --intro skip leaves it out`);
  const crashes = atlas.screens.filter((s) => s.crash).length;
  const onLaunch = atlas.meta.launchCrashes.length;
  if (atlas.meta.status === 'done') log('DONE', `crawl.done ${atlas.screens.length - crashes} screens · ${atlas.edges.length} transitions · ${crashes} crashes${onLaunch ? ` · ${onLaunch} on launch` : ''} · run ${runId}`);
  event('done', { id: runId, status: atlas.meta.status });
  return atlas;
}
