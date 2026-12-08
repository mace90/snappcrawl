# Changelog

## Unreleased

### Waiting for a still picture on an iPhone
- On an iPhone a read of the screen takes about 2 s, a screenshot a fraction of that. snappcrawl measures both during the run. Once two screenshots cost less than one read, it waits after a tap until the picture stands still and then reads once. That picture becomes the screen's picture, so no second read and no extra screenshots are needed for it. `crawl.settleBy`: `auto` (default), `picture`, `tree`. The simulator keeps reads, which measured faster there.

### Fewer restarts (from a real run of a banking app on an iPhone: 50 restarts with the PIN in 47 minutes)
- The way back: an iPhone's back button is labelled with the title of the screen before ("Overview") and named `BackButton`. It is found by that name now and no longer tapped as a button of its own.
- A screen of another tab is reached by tapping its tab instead of restarting the app. The start screen's tab counts too, although it is never tapped.
- Lists: when the first two entries of a list (transactions, messages) open the same kind of screen, the rest of that list is left out (`crawl.maxSameItems`, `--same-items`, `0` = all). Entries the baseline tapped are still tapped.
- The system keyboard is not the app: its keys, *Dictate* and *Next keyboard* are never tapped. Dictation opened a system prompt that ended that run.
- An app that does not come to the front again in the middle of a run (a system prompt, a locked iPhone) ends the run with the screens it has, instead of failing it. What it did not reach is "not reached", not broken.
- On an iPhone the system alert is asked for after a start, after a tap that changed nothing, and before the picture of a new screen. Before, it was asked before every read (602 calls, 4 minutes in that run).
- Screen names: no accessibility identifiers (`AGREEMENTS_ACCESSIBILITY_IDENTIFIER`) or class names (`_TtGC7SwiftUI19UIHosting…`) from a navigation bar without a title.
- The blocklist has the debug menu of a pre-release build: *Dev Tools, Developer Tools, Debug Menu*.

### Faster per screen
- Reduce Motion is on in every copy of the golden simulator: transitions are short cross-fades.
- On an iPhone, WebDriverAgent no longer waits for the app to be idle before each read (`waitForIdleTimeout`, `animationCoolOffTimeout` 0, `shouldWaitForQuiescence` off). It asks for a system alert once after each tap instead of before every read. The log reminds you to switch on Reduce Motion on the iPhone.
- After a tap that lands exactly on a screen already kept, with its buttons in their places (going back, a tab), the first read is taken. A second read is no longer needed. Reads are 150 ms apart instead of a third of `settleMs`.
- The end of every run says where its time went (`time · … elements … wait … screenshot`); `atlas.json` keeps it as `meta.timing`.

### PIN pads the crawl did not see
- An app that opens with its own number pad is unlocked with the PIN from the settings, also when the screen does not say PIN (*Willkommen zurück*). With a PIN set, every number pad gets it; without one, a pad that says *Code*, *Passwort* or *Entsperren* pauses for you.
- Number pads drawn by hand count: keys that are texts or plain views, and keys without a label named by their id (`pinpad.key_5`). Ten digits with 1–9 laid out in three rows and three columns, so calendar days are no pad.

### Guide for people who don't code
- `docs/anleitung.html`: a guide in German for testers and product people. It covers what snappcrawl can do today, what is needed, the install, a quick and a thorough test with the values for the fields, and how to read the result. It is kept up to date with every feature.

### Safe with banking apps
- Test mode leaves money, orders, approvals and contracts alone too: *Überweisen, Freigeben, Bestätigen, Ausführen, Kaufen, Verkaufen, Order, Zahlen, Beantragen, Eröffnen, Abschließen, Unterschreiben, Aktivieren* and the English words. Whole words, so the lists *Überweisungen* and *Freigaben* are still opened.
- Never tapped, also with `--explore`: what leaves a test account unusable for the next run (*Karte sperren, kündigen, Konto schließen, widerrufen*, *lock card, close account, revoke* …).
- `--dry-run` (MCP `dryRun: true`): start the app, log in, read the start screen, list what a crawl would tap and what it leaves alone; nothing tapped, nothing kept.
- Every check result has `leftAlone`: the buttons left alone on purpose (test mode, blocklist), with their screen.

### What a change most likely is
- Every open screen in the result (MCP, `--json`, Markdown) has a `cause`: `kind` (crash, known-crash, navigation, unreachable, new-screen, text, buttons, layout, visual, volatile-likely, noise-likely, device), `confidence` (high, medium, low: that it is a change of the app), `why` in one sentence with the names and labels, and all `signals`. From what was measured, no model. `causes` counts them.
- `trust` for the whole result (high, medium, low) with its reasons: the run ended early, only the start screen, a crash while starting, another device size, screens not reached, likely noise, pixel-only changes without anything learned.
- A tap that leads elsewhere is told apart: the comparison records for an unreachable screen what the same tap did in the new run (another screen, the button gone, not tapped, left out in test mode) and for a new screen what it opened in the baseline. A long page that got longer or shorter says by how many points.
- In an incomplete run (ended early, only the start screen) every cause but a crash is `low`. A button without a label is named as such.
- iOS 26 toolbars (Calendar): seconds after the start the bar is listed as one group without its buttons, and a symbol-only button has no label. Their buttons and names come from the automation tree, kept by place, so every run lists the same buttons. Before, a check of Calendar now and then covered only the start screen and called three screens unreachable.
- The terminal report has a *likely* column; `snappcrawl init --agents` tells agents about `cause`, `trust` and `learn`.

### Learning what changes by itself
- `snappcrawl check --learn` (MCP `check` with `learn: true`): a second run of the same build is compared with the baseline, and what differs is learned as changing by itself, per baseline screen: the changed pixels, the places of changed texts, and buttons renamed, moved or gone. Later comparisons with that baseline leave it out; a real change next to it is still found. Without a baseline it crawls twice. `snappcrawl learn [run]` learns from a run you have, `learn show` lists it, `learn forget` drops it. Stored in `runs/<baseline>/volatile.json`; learning again adds to it.
- The result lists what was learned (`learned`), screens that change mostly by themselves, and screens only one of the two runs reached (`unstable`). The web UI draws learned areas dashed.
- Screens store where each text is (`textAt`), so a changing text is recognised by its place.
- Found with five apps run twice on golden copies: time-of-day texts in Solace, the poster gradients in Contacts, the "now" line in Calendar.
- Long screens: an element that stays put while scrolling and covers more than a quarter of the screen (the contact card behind the rows in iOS 26 Contacts) is no longer painted over in the lower pages like a section index. Before, the tall picture of a contact showed only colour bands below the first page, different in every run.

### Honest results
- Crash while the app starts: noted as a crash on launch with what was tapped before and the crash report (`meta.launchCrashes`, log `app.crash on launch … · EXC_BAD_ACCESS SIGSEGV in SwiftData · …ips`), and the app is started again; after three failed starts in a row the run stops. A check with one is `broken`, the JSON has `launchCrashes`. Crashes after a tap get their crash report too. Found with Solace, which the run gave up on with "did not come to the front".
- *Not reached* instead of new or broken: screens the new run did not get to because it ended early, and screens beyond what the baseline tapped before it stopped. A screen is new only when the baseline tapped the same button and got elsewhere. `counts.notReached` in the JSON, a line in the terminal report.
- Nothing to tap on the start screen (controls drawn without accessibility, like an image of a click wheel): a warning in the log and `coverage` in the check result, instead of a quiet pass.
- A read the simulator's accessibility service does not answer in time ("did not answer within the query's 10.0s timeout · retry the read", seen on a CI machine) is read again, up to three times, instead of ending the run.
- Parts of a screen that come late (Calendar on a copy just booted hangs its toolbar in seconds after the rest): a button the baseline had there, a button about to be tapped and a screen of a replayed path that is nearly recognised are read again a few times before the run moves on. Before, a late toolbar turned 4 screens into "unreachable".
- A launch command that fails (a busy simulator) is tried again, up to three times; `simctl launch` may take up to 3 minutes on a copy just booted.
- An app that opens on an inner screen it remembered (Calendar on an event, only a way back) is told apart from controls without accessibility, in the log and in `coverage`.
- Test mode: a word boundary is anything but a letter or a digit, so "￼Hinzufügen" (a symbol placeholder before the word) is left alone too.
- Lists whose rows are plain text (iOS 26 Contacts: full width, a row's height, two or more of the same size) are tapped like cells; before, Contacts had no actions at all.

### The same start for every run
- Golden simulator: `snappcrawl golden create <simulator>` copies a simulator you set up to *snappcrawl golden …* and makes it the default device. Every crawl on it runs on a fresh copy (clone about 8 s, boot about 45 s) that is deleted afterwards, so nothing a run changes reaches the next one. `golden open` / `close` to change it, `golden install <App.app>`, `golden rm`. Builds from `--build`, MCP `check` and `--reinstall` go into the copy. Copies of killed crawls are deleted by the next crawl.
- Test mode (`crawl.mode: "test"`, the default): buttons that create, send, share or delete (*Neue …, Hinzufügen, Senden, Löschen, Zurücksetzen*, `plus`, `trash` …, as whole words) are not tapped; the log and the screen's `left` list them. `--explore` (`crawl.mode: "explore"`, UI mode, MCP `explore`) taps them for a full map. A run stores its mode, a check takes the baseline's. Found with Reminders: a run tapped "Neue Erinnerung für Heute" and left a reminder behind.

### Settings stay as they were
- `crawl.keepSettings` (on by default): a switch a tap changed is tapped back; on a choice screen (reached through a row that shows its value, in the value field or as "Label, Value", where that value is a row) the row above is read again after each tap, also one that opens a page about the choice, and a changed value is chosen back. A switch further down is scrolled to before it is tapped back and checked. Both are checked; what could not be set back is a warning, every change is in `meta.settings`. Found with 150 screens of iOS Settings: a run chose another Siri language, and the next run reported it as a change.
- Views of other processes: a row that seems to open nothing gets one more look before the next tap on its screen (+1 read), and a read that lists nothing but the app (the contact picker of Siri > "Meine Informationen", seconds after its tap) is closed with a fresh start, never tapped into blindly.

### Long screens: scrolling
- `--scroll` (`crawl.scroll`, `--scroll-pages <n>` / `crawl.maxScrollPages`, UI field, MCP `scroll`): screens whose content reaches the bottom are scrolled page by page. Their buttons below the fold become actions (scrolled into view before the tap), their texts count in the comparison, and the pages are joined into one tall picture.
- Swipes are slow (30 % of the height in 1 s); the real shift is measured on elements both reads have. Pages end when nothing moves, at the page limit, or when two pages share nothing.
- A floating bar at the bottom (the search field of the iOS 26 Settings) is recognised as what stays put while the content moves: an element under it is scrolled up before the tap, and the tall picture shows it once.
- A screen is recognised in any scroll position (its pages' fingerprints and signatures).
- Two runs show the same tall picture: the reach is a fixed length (half a screen per `maxScrollPages`), cut off exactly, instead of a number of swipes whose reach varies with momentum; the shift is measured again after each picture; new rows are taken above the blurred edge iOS 26 draws over a bottom bar; the bottom bar itself comes from the first page; what stays put while scrolling (an A–Z section index) shows only once; a floating search field that iOS shrinks and grows while scrolling is left out of the lower pages. iOS Settings, depth 1, scrolled twice: 16 of 16 screens identical.
- Comparing pictures of different heights (a page that got longer): the common part is compared, the extra rows count as changed; before, the whole screen counted as 100 % changed. Status bar and home indicator masks use one screen's height.
- Drivers: `swipe` on the simulator (idb_companion HID swipe, or `idb ui swipe`) and on iPhones (WebDriverAgent `dragfromtoforduration`).
- iOS Settings, depth 1: 16 screens instead of 10.
- Fix: an app that was already in front before the start counted as not started (the launch wait of the previous fix).
- Settings, 100 screens, scrolled twice, showed four weak spots, fixed:
  - a screen read while the one before was still animating out shared nothing with the first swipe and was not scrolled at all: the first swipe is measured again from a fresh read;
  - a tap on a row under a floating search field hit the field (it opened the keyboard): the field counts as covering what lies under it, also when the floating bar was not recognised;
  - a tap further down that opened nothing left the list scrolled, and it came back as a second screen of the same name: the list is scrolled back to the top and recognised;
  - a long picture without a bar at the bottom ended with a row of the first page again (behind the home indicator): that strip is now plain.
- A screen is read once more after its picture is steady: the read right after a tap could still hold parts of the screen before, whose texts then counted for the new one ("Kalender" with the list it was opened from) and whose search bar cut its tall picture short.
- A dialog over another screen (an alert, a small sheet: iOS lists only its own elements) is compared alone; the screen dimmed behind it, in whatever scroll position, does not count.
- Screen names: a heading in the upper third names the screen (iOS 26 "Apple Intelligence & Siri" under its icon, not the "BETA" badge above it).

- Fix: after a launch the simulator shows the app that was in front before, or the home screen, for a moment, on a cold start for seconds. The crawler took that for the app's first screen and every tap after it for a crash. It now waits until the app is in front (its own label once known), up to 15 s, and otherwise stops with "… did not come to the front".

## 0.4.0

### Ready to publish
- npm metadata (`mcpName`, keywords, author, `publishConfig`), `server.json` for the official MCP Registry, a Claude Code plugin (`.claude-plugin/plugin.json` with the MCP server, `skills/snappcrawl/SKILL.md` that tells Claude when and how to check an iOS app) and a marketplace in the same repository (`/plugin marketplace add mace90/snappcrawl`), a Homebrew formula template, and `RELEASING.md` with every publishing step in order. Nothing is published yet.
- `snappcrawl init --agents --npx` writes `npx -y snappcrawl mcp` into the MCP configs, for repositories cloned without a global install.
- README: install for every agent and CI at the top, a picture of a real comparison.

### Build from Xcode and CI
- `check --build` (and `crawl --build`) builds the app in the folder for the Simulator (`xcodebuild`, workspace before project, the only or the like-named scheme), installs it and takes the bundle id from the build. `--project`, `--scheme`, `--configuration`, `--set KEY=VALUE`.
- `--base-ref <git ref>` builds that state in a temporary worktree, crawls it first as the baseline and then compares the working tree with it: a regression check of a change without keeping a baseline. MCP `check` takes `build`, `baseRef`, `dir`, `project`, `scheme`, `buildSettings`.
- GitHub Action (`uses: mace90/snappcrawl@main`, `action.yml`): installs idb and snappcrawl from the action's own source, boots the newest iPhone simulator, builds and crawls the pull request's base and head, writes the job summary, keeps one pull request comment up to date, uploads report, JSON and JUnit, fails on `broken` (or `changes`, or `never`).
- `--junit <file>` for `check` and `diff`: one test case per screen. On GitHub Actions `check` also appends its Markdown result to the job summary.
- `examples/ios-demo`: a small SwiftUI app (tabs, list, detail, form, sheet) with a variant build (`-DVARIANT_B`), used by `.github/workflows/demo.yml`.
- iOS 26 tab bars: SwiftUI lists the tab bar as one empty group. The simulator driver reads the tabs from the automation tree (and, where that names them after their symbols, at their place), with the selected tab. Before, tab apps were crawled without their tabs.
- Tabs count by their place in a screen's identity (signature, fingerprint), not by their label: iOS 26 names a tab after its symbol in some reads (`house`) and after its title in others (`Start`), which made one screen look like two. Baselines of tab apps made before should be crawled again.
- Screen names: a heading at the top (how iOS 26 lists a SwiftUI navigation title) comes before the selected tab.
- `diff.threshold` is now 0.05 (was 0.1). At 0.1 a new white row on the light gray background of an iOS list measured 0.04 % and counted as unchanged; at 0.05 it is 0.13 %. Unchanged screens of the iOS Settings stay at exactly 0 either way.

### For coding agents
- `snappcrawl mcp`: an MCP server on stdio (JSON-RPC by hand, no SDK) for Claude Code, Codex, Copilot, Cursor. Tools: `status`, `list_apps`, `install_app`, `check`, `check_status`, `stop`, `compare`, `screen` (with the pictures as images), `review`, `set_baseline`, `ignore`. Server instructions tell an agent when to check and how to read the result. A long check answers with a job id within `wait` seconds (some clients end tool calls after 60 s) and sends progress notifications.
- `snappcrawl check`: crawl and compare with the baseline in one go; the first check saves the baseline. Exit codes: 0 passed, 1 broken or rejected, 2 changes to review, 3 needs a person, 4 setup.
- `--json` for `check`, `diff`, `runs`, `apps`, `devices`, `doctor`: one JSON document on stdout, the log on stderr. `diff --markdown` for pull requests.
- Changes in words: every screen stores its texts; a comparison lists the texts that came and went (numbers count as the same text) beside the buttons renamed, moved or removed. A screen with other texts or buttons counts as changed even with the same pixels.
- Never stuck waiting: without a terminal, with `CI`, `--json` or `--no-input`, a crawl that needs a login, a code or a PIN stops with exit code 3 and says which variables to set.
- A crash the baseline had too is marked `known` and does not make a check `broken`.
- `check` takes the limits of the baseline unless given. Screens a run did not reach because of its screen or time limit count as *not reached* instead of *unreachable* (`meta.stopped`).
- `snappcrawl init --agents`: a *UI checks with snappcrawl* section in `AGENTS.md`, an import in `CLAUDE.md`, `.github/copilot-instructions.md`, and the MCP server in `.mcp.json`, `.vscode/mcp.json`, `.cursor/mcp.json`. Marked blocks, other content untouched, idempotent.

### Faster on the simulator: idb_companion directly
- Reading the screen, tapping and screenshots go straight to `idb_companion` over its local socket (gRPC over HTTP/2 with Node's own `http2`, no new dependency) instead of starting the `idb` command line tool each time: a read takes 0.09 instead of 0.3–0.44 s, a tap 0.1 instead of 0.4 s, a screenshot 0.28 instead of 0.58 s. Same elements, pixel-identical pictures. If the companion cannot be reached or answers twice with an error, the crawl goes on with the `idb` command line; `SNAPPCRAWL_IDB=cli` always uses it.
- After a tap the screen is read after a third of `settleMs` and then until it stands still. The full `settleMs` is only waited for while the screen still looks as before the tap, so a transition that starts late is not missed.
- Following the baseline, a tap whose baseline screen is slow to come (the app asks its server first) gets a little longer before it counts as leading elsewhere.
- In the iOS Settings (depth 3, 50 screens, following the baseline): 5:27 instead of 7:11 minutes. Compared with the baseline: 50 of 50 screens found again, nothing new or unreachable; left as changed is only the animated *Aktionstaste*.

### Steadier pictures
- A new screen's picture is kept once a second picture a moment later agrees with it and it shows no scroll bar. iOS shows a list's scroll bar for a moment when the list appears or grows; depending on timing it was in one run's picture and not in the other's. The same check waits out the last points of a sheet sliding in. A screen that never stands still (an animation) keeps its last picture after about 3 s.
- The home indicator at the bottom is left out of the comparison like the status bar (`diff.ignoreHomeIndicator`, on by default): iOS 26 tints it after the screen before, so it differed between runs.
- Fix: an app that reopens on the screen it was left on (the iOS Settings do) was taken for a new launch screen, and everything before it for a one-time intro. Now the crawler goes back with the app's back button.

### Ignoring areas
- Per app and screen name, an area or a whole screen can be left out of the pixel comparison: Compare → *Ignore an area* (drag over the picture) or *Ignore the screen*; `snappcrawl ignore <screen> [--area x,y,w,h]`, `ignore rm <n>`; `diff.ignore` in the config. Stored in `.snappcrawl/ignore.json`, in points.

### Two builds at the same time
- `crawl --then <bundle> --parallel <simulator>` (UI: *the second build runs → at the same time on …*) crawls the test build on a second simulator while the baseline is crawled, about half the time. The test build does not follow the baseline then; its screens are matched afterwards.

### Faster
- Going to a screen without a restart: from the screen that is showing, or after up to three *Back* taps, the crawler follows the taps from a screen on the way. A relaunch is only the fallback. In the iOS Settings (depth 3, 50 screens): 5 restarts instead of 18, about 7 instead of 9 minutes. The comparison of two runs: 50 of 50 screens found again.
- A *Back* that changes nothing is not tapped again: the app is restarted at once.
- A screen read is reused while nothing was tapped. The app state (crash, other app) is only asked for when the screen no longer belongs to the app, which saves one call per tap. After a crash the crawler no longer waits for the home screen to stand still.
- Comparisons write a diff image only for changed screens (50 screens: 7 instead of 15 seconds).
- The list of runs is read again only for runs whose `atlas.json` changed, so the web UI stays fast with many runs.

### PIN
- New setting `auth.pin` (`SNAPPCRAWL_PIN`, or the *pin* field in the web UI): a PIN of any length that the app asks for. On a number pad the digits are tapped one by one, otherwise it is typed into the field. A send button is tapped if needed, and a confirmation prompt gets it once more.
- A wrong PIN is never retried on the same prompt (it could lock the account): the crawl warns and pauses for you. Without a PIN it pauses too. The log shows only the number of digits.
- A login followed by a PIN is handled in one go.

### Two builds side by side
- `crawl --bundle com.acme.app --then com.acme.app.beta`: crawls the first app as the baseline, then the second against it, then compares. Web UI: Setup → App → *then crawl*.
- `--against <bundle>` (`crawl.against`, UI field): one run compared with the baseline of another app. It follows that baseline and takes over its intro mode. The run stores `meta.against` and `meta.baseline`.
- `diff`, `review`, `report` and the Compare tab without arguments compare such a pair.

### Label and place: renamed and moved buttons
- Buttons of a run are paired with the baseline's by accessibility id, label, then place (relative to the screen size). The same place with another label counts as **renamed**, the same label at another place as **moved**.
- Following the baseline, a renamed or moved button is tapped as the baseline's, and the screen behind it is matched to the baseline's screen (from a similarity of 0.6). The log says whether a renamed button leads where the old one did. A button that only shares the place gets no second try.
- Reports (UI, HTML, CLI) list renamed, moved and removed buttons per screen, each with *leads to the same screen* or *leads elsewhere*. List cells and links give no hints.

### Comparable runs: follow the baseline
- A run with a baseline repeats it first. It visits the baseline's screens in the order the baseline explored them, each with its actions in the baseline's order. A tap that leads somewhere else is tried once more after a fresh start.
- At the screen limit the baseline's screens are still visited; the limit applies to what is new.
- Every screen stores the baseline screen it matches (`base`), and `diff` matches by that first. Each run stores its exploration order (`meta.order`).
- Two crawls of Maps in the simulator with 12 screens: freely, 1 new and 1 unreachable screen. Following the baseline: 12 of 12 found again, nothing unreachable.
- `--no-follow` / `crawl.follow: false` / UI checkbox to explore freely.
- Fix: two runs started in the same second no longer share a folder.
- Fix: after a tap or a launch, the screen is read until it stands still: two reads with the same layout, not empty. A read during a push animation used to list the old and the new screen at once, for example the iOS Settings list plus *Bedienungshilfen* with 29 elements instead of 16. Such a screen got wrong actions, the way back to it failed, and the pages behind it were missing from the run. Runs made before this fix can be poor baselines, so crawl a new one.

### App intro: skip it or see it in every run
- New option `--intro keep|skip|fresh` (`crawl.intro`, UI: Setup → app intro) for screens an app shows only on its first start.
- `skip`: a warm-up before the crawl taps through the intro (skip and continue buttons, dismiss labels), allows permission prompts and accepts cookie banners. It restarts the app until it opens the same way twice, then crawls without the intro.
- `fresh`: resets the app before the crawl, so every run, including the comparison, has the intro. On the simulator it clears the data folder and permissions; `--reinstall <App.app>` uninstalls and installs a build (simulator and iPhone); on an iPhone without a build the crawl pauses and asks you to reinstall the app.
- With `skip` and `fresh` a cookie banner is accepted. With `fresh` it stays in the map as a one-time screen, and hints at the start are not tapped away.
- Without `--intro` a run uses the mode of the app's baseline. The mode is stored in `meta.intro`. In `keep` mode the log names the one-time screens and points to `fresh` and `skip`.

### Crawl order: navigation first
- On every screen, elements are tapped by tier: preferred labels, then navigation (tab bar, navigation bar, toolbar, segmented control, menu buttons), then other buttons, then list cells and links. Within a tier: top to bottom, left to right. Before, the order was only by position, so the tab bar at the bottom came last.
- The queue follows the same tiers within a level: screens reached through navigation are explored before those reached through buttons and list items. Still level by level.
- Each tab is tapped once per run. On other screens the same tab only adds the known transition, without a tap and the way back.
- Bars are found by position (an element counts when at least 75 % of it lies inside the bar), so they also work in the simulator, where idb reports them as plain groups. The simulator's back button is recognised by its role even when it carries the previous screen's title: it is no longer tapped as an action, and is used to go back instead of restarting the app.
- New option `--prefer a,b` / `crawl.prefer`: labels tapped before everything else, in the order given.
- New option `--max-per-list n` / `crawl.maxPerList`: only the first n cells of each list.
- Both in the web UI (Setup → Limits and interruptions). `config set` stores list settings (`crawl.prefer`, `crawl.blocklist`, `crawl.dismiss`) as lists.
- README: a new section "Crawl order" explains the algorithm and the options.

## 0.3.0 · 2026-11-26

### New name: snappcrawl
- The project was called **snapcrawl** before. Command, package, data folder (`.snappcrawl/`), config file (`snappcrawl.config.json`), home folder (`~/.snappcrawl/`, including WebDriverAgent), environment variables (`SNAPPCRAWL_*`), report file names and the suggested WebDriverAgent bundle id use the new name. Repository: https://github.com/mace90/snappcrawl
- Moving over: the old `.snapcrawl/`, `snapcrawl.config.json`, `~/.snapcrawl/` and `SNAPCRAWL_*` are still read while the new ones do not exist, with a one-time hint. `snappcrawl migrate` moves data and config, renames `env:` references and adds `.snappcrawl/` to `.gitignore`. Reinstall with `npm i -g github:mace90/snappcrawl` (and `npm uninstall -g snapcrawl`).

### Everything in the web UI, everything in the CLI
- `snappcrawl` without arguments checks the setup and opens the web UI.
- Web UI: device list with Refresh and boot by click; iPhone status (connected, trust, locked, Developer Mode, WebDriverAgent set up / running / in control); WebDriverAgent setup with the team id filled in and live progress, start, stop; a crawl on an iPhone starts WebDriverAgent itself; problems on the iPhone appear as hints with the action to take.
- Setup per run: permission prompts, dismiss labels, blocklist, prepare. Runs can be deleted (confirmed in the page). New Settings tab: AI provider, model and API key (stored in `~/.snappcrawl/config.json`, mode 600, shown masked) and the system checklist.
- New commands: `setup`, `boot <simulator>`, `runs rm <run>`, `notes`; crawl options `--minutes --alerts --dismiss --block`. UI and CLI call the same functions (`src/control.js`, `src/doctor.js`); `src/actions.js` lists every action with its UI place, command and route, checked by a test.

### Terminal
- Start banner (ANSI Shadow wordmark with the logo), compact line under 100 columns, none without a terminal, with `NO_COLOR` or in CI; truecolor, 256 or 16 colours.
- Setup checklist with a spinner per line, grouped into system, devices, iphone and optional, with the exact fix next to anything missing.
- `snappcrawl setup` walks through every missing piece: explains it, runs the fix after a yes, shows sudo commands for you to run, describes iPhone and Xcode steps.
- Crawl progress as an estimate, in the CLI status line and the Run tab: percent and time left, from the taps tried against the taps found so far and bounded by the screen and time limits (it adjusts as new screens appear).
- Headings with a thin rule, aligned tables, a live status line (progress, time left, screens, transitions, taps, time) during a crawl, errors as a short block with cause and fix; stack traces only with `--debug`.

## 0.2.0 · 2026-11-26

### Real iPhone over USB
- New driver `ios-device`: finds iPhones with `devicectl`, drives them through WebDriverAgent (tap, type, app state, screenshots, permission alerts), with fallbacks for older WDA endpoints and a clear message when WDA is not reachable or lost control after the iPhone was locked.
- `snapcrawl wda setup | start | stop | status`: builds the newest WebDriverAgent release with your team, starts it on the iPhone and forwards port 8100 through usbmuxd (built in, no iproxy needed).
- `--device` for `crawl` and `apps`, `devices` lists simulators and USB iPhones, `doctor` checks devicectl, Developer Mode, usbmuxd and WDA. The web UI shows USB iPhones and how to start WDA.
- Diffs mask the measured status bar at the screenshot's pixel scale.

### Real-world apps
- `--prepare` (UI: *Prepare app manually before crawl*): pause after launch; the screen you leave the app on becomes the root.
- Onboarding sheets and hints are dismissed (`crawl.dismiss`); cookie and privacy decisions are never made automatically.
- Permission prompts are denied by default (`crawl.systemAlerts`: dismiss, accept, pause).
- Links in web content are skipped; a tap that opens Safari or another app is logged as *left app*, the app is brought back.
- Screen identity by signature similarity (`crawl.matchThreshold`, 0.8): rotating ads, headlines, prices and web content no longer create new screens or break replays. Different navigation bar titles stay different screens.
- Replays check every step, dismiss interruptions, resume from the deepest known screen and restart once before giving up; matches are logged.
- Onboarding shown only once is marked *one-time*; the screen the app opens on afterwards becomes the launch screen. Diffs show missing one-time screens as *one-time (skipped)*, not as unreachable.
- Better screen names: navigation bar title, selected tab, large text, then the action; duplicates are numbered.

### Baselines, review and reports
- One baseline per app, run history in the UI, app names.
- Standalone HTML reports (`snapcrawl report`, `--full`; Export in the UI) with result passed / failed / in review.
- `snapcrawl review` to approve or reject changes from the terminal; `diff`, `review` and `report` compare the newest run after the baseline by default.

## 0.1.0

- First release: crawler for the iOS Simulator (idb), login with TOTP, manual or prompted 2FA, blocklist, crash detection.
- Pixel diff between runs (same, changed, new, broken), local web UI with live crawl, screen graph and review, optional model notes, demo data.
