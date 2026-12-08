import fs from 'node:fs';
import pngjs from 'pngjs';
import { renderWireframe, WIREFRAMES } from '../src/demo.js';
import { totp } from '../src/totp.js';

// A scripted in-memory "app" that speaks the driver interface, so the crawler can be
// tested without Xcode. It has a login with TOTP, a crash, a blocklisted logout and back navigation.
const W = 393;
const H = 852;
const btn = (label, y, type = 'Button') => ({ type, label, value: '', id: '', enabled: true, x: 20, y, w: W - 40, h: 50 });
const text = (label, y = 70) => ({ type: 'StaticText', label, value: '', id: '', enabled: true, x: 20, y, w: 200, h: 30 });
const back = btn('Back', 50);

const ITEMS = ['Beine', 'Arme', 'Bauch', 'Schultern', 'Brust', 'Ausdauer'];
const SCREENS = {
  splash: { title: 'Pulse', els: [btn('Los geht’s', 700)], taps: { 'Los geht’s': (app) => (app.loggedIn ? 'home' : 'login') } },
  login: { title: 'Anmelden', login: true },
  otp: { title: 'Bestätigung', otp: true },
  home: { title: 'Hallo, Lena', els: [btn('Workouts', 300), btn('Profil', 360), btn('Pro', 420)], taps: { Workouts: 'workouts', Profil: 'profile', Pro: 'CRASH' } },
  workouts: { title: 'Workouts', els: [back, btn('Ganzkörper', 200, 'Cell'), btn('Rücken', 260, 'Cell')], taps: { Ganzkörper: 'detail', Rücken: 'detail' } },
  detail: { title: 'Workout', els: [back, btn('Starten', 700)], taps: { Starten: 'player' } },
  player: { title: 'Player', els: [back] },
  profile: { title: 'Profil', els: [back, btn('Bearbeiten', 300), btn('Einstellungen', 360)], taps: { Bearbeiten: 'edit', Einstellungen: 'settings' } },
  // the same profile with what was behind it still on screen (like a half-open sheet): a timing effect
  profile2: { title: 'Profil', els: [back, btn('Bearbeiten', 300), btn('Einstellungen', 360), text('Orte', 500), text('Privat', 540), text('Arbeit', 580), btn('Neu', 620), btn('Reiseführer', 680)], taps: { Bearbeiten: 'edit', Einstellungen: 'settings' } },
  news: { title: 'Neuigkeiten', els: [back] },
  edit: { title: 'Profil bearbeiten', els: [back] },
  settings: { title: 'Einstellungen', els: [back, btn('Mitteilungen', 300), btn('Abmelden', 600)], taps: { Mitteilungen: 'notif', Abmelden: 'LOGOUT' } },
  notif: { title: 'Mitteilungen', els: [back] },
  long: { title: 'Alle Übungen', els: [back] },
  secret: { title: 'Geheim', els: [back] },
  unit: { title: 'Einheit', els: [back] },
  color: { title: 'Farbe', els: [back] },
  // bank: a transfers page with what a check must never do to a test account
  transfers: { title: 'Überweisungen', els: [back, btn('Überweisen', 300), btn('Freigeben', 360), btn('Karte sperren', 420), btn('Umsätze', 480)], taps: { Überweisen: (app) => void app.done.push('Überweisen'), Freigeben: (app) => void app.done.push('Freigeben'), 'Karte sperren': (app) => void app.done.push('Karte sperren'), Umsätze: 'notif' } },
  stone: { title: 'Stein', els: [back, text('1 Stein sind 6,35 kg', 200)] },
};

const WIRE = { transfers: 'settings', profile2: 'profile', news: 'home', splash: 'splash', login: 'login', home: 'home', workouts: 'workouts', detail: 'detail', player: 'player', profile: 'profile', edit: 'edit', settings: 'settings', notif: 'notif', otp: 'login' };

// Optional real-world noise (all off by default):
//   iosBack: true              the back button as an iPhone lists it through WebDriverAgent: labelled
//                              with the title of the screen before, identifier "BackButton"
//   items: n                   the workouts list has n entries, each opening a workout
//   keyboard: true             the system keyboard is up on home (keys, dictation, the globe key)
//   stuckFrom: n               from the n-th launch on the app does not come to the front
//   sheet: 'first' | 'always'  an onboarding sheet ("Alles klar") over the start screen
//   consent: true              a cookie banner until someone decides
//   alert: true                a notification permission prompt when home appears
//   external: true             home has "Website" (opens Safari), profile a web link "Impressum"
//   ad: true                   a web ad banner on every screen whose text changes on every read
//   onboarding: true           a welcome screen on the very first launch only ("Loslegen")
//   flaky: n                   the n-th tap on "Profil" (home) shows the profile with leftovers behind it
//   extra: true                home has a new button "Aktuell" (a new screen, before "Workouts")
//   lag: n                     after a tap that opens a screen, the next n reads show the old and the new
//                              screen at once (a push animation), the one after an empty screen (loading)
//   changes: { screen: { label: { label, y, to } } }  a button renamed, moved, or leading elsewhere
//   pin: { code, pad }         an app lock on every start: a number pad (pad: true, sends on the
//                              last digit) or a secure field with "Weiter"; a wrong PIN is counted
//        start: true           the lock comes first, before any login (an app that opens with it)
//        title: '…'            what the pad screen says (default "Gib deine PIN ein")
//        keys: 'StaticText'    the type of the pad's keys (an app's own pad drawn by hand)
//        ids: true             keys without a label, named only by their id ("pinpad.key_5")
//   textList: true             the rows of the long list are plain text (StaticText, full width), like
//                              the contacts list of iOS 26
//   late: n                    after each start "Profil" on home comes only after n reads (a toolbar
//                              hung in late, like Calendar on a copy just booted)
//   launchFails: [n …]         the launch command fails once at these launches (a busy simulator)
//   crashOnLaunch: [n …]       these launches (1 = the first) crash while the app starts
//   writer: true               home has "Neuer Eintrag" and a "plus" button; each tap creates an entry
//   picker: n                  settings has a row "Meine Karte, Keine" that opens a contact picker n reads
//                              later (like Siri > "Meine Informationen"); the tree lists only the app
//                              while it shows, and a tap anywhere in it chooses a contact
//   prefs: true                settings has two choices, "Einheit" (value "Kilogramm") and "Farbe, Blau"
//                              (the value in the label), lists that keep the tapped row,
//                              and a switch "Töne" (a CheckBox, value 1 or 0)
//   bank: true                 home has "Überweisungen": a page with Überweisen, Freigeben, Karte sperren
//                              (each recorded in `done` when tapped) and Umsätze
//   clock: n                   home shows a time of day (1, 2, 3 …: another time and phase, like
//                              another run later in the day) as a text and in a colour band behind it
//   feed: true                 home has a news cell and an ad cell whose texts change on every read
const CLOCKS = [null, ['19:57', 'GOLDEN', [240, 180, 60]], ['20:01', 'WIND-DOWN', [90, 60, 160]], ['23:40', 'NIGHT', [20, 20, 60]], ['07:15', 'MORNING', [250, 230, 200]]];
const HEADLINES = ['Dow erases losses to end positive', 'DAX klettert auf Rekordhoch', 'Ölpreis fällt den dritten Tag'];
const SPONSORS = ['Fisher Investments', 'günstig-heizen.de', 'Depot24'];
const ADS = ['Jetzt Depot eröffnen', 'Nur heute: 0 € Ordergebühr', 'Krypto ab 1 €'];
const sheetEls = () => [text('Neu: Watchlists', 300), text('Behalte deine Kurse im Blick', 340), btn('Alles klar', 700)];
const consentEls = () => [text('Ihre Privatsphäre ist uns wichtig', 200), text('Wir verwenden Cookies, wenn Sie auf Alle akzeptieren tippen.', 260), btn('Alle akzeptieren', 600), btn('Alle ablehnen', 660), { ...btn('Datenschutzerklärung', 720, 'Link'), web: true }];

export class FakeApp {
  constructor({ user = 'lena@pulse.app', pass = 'secret', secret = 'JBSWY3DPEHPK3PXP', sheet = false, consent = false, alert = false, external = false, ad = false, onboarding = false, feed = false, flaky = 0, extra = false, lag = 0, changes = {}, pin = null, restore = false, long = 0, dead = '', prefs = false, picker = 0, writer = false, textList = false, crashOnLaunch = [], launchFails = [], late = 0, clock = 0, bank = false, iosBack = false, items = 0, keyboard = false, stuckFrom = 0 } = {}) {
    Object.assign(this, { user, pass, secret, sheet, consent, alertOn: alert, external, ad, onboarding, feed, flaky, extra, lag, changes, pin, restore, long, dead, prefs, picker, writer, textList, crashOnLaunch, launchFails, late, clock, bank, iosBack, items, keyboard, stuckFrom });
    this.done = []; // bank: what was done to the account
    this.launches = 0;
    this.crashedAt = 0; // crashOnLaunch: when the last start crashed
    this.entries = 0; // writer: entries created by a tap on "Neuer Eintrag" or "plus"
    this.unit = 'Kilogramm';
    this.color = 'Blau';
    this.sound = true;
    this.endSound = true;
    this.contact = null; // picker: the contact chosen in the picker, none at first // prefs and long: the last row of the long list is a switch "Ton am Ende"

    this.offset = 0; // scroll position of the long list (long: its number of rows)
    this.swipes = 0;
    this.pinFails = 0;
    this.pinOk = 0;
    this.pinTyped = '';
    this.moving = null; // { from, reads } while a screen is still animating in
    this.profileTaps = 0;
    this.feedReads = 0;
    this.onboarded = false;
    this.adReads = 0;
    this.overlay = null;
    this.consentDecision = null;
    this.alertAnswer = null;
    this.sheetsShown = 0;
    this.front = 'app';
    this.platform = 'fake';
    this.name = 'Fake iPhone';
    this.runtime = 'iOS 0.0';
    this.udid = 'fake';
    this.loggedIn = false;
    this.running = false;
    this.stack = [];
    this.taps = [];
    this.fields = {};
    this.focus = null;
  }
  get screen() {
    return this.stack.at(-1);
  }
  async resolve() {
    return this;
  }
  async listApps() {
    return [{ bundleId: 'com.pulse.app', name: 'Pulse' }];
  }
  async launch() {
    // crashOnLaunch: these launches (1 = the first) crash while the app starts
    if (this.launchFails.includes(this.launches + 1) && !this.failedOnce?.has(this.launches + 1)) {
      (this.failedOnce ??= new Set()).add(this.launches + 1);
      throw new Error('xcrun simctl launch → Command failed'); // launchFails: the command itself fails, once
    }
    if (this.crashOnLaunch.includes(++this.launches)) return void Object.assign(this, { running: false, crashedAt: Date.now() });
    // running, but a system prompt keeps it from the front: the home screen shows
    if (this.stuckFrom && this.launches >= this.stuckFrom) return void Object.assign(this, { running: true, front: 'home' });
    this.front = 'app';
    // restore: like iOS Settings, a logged-in app reopens on the screen it was left on
    const keep = this.restore && this.running && this.loggedIn && this.stack.length > 2;
    if (keep) this.reopened = (this.reopened || 0) + 1;
    else this.stack = ['splash'];
    this.running = true;
    this.fields = {};
    this.overlay = this.onboarding && !this.onboarded ? 'welcome' : this.consent && !this.consentDecision ? 'consent' : this.sheet === 'always' || (this.sheet && !this.sheetsShown) ? 'sheet' : null;
    if (this.overlay === 'sheet') this.sheetsShown++;
    if (!this.overlay && this.pin && (this.loggedIn || this.pin.start)) this.overlay = 'pin';
    this.pinTyped = '';
    this.pickerIn = 0;
    this.lateReads = this.late; // late: "Profil" on home only after this many reads of home
  }
  checkPin() {
    if (this.pinTyped === this.pin.code) {
      this.pinOk++;
      this.overlay = null;
    } else this.pinFails++;
    this.pinTyped = '';
  }
  async activate() {
    this.front = 'app';
  }
  // like the simulator driver: the crash report written since `since`
  async crashReport(since) {
    return this.crashedAt && this.crashedAt >= since ? { file: '/tmp/Pulse-crash.ips', reason: 'EXC_BAD_ACCESS SIGSEGV', frame: 'SwiftData' } : null;
  }
  // like the simulator driver: data and permissions gone, the app starts like the first time
  async resetData() {
    this.resets = (this.resets || 0) + 1;
    Object.assign(this, { running: false, onboarded: false, consentDecision: null, alertAnswer: null, sheetsShown: 0, loggedIn: false });
  }
  async reinstall(appPath) {
    this.reinstalled = appPath;
    await this.resetData();
  }
  // permission prompt, as WDA's alert endpoints see it
  get alertVisible() {
    return this.alertOn && !this.alertAnswer && this.front === 'app' && this.screen === 'home';
  }
  alertText() {
    return this.alertVisible ? '„Pulse“ möchte dir Mitteilungen senden' : null;
  }
  answerAlert(button) {
    this.alertAnswer = button;
  }
  async isRunning() {
    return this.running;
  }
  async elements() {
    if (this.pickerIn > 0 && --this.pickerIn === 0) this.overlay = 'picker';
    if (this.moving) {
      const { from, reads } = this.moving;
      const now = this.screenEls();
      if (reads > 1) {
        this.moving.reads--;
        // both lists on screen, sliding: the new one comes in from the right, the old one leaves
        const shift = (reads - 1) * 60;
        const old = (SCREENS[from]?.els || []).filter((e) => !now.some((x) => x.label === e.label)).map((e) => ({ ...e, x: e.x - (W - shift) / 2 }));
        return [now[0], ...now.slice(1).map((e) => ({ ...e, x: e.x + shift })), ...old];
      }
      this.moving = null;
      return now.slice(0, 1); // the application only: still loading
    }
    return this.screenEls();
  }
  screenEls() {
    if (!this.running || this.front === 'home') return [{ type: 'Application', label: 'SpringBoard', x: 0, y: 0, w: W, h: H, enabled: true, value: '', id: '' }];
    if (this.front === 'safari') return [{ type: 'Application', label: 'Safari', x: 0, y: 0, w: W, h: H, enabled: true, value: '', id: '' }, text('pulse.app'), { ...btn('pulse.app/help', 200, 'Link'), web: true }];
    const appEl = { type: 'Application', label: 'Pulse', x: 0, y: 0, w: W, h: H, enabled: true, value: '', id: '' };
    if (this.overlay === 'picker') return [appEl]; // another process's view: nothing of it in the tree
    if (this.overlay === 'sheet') return [appEl, ...sheetEls()];
    if (this.overlay === 'welcome') return [appEl, text('Willkommen bei Pulse', 200), btn('Loslegen', 700)];
    if (this.overlay === 'pin') {
      if (!this.pin.pad) return [appEl, text('Bitte PIN eingeben', 120), { ...btn('PIN', 200, 'SecureTextField'), value: '•'.repeat(this.pinTyped.length) }, btn('Weiter', 300)];
      const p = this.pin;
      const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((d, i) => ({ ...btn(p.ids ? '' : d, 400 + Math.floor(i / 3) * 80, p.keys || 'Button'), id: p.ids ? `pinpad.key_${d}` : '', digit: d, x: i === 9 ? 160 : 40 + (i % 3) * 120, w: 80, h: 70 }));
      return [appEl, text(p.title || 'Gib deine PIN ein', 120), text('•'.repeat(this.pinTyped.length) || ' ', 200), ...keys];
    }
    if (this.overlay === 'consent') return [appEl, ...consentEls()];
    const s = SCREENS[this.screen];
    const els = [appEl, text(s.title)];
    if (s.login) els.push({ ...btn('E-Mail', 200, 'TextField'), value: this.fields.user || '' }, { ...btn('Passwort', 280, 'SecureTextField') }, btn('Anmelden', 400));
    else if (s.otp) els.push({ ...btn('Code', 200, 'TextField'), value: this.fields.code || '' }, btn('Bestätigen', 300));
    else {
      const ch = this.changes[this.screen] || {};
      const hidden = this.screen === 'home' && this.lateReads > 0 && this.lateReads-- > 0 ? 'Profil' : null;
      els.push(...s.els.filter((e) => e.label !== hidden).map((e) => (ch[e.label] ? { ...e, label: ch[e.label].label ?? e.label, y: ch[e.label].y ?? e.y, orig: e.label } : e)));
      if (this.iosBack) {
        const i = els.findIndex((e) => e.label === 'Back');
        if (i >= 0) els[i] = { ...els[i], label: SCREENS[this.stack.at(-2)]?.title || 'Back', id: 'BackButton' };
      }
    }
    if (this.keyboard && this.screen === 'home') els.push({ ...btn('q', 600, 'Key'), w: 30 }, btn('Next keyboard', 650), btn('Dictate', 700));
    if (this.items && this.screen === 'workouts') els.push(...Array.from({ length: this.items }, (_, i) => btn(`Workout ${ITEMS[i % ITEMS.length]}`, 320 + i * 60, 'Cell')));
    if (this.long && this.screen === 'home') els.push(btn('Alle Übungen', 480));
    if (this.screen === 'long') els.push(...this.longRows());
    if (this.prefs && this.screen === 'settings') els.push({ ...btn('Einheit', 400, 'Cell'), value: this.unit }, btn(`Farbe, ${this.color}`, 520, 'Cell'), { ...btn('Töne', 460, 'CheckBox'), value: this.sound ? '1' : '0' });
    if (this.prefs && this.screen === 'color') els.push(...['Blau', 'Rot'].map((u, i) => btn(u, 200 + i * 60, 'Cell')));
    if (this.prefs && this.screen === 'unit') els.push(...['Kilogramm', 'Pfund', 'Stein'].map((u, i) => btn(u, 200 + i * 60, 'Cell')));
    if (this.picker && this.screen === 'settings') els.push(btn(`Meine Karte, ${this.contact || 'Keine'}`, 350, 'Cell'));
    if (this.writer && this.screen === 'home') els.push(btn('Neuer Eintrag', 540), { ...btn('plus', 20), x: 340, w: 44, h: 44 });
    if (this.external && this.screen === 'home') els.push(btn('Website', 480));
    if (this.extra && this.screen === 'home') els.push(btn('Aktuell', 250));
    if (this.bank && this.screen === 'home') els.push(btn('Überweisungen', 480));
    if (this.clock && this.screen === 'home') els.push({ ...text(`SO · ${CLOCKS[this.clock][0]} · ${CLOCKS[this.clock][1]}`, 770), w: 300 });
    if (this.feed && this.screen === 'home') {
      const n = this.feedReads++;
      els.push({ ...btn('', 540, 'Cell'), h: 60 }, text(HEADLINES[n % 3], 555), text(`vor ${n % 50 + 1} Std.`, 575));
      els.push({ ...btn('', 610, 'Cell'), h: 60 }, text(`Ad by ${SPONSORS[n % 3]}`, 625), { ...btn('ANZEIGE', 625), x: 300, w: 60, h: 30 });
    }
    if (this.external && this.screen === 'profile') els.push({ ...btn('Impressum', 480, 'Link'), web: true });
    if (this.ad) {
      // above the title, so a name taken from the top would pick it up
      const n = this.adReads++;
      els.push({ ...text(`Anzeige · ${ADS[n % ADS.length]}`, 20), h: 34, web: true }, { ...btn('Weitere Informationen', 20, 'Link'), x: 300, w: 80, h: 30, web: true }, { ...btn(`Ad ${n % 7}`, 20), x: 250, w: 40, h: 30, web: true });
    }
    if (this.alertVisible) els.push({ type: 'Alert', label: this.alertText(), value: '', id: '', enabled: true, x: 40, y: 340, w: W - 80, h: 180, alert: true }, { ...btn('Nicht erlauben', 470), x: 40, w: 150, alert: true }, { ...btn('Erlauben', 470), x: 200, w: 150, alert: true });
    return els;
  }
  async tap(x, y) {
    const hits = (await this.elements()).filter((e) => e.type !== 'Application' && e.type !== 'Alert').filter((e) => x >= e.x && x <= e.x + e.w && y >= e.y && y <= e.y + e.h);
    // picker: it may come up just as the tap lands; a tap anywhere in it chooses someone
    if (this.overlay === 'picker') return void ((this.contact = 'Anna Haro'), (this.overlay = null), this.taps.push('(picker)'));
    const el = (this.restore && hits.find((e) => e.type !== 'StaticText')) || hits[0]; // restore: a title over the back button does not take its tap
    if (!el) return;
    if (this.alertVisible && !el.alert) return; // the prompt blocks the app
    this.taps.push(el.label);
    if (el.alert) return this.answerAlert(el.label === 'Erlauben' ? 'accept' : 'dismiss');
    if (this.overlay === 'sheet') {
      if (el.label === 'Alles klar') this.overlay = null;
      return;
    }
    if (this.overlay === 'pin') {
      if (this.pin.pad && el.digit) {
        this.pinTyped += el.digit;
        if (this.pinTyped.length === this.pin.code.length) this.checkPin();
      } else if (el.type === 'SecureTextField') this.focus = 'pin';
      else if (el.label === 'Weiter') this.checkPin();
      return;
    }
    if (this.overlay === 'welcome') {
      if (el.label === 'Loslegen') {
        this.onboarded = true;
        this.overlay = null;
      }
      return;
    }
    if (this.overlay === 'consent') {
      if (/akzeptieren|ablehnen/.test(el.label)) {
        this.consentDecision = el.label;
        this.overlay = null;
      }
      if (el.type === 'Link') this.front = 'safari';
      return;
    }
    if (el.type === 'Link' || el.label === 'Website') {
      this.front = 'safari';
      return;
    }
    const s = SCREENS[this.screen];
    if (/TextField/.test(el.type)) {
      this.focus = el.type === 'SecureTextField' ? 'pass' : s.otp ? 'code' : 'user';
      return;
    }
    if (this.items && this.screen === 'workouts' && /^Workout [A-ZÄÖÜ]/.test(el.label)) return void this.stack.push('detail');
    if (el.label === 'Back' || el.id === 'BackButton') {
      if (this.stack.length > 1) this.stack.pop();
      return;
    }
    if (s.login && el.label === 'Anmelden') {
      if (this.fields.user === this.user && this.fields.pass === this.pass) this.stack.push('otp');
      this.fields = {};
      return;
    }
    if (s.otp && el.label === 'Bestätigen') {
      if (this.fields.code === totp(this.secret)) {
        this.loggedIn = true;
        this.stack = ['splash', 'home'];
      }
      return;
    }
    if (this.extra && this.screen === 'home' && el.label === 'Aktuell') return void this.stack.push('news');
    if (this.long && this.screen === 'home' && el.label === 'Alle Übungen') return void this.stack.push('long');
    if (this.prefs && this.screen === 'settings' && el.label === 'Einheit') return void this.stack.push('unit');
    if (this.prefs && this.screen === 'settings' && el.label.startsWith('Farbe, ')) return void this.stack.push('color');
    if (this.prefs && this.screen === 'color' && ['Blau', 'Rot'].includes(el.label)) return void (this.color = el.label);
    if (this.writer && this.screen === 'home' && (el.label === 'Neuer Eintrag' || el.label === 'plus')) return void this.entries++;
    if (this.picker && this.screen === 'settings' && el.label.startsWith('Meine Karte')) return void (this.pickerIn = this.picker);
    if (this.prefs && this.screen === 'settings' && el.label === 'Töne') return void (this.sound = !this.sound);
    if (this.prefs && this.screen === 'unit' && el.label === 'Stein') return void ((this.unit = 'Stein'), this.stack.push('stone')); // chosen and a page about it opens
    if (this.prefs && this.screen === 'long' && el.label === 'Ton am Ende') return void ((this.endSound = !this.endSound), (this.offset = 0)); // the list reloads and is at the top again
    if (this.prefs && this.screen === 'unit' && ['Kilogramm', 'Pfund', 'Stein'].includes(el.label)) return void (this.unit = el.label);
    if (this.screen === 'long' && el.label === this.dead) return; // dead: a row that opens nothing (the list stays where it was)
    if (this.screen === 'long' && /^Übung [A-Z]$/.test(el.label)) return void this.stack.push(el.label === 'Übung R' ? 'secret' : 'detail'); // R: the 18th row
    if (this.bank && this.screen === 'home' && el.label === 'Überweisungen') return void this.stack.push('transfers');
    if (this.screen === 'home' && el.label === 'Profil' && ++this.profileTaps === this.flaky) return void this.stack.push('profile2');
    const ch = el.orig ? this.changes[this.screen]?.[el.orig] : null;
    let target = ch?.to || s.taps?.[el.orig || el.label];
    if (typeof target === 'function') target = target(this);
    if (target === 'CRASH') this.running = false;
    else if (target === 'LOGOUT') {
      this.loggedIn = false;
      this.stack = ['splash'];
    } else if (target) {
      if (this.lag) this.moving = { from: this.screen, reads: this.lag + 1 };
      this.stack.push(target);
    }
  }
  // the long list as a picture at 1x: a white title area, rows in their own gray, the home indicator
  longPicture() {
    const { PNG } = pngjs;
    const p = new PNG({ width: W, height: H });
    const set = (y0, y1, rgb) => {
      for (let y = Math.max(0, Math.floor(y0)); y < Math.min(H, Math.ceil(y1)); y++) for (let x = 0; x < W; x++) p.data.set([...rgb, 255], (y * W + x) * 4);
    };
    set(0, H, [242, 242, 247]);
    for (let i = 0; i < this.long; i++) {
      const y = 120 + i * 50 - this.offset;
      const g = 40 + ((i * 37) % 180);
      set(Math.max(100, y), Math.min(818, y + 44), [g, 255 - g, (g * 3) % 255]);
    }
    set(0, 100, [255, 255, 255]);
    set(818, H, [250, 250, 250]);
    return PNG.sync.write(p);
  }
  async type(t) {
    if (this.overlay === 'pin' && this.focus === 'pin') return void (this.pinTyped += t);
    if (this.focus) this.fields[this.focus] = (this.fields[this.focus] || '') + t;
  }
  // long: a list taller than the screen, rows "Übung A", "Übung B" … of 50 pt from y 120, the content between the title
  // (up to 100) and the home indicator (from 818) scrolls; only rows in that area are listed.
  longRows() {
    const out = [];
    for (let i = 0; i < this.long; i++) {
      const y = 120 + i * 50 - this.offset;
      if (y + 44 > 100 && y < 818) out.push(this.prefs && i === this.long - 1 ? { ...btn('Ton am Ende', y, 'CheckBox'), h: 44, value: this.endSound ? '1' : '0' } : { ...btn(`Übung ${String.fromCharCode(65 + i)}`, y, this.textList ? 'StaticText' : 'Cell'), h: 44, ...(this.textList ? { x: 2, w: W - 4 } : {}) });
    }
    return out;
  }
  get maxOffset() {
    return Math.max(0, 120 + this.long * 50 - 818);
  }
  async swipe(x1, y1, x2, y2) {
    this.swipes++;
    if (this.screen !== 'long' || this.overlay) return;
    this.offset = Math.max(0, Math.min(this.maxOffset, this.offset + (y1 - y2) * 1.4)); // a little momentum
  }
  async screenshot(file) {
    if (this.screen === 'long' && !this.overlay) return void fs.writeFileSync(file, this.longPicture());
    const key = WIRE[this.screen] || 'splash';
    const spec = WIREFRAMES[key];
    const png = renderWireframe(spec('#3b6ef5'));
    if (!(this.clock && this.screen === 'home')) return void fs.writeFileSync(file, png);
    // the clock: a band in the colour of its phase, where its text is
    const { PNG } = pngjs;
    const p = PNG.sync.read(png);
    const k = p.width / W;
    for (let y = Math.round(770 * k); y < Math.round(800 * k); y++) for (let x = Math.round(20 * k); x < Math.round(320 * k); x++) p.data.set([...CLOCKS[this.clock][2], 255], (y * p.width + x) * 4);
    fs.writeFileSync(file, PNG.sync.write(p));
  }
}
