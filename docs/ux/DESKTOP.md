# Desktop integration

How akou lives on the desktop around its window: the tray or menu bar item, global hotkeys, the application menu, the floating recording indicator, notifications, start at login, first run and permissions, updates, the model manager, the settings registry and the speech-engine settings, and the privacy indicators that tie them together. It covers macOS, Windows and Linux.

The main window is in [WINDOW.md](WINDOW.md), the command line in [CLI.md](CLI.md), the `akou://` scheme and OS automation in [PROGRAMMABILITY.md](PROGRAMMABILITY.md) section 8. The rules every line here follows are in [PRINCIPLES.md](PRINCIPLES.md), and the gap list against other tools is in [COMPETITOR-MATRIX.md](COMPETITOR-MATRIX.md). How the lines are tested is in [TESTING.md](../TESTING.md) and [CI-CD.md](../CI-CD.md). The architecture behind the shell is [DESIGN.md](../DESIGN.md) sections 1.4, 1.5, 7 and 9.

## 0. The simple version

- **The tray item is the app when the window is closed.** It always has an icon, and the icon alone says idle, recording, paused, degraded or shared. Its menu reaches Record, Stop, Mute, Pause, the last calls and Quit.
- **One small floating window does two jobs.** While recording it is the indicator with Stop. It carries no transcript text, so it can stay up during a screen share. It is also where every prompt with a button goes, because ElectroBun's notifications have none, such as an auto-stop countdown the user switched on.
- **Notifications only inform.** A short fixed list of events (a call started by something other than the window, capture dead, a start refused, notes ready, a hand-off failed), never with call content, and quiet while the window is in front.
- **First run proves capture works.** Each permission gets one screen with one button, then a 3 s test per channel with meters. A missing system-audio grant shows up before a real call, not after it.
- **Speech engines are rows from a registry.** The model manager and the engine settings draw whatever engines the registry lists. Adding an engine is one registry entry and its runtime adapter. No screen changes.
- **Every setting says when it takes effect, and the ones that can apply at once do.** A hotkey change re-registers the hotkey. A login-item change writes the login item.
- **akou makes no network call you did not ask for.** The update check is off until you switch it on.

**Ownership.** This file owns the tray, the application menu, the Dock, the floating indicator, notifications, the quit path, the first-run flow, the settings registry fields and group list, and the speech-engine settings. Its ids and priorities are the ones beads use. [WINDOW.md](WINDOW.md) sections 3.2, 10 and 11 point here, and the matrix rows mirror these ids:

| Here | WINDOW.md | COMPETITOR-MATRIX.md |
|---|---|---|
| DK-T1, DK-T2 | W3.9 | SYS-01, SYS-02 |
| DK-T3, DK-T4 | W3.14 | SYS-03 |
| DK-M1 | W3.8 | WIN-04 |
| DK-M2 | W3.10 | |
| DK-M3 | W2.6 | WIN-16 |
| DK-F1 | W3.6 (was the compact strip) | |
| DK-F3 | | SYS-05 |
| DK-N1, DK-N2, DK-N4 | W3.11 | SYS-04 |
| DK-N3 | W3.12 | SYS-04 |
| DK-P3 | W3.7 | WIN-07 |
| DK-K4, DK-K5, DK-K6, DK-K7 | W11.7, W11.8 | KEY-07, KEY-08 |
| DK-O1, DK-O2, DK-O3 | W10.2, W10.3, W10.4 | |
| DK-S1, DK-S4 | W11.2, W11.3, W11.5 | SET-01, SET-03, SET-04 |
| DK-S3 | W11.6 | SET-05 |
| DK-D1 | | REC-18 |

Where a matrix row carries another priority, the one here wins, for the reason given on the line (WIN-07 is P1 here because it depends on a spike). `akou://` is owned by [PROGRAMMABILITY.md](PROGRAMMABILITY.md) PG-U1. Tray and notification strings come from the message catalog WINDOW.md defines.

The shell is already built behind a seam. `NativeUi` in `src/main/window/shell.ts` wraps ElectroBun, so the tray, hotkey, quit path and notification policy are unit-tested with a fake and nothing opens a window in a test. Every line below keeps that seam.

## 1. What we do not build

| Not built | Why | What covers the need |
|---|---|---|
| Auto-recording by default | Non-goal: akou starts only when a person or an agent asks ([PRINCIPLES.md](PRINCIPLES.md)). [ROADMAP.md](../ROADMAP.md) allows a per-app opt-in, off until chosen; whether to build it is open decision 1 | DK-D1, if the answer is yes |
| A calendar connector, calendar reminders, "Coming up" lists | akou would keep a calendar database and grow toward a knowledge tool | The `akou` skill reads the invite through the harness and starts with the title and attendees (`akou start -t … --vocab …`) |
| Listening to audio to detect a meeting | Detection must never be a second recorder | The OS already knows which process holds the microphone (DK-D1) |
| Transcript text, answers or an ask box in the floating indicator | It stays on top while the user shares their screen | A click on it brings the window forward; the palette turns text into a question (`Mod+K`, "Ask: …", WINDOW W14.5). The dictation pill is a second window under its own rule ([DICTATION.md](DICTATION.md) DC-D2) |
| An update check on by default, or a GitHub API poll next to the updater | akou makes no network call the user did not ask for ([PRINCIPLES.md](PRINCIPLES.md) principle 10, [CLI.md](CLI.md) section 1) | The opt-in check through ElectroBun's `Updater` (DK-U1) |
| A menu bar popover or a mini app in the tray | Apple's guideline: a menu bar extra shows a menu, not a popover | The tray menu plus the floating indicator |
| Notification action buttons through a patched ElectroBun | A fork to maintain for one feature | The floating indicator carries every button (DK-F2) |
| A start or stop sound on by default | The mic hears it, so the call hears it | Parked as an opt-in cue (section 18) |
| Mobile, watch or in-person capture apps | Outside the three desktop targets | The share link lets a phone view a live call ([DESIGN.md](../DESIGN.md) 8.3) |
| Signed builds and notarization now | Done in 0.6.1: Developer ID signed and notarized | The update notice links the release (DK-U1) |

## 2. Priorities and the shape of a line

The same scale as [PROGRAMMABILITY.md](PROGRAMMABILITY.md) section 2:

- **P0**: a control that silently does nothing, a promise the repo makes that does not hold, or a hole in the rule that recording never stops silently and is never hidden. Before the next release. Here a P0 is also small: one PR fixes it. Design work and new surfaces are P1 even when they close a gap.
- **P1**: part of the UX milestone.
- **P2**: the milestone after, or when the P1 it builds on lands.
- **P3 and undecided features**: the parking list in section 18. A name, where it was seen and one line. No acceptance and no bead until someone asks for it.

Every line in a table has an id (`DK-…`), a priority, where it comes from (our intent, our design, a gap found in the code, a competitor, or a platform guideline), an acceptance check that can fail, and what akou has today: **has**, **partial** or **missing**, read from `origin/main`. A line becomes one bead: the id goes in the title and the acceptance check in the acceptance field.

## 3. What each OS gives us

ElectroBun decides most of what is cheap and what is hard. These facts come from the 2.0.1 SDK and its shipped native library, with the hotkey and the main window frame read again for 2.0.8, and each one shapes a line below.

| Capability | macOS | Windows | Linux |
|---|---|---|---|
| Tray item | Status item; `Tray` takes an `image` and a `template` flag, so the OS recolours it for dark and light menu bars | Notification-area icon | Ayatana AppIndicator: icon and menu; no raw click on the icon; stock GNOME shows no tray without the AppIndicator extension |
| Global hotkey | Since 2.0.8 a Carbon `RegisterEventHotKey` (exclusive): no Accessibility grant, it fires while akou is in front too, the app in front no longer gets the key, and registering fails when another app holds the combination. 2.0.1 used an `NSEvent` global monitor, which needed the Accessibility grant and could register without ever firing ([electrobun#334](https://github.com/blackboardsh/electrobun/issues/334)) | Global registration | X11 grab; Wayland needs the GlobalShortcuts portal |
| Notifications | `Utils.showNotification`: title, subtitle, body, silent. No action buttons, no click event | Same API; behaviour to verify | Same API; behaviour to verify |
| Always-on-top small window | `setAlwaysOnTop`, `setVisibleOnAllWorkspaces`, `titleBarStyle: "hidden"`, `transparent` | Same | Same; stacking depends on the compositor |
| Main window frame | `titleBarStyle: "hiddenInset"`: no title strip, the traffic lights over the page. The page moves the window through drag regions (the `electrobun-webkit-app-region-drag` and `-no-drag` classes, which its preload turns into a window move on mousedown); since 2.0.8 a double-click on a drag region runs the title bar action the user chose in System Settings, natively | The native frame | The native frame |
| Hiding a window from screen capture | Not in the SDK. `BrowserWindow.ptr` exposes the native window, so `NSWindow.sharingType` can be set through `bun:ffi`; whether current screen sharing honours it must be measured | Not in the SDK; `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` through `bun:ffi` on Windows 10 2004 and later | No reliable way: the compositor decides |
| Dock | `reopen` event, `Utils.setDockIconVisible` | n/a | n/a |
| URL scheme, file types | `urlSchemes`, `fileAssociations`, delivered as `open-url`. The scheme registers only when the app is in `/Applications`, and [getting-started.md](../getting-started.md) also allows `~/Applications` | "Not yet supported" | "Not yet supported" |
| Updater | `Updater` with delta patches and a full-bundle fallback, fed from a static `release.baseUrl`. `Updater.checkForUpdate()` reads the `<platform>-update.json` manifest without applying anything | Same, with the truncation bug DESIGN 9 names | Same |
| Start at login | LaunchAgent (built) | `HKCU` Run key (built) | XDG autostart (built); the Background portal inside Flatpak |
| Which process holds the mic | Core Audio process objects, which the helper already lists for per-app capture (`kAudioHardwarePropertyProcessObjectList`) | Audio sessions on the capture endpoint (`IAudioSessionManager2`) | PipeWire or PulseAudio source outputs with their process |
| Microphone permission | A prompt, attributed to the app that spawned the helper | Settings > Privacy > Microphone, with a deep link | None outside a sandbox |
| System-audio permission | A prompt for the process tap. We know of no public call that reports its state, so the only proof is audio arriving | None for loopback | None |

## 4. Tray and menu bar

Today the tray always has an image, drawn by `scripts/tray-icons.ts`: the idle mark per OS (a template PNG on macOS, an ICO on Windows, a PNG for the AppIndicator). While a call records, macOS shows a second template, a filled disc with the mark cut out of it, and Windows and Linux show the mark with its dot in the brand red. The macOS one is a template so the menu bar inks it on any bar, translucent, dark, light or with the menu open; a plain image in a fixed colour faded into some of them (TRAPS "An invisible recording mark"). ElectroBun's `setImage` drops the template flag and the size there, so on macOS the shell swaps the status item instead (`native.ts`).

The title (`trayTitle` in `shell.ts`) shows, in priority order, a dictation, a share, a paused call's `❚❚`, and on macOS a recording call's elapsed time as `h:mm` (`0:23`), counted from the call's first part in its log, so an app restarted mid-call shows the call's own time. Windows draws no title beside a tray icon and an AppIndicator label shows on some Linux panels only, so there the menu's header carries the time. The tray refreshes on every change of state and once a minute while a call is live, on the call's own minute; a refresh in the same state sets neither the title nor the menu again.

The menu while a call is live: a disabled header with the title (cut at 40 characters), the workspace and the elapsed minutes (`Weekly sync · work · 23 min`); a disabled warning per capture side that records nothing (`⚠ System audio lost`, `⚠ Microphone lost`, from the newest part's health, as the window's dots read it); `❚❚ Pause` or `▶ Resume`; `■ Stop recording`; `Ask about this call…`, which opens the window on the call with the ask box focused; then dictation, Show akou and Quit akou. Idle: `● Record`, dictation, Show akou, Quit akou. The tray menu takes no accelerator, so Start dictation names its key in the label, as the application menu names it. Open at login is in Settings, which applies it at once (DK-L2). A tray or hotkey start that is refused says why in a notification.

The design is a monochrome template icon per state, a text title only as an extra (the elapsed time while recording), and a menu that controls a running call without the window.

Tray states, in priority order when several hold: **dead or permission-suspect** (a warning mark), **shared** (the recording dot with a ring), **recording** (a filled dot), **paused** (two bars), **final pass running** (a small progress mark), **update ready** (a badge), **idle** (the plain mark). Each has a distinct shape, never only a colour ([PRINCIPLES.md](PRINCIPLES.md) principle 12), and a tooltip that says it in words.

The menu while recording:

```
● Recording "Standup" · 12:04 since 15:36
  Mute microphone            (the global mute key, if set)
  Pause
  ■ Stop recording           ⌥⌘R
  Ask about this call…
  Copy last 5 minutes
──────────
  Stop sharing               (only while shared)
  Show akou
  Recent calls  ▸  (last five, opens the window on one)
──────────
  Check for updates…
  Quit akou
```

While idle the first item is `● Record` with a submenu `Record in workspace ▸` listing the workspaces. Call titles appear in the menu because only the person at the machine sees it. They never appear in a notification (section 8). "Copy last 5 minutes" puts that stretch of the transcript on the clipboard with wall-clock times, the tray's version of hark-viewer's "Copy transcript so far", for pasting into a chat while the window stays closed.

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-T1 | A template tray icon, shipped as image assets per OS (template PNG on macOS, ICO on Windows, PNG for AppIndicator), always set, including idle. One image is enough for this line; the existing text title keeps showing recording state | P0 | gap: no image in the repo, empty idle title; Apple HIG menu bar extras | A shell unit test asserts `createTray` receives an image, and a positive control with no image fails it. On the reference Mac, the idle item is visible in a dark and a light menu bar (screenshots recorded in the release checklist). On Ubuntu with the AppIndicator extension, the icon shows | has (unit test); the menu bar and Ubuntu checks are in the release checklist |
| DK-T2 | One icon per state (dead, shared, recording, paused, final pass, update, idle) with `setImage`, plus a tooltip in words | P1 | intent: glanceable state; DESIGN 8.3 promises "a changed tray icon" while sharing | A table-driven test over `AppStatus` fixtures asserts the icon and tooltip for each state and the priority when several hold. A positive control feeds a dead-and-shared status and expects the dead icon | partial (idle and recording icons, the macOS recording one a template of its own shape, TRAPS "An invisible recording mark"; paused and shared are a text title; a dead side is a warning line in the menu; with no display the mark waits for one, TRAPS "A new status item with no display") |
| DK-T3 | Elapsed time in the title while recording on macOS, as `h:mm` from the call's first part, moved once a minute on the call's own minute; the menu's header carries it on every OS | P2 | Granola floating timer; tray apps | Unit tests of `trayTitle` and `nextMinuteIn`; a shell test whose clock sits 80 ms before a minute sees the title move with no event, and nothing after the shell closes | has (`tests/tray.test.ts`) |
| DK-T4 | Menu items Mute, Pause, Copy last 5 minutes, Stop sharing, Recent calls, Record in workspace, Check for updates | P1 | gap vs hark controls; SYS-03; intent: every action through every door | Unit test of `trayMenu` per state lists the items. Clicking each through the fake calls the same app method the window calls (one parity test). Copy last 5 minutes on a fake call puts exactly the lines of the last 5 minutes, with times of day, on the fake clipboard | partial (Record, Pause, Resume, Stop, Ask about this call, Show, Quit, and a header naming the call; Ask is checked on the real page in `tests/ui/desktop.test.ts`) |
| DK-T5 | A tray start that fails says why: a notification with the reason, and the window shown on its models or permission card | P0 | gap: a failed tray or hotkey start only writes a log line | With models missing, the fake tray's Record produces one notification whose body names the window's download card, and the window opens on it | has (models card; a refused start for a permission names the privacy pane, since the window's permission banner shows only during a call) |
| DK-T6 | Linux without a tray: the window, the hotkey and the CLI reach every tray action; [getting-started.md](../getting-started.md) names the GNOME AppIndicator extension | P1 (M4) | GNOME Shell shows no tray by default | The parity test from DK-T4 also runs with the tray disabled and finds each action in the window; the install doc line exists | has: Settings in the window has **Quit akou** on Linux, with the tray's question during a call (`tests/ui/settings-page.test.ts`); the parity table names it; the install doc line |

## 5. Global hotkeys

Today there is one hotkey, `app.hotkey`, default `Option+Command+R` on macOS and `Control+Shift+F9` elsewhere (DK-K4; it was `Control+Alt+R`). It is registered once at start. A change waits for a restart and nothing says so. When registration fails, only the log hears about it.

Two problems are platform facts, not bugs in our code. On macOS, ElectroBun 2.0.1's global monitor needed the Accessibility grant: without it the hotkey registered and never fired. 2.0.8 registers a Carbon hotkey, which needs no grant (DK-K2, hardware check pending), so DK-K1 matters only for builds on 2.0.1. On Windows and Linux, `Ctrl+Alt` is AltGr on many European layouts, Spanish included, so a global grab on `Ctrl+Alt+R` can swallow a typed character.

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-K1 | macOS: check the Accessibility grant (`AXIsProcessTrusted` through `bun:ffi`) at start and on every hotkey change. When it is missing, the Settings hotkey row, the onboarding hotkey step and `akou doctor` say "the hotkey needs Accessibility" with a button that opens that pane. First, record which process the grant must be checked in: the launcher bundle or the Bun process that owns the monitor | P1 | [electrobun#334](https://github.com/blackboardsh/electrobun/issues/334); trap candidate below | A hardware note under `docs/gates/` records which process reports the grant, with the grant on and off. On a Mac with the grant removed, `akou doctor --json` reports `hotkey: needs-accessibility` and the Settings row shows the button. Unit test: a fake that reports no grant yields the warning; a fake with the grant yields none | missing |
| DK-K2 | macOS: a hotkey that needs no grant, through Carbon `RegisterEventHotKey` (an upstream ElectroBun change or a small native addon), decided by a one-day spike | P2 | ElectroBun #334 | With Accessibility not granted, pressing the hotkey on the reference Mac starts a call (hardware check). DK-K1's warning disappears for this path | partial: ElectroBun 2.0.8 registers the hotkey with Carbon `RegisterEventHotKey`; the hardware check is not recorded yet |
| DK-K3 | A changed `app.hotkey` re-registers at once from any door (window, `akou config set`, `PATCH /config`). A refusal comes back as an error on that door | P0 | gap: the setting takes effect only after a restart, and `PATCH /config` says "at the next start" for every key | `PATCH /config {"app.hotkey": "…"}` against the fake shell unregisters the old accelerator and registers the new one. A fake that refuses registration makes the PATCH answer `409 hotkey_taken` and keeps the old one | missing |
| DK-K4 | A default for Windows and Linux with no `Ctrl+Alt` and no common application shortcut. Settings warns when a typed hotkey contains `Ctrl+Alt` | P1 (M3) | Microsoft keyboard guidelines (AltGr) | A unit test over `hotkeyFor` asserts no default contains `Control+Alt` off macOS, and the validator warns for `Control+Alt+X`. The test keeps a list of known collisions (browser reload, Game Bar, AltGr) and checks the chosen default against it | has: `Control+Shift+F9` off macOS, and Settings warns under the field (unit test in `tests/desktop.test.ts`) |
| DK-K5 | A hotkey recorder in Settings: press the keys, see them as keycaps, see a conflict or a refusal, save | P1 | Raycast recorder | A Playwright test presses a combination into the recorder and the saved value equals the accelerator string. Pressing a taken combination on the fake shows the conflict text | missing |
| DK-K6 | A second global hotkey for mute (`app.hotkeyMute`, empty by default) | P2 | VoiceInk and Superwhisper multiple shortcuts; intent: keyboard first during a call | With the setting set, the fake hotkey toggles mute on the live fake call and back. Empty registers nothing | missing |
| DK-K7 | Wayland: bind through the GlobalShortcuts portal and show the trigger the portal returns | P2 (M4) | XDG GlobalShortcuts portal; ROADMAP M4 | On a Wayland session, akou calls `BindShortcuts` and Settings shows the portal's trigger description (manual check on Ubuntu 24.04 GNOME, recorded) | missing |
| DK-K8 | Wayland without the portal: akou registers no hotkey, reports `hotkeyBlocked: "wayland"` in `akou status --json`, and the Settings row gives the command a desktop shortcut runs, `sh -c "akou stop \|\| akou start"` | P1 (M4) | ElectroBun grabs keys through XWayland, sees none while another app has the keyboard, and reports success | The shell over the fake `NativeUi` registers nothing on Wayland and does on X11; on each distribution the command starts and stops a call under Weston (CI-31) | has: `tests/shell.test.ts`, `tests/ui/settings-page.test.ts` |

In-window shortcuts (focus notes, focus ask, mark a moment, play and pause, the shortcut sheet) are in [WINDOW.md](WINDOW.md). Only keys that work while another app is in front belong here.

## 6. The application menu, the Dock and quitting

On macOS akou sets the application menu with ElectroBun's Edit roles, which are what give editable web content the system copy, paste, undo and select-all shortcuts. Quit is the `quit` role, which runs the same before-quit path as the tray. Windows and Linux have no application menu to set, and their webviews handle the clipboard keys themselves. "Check for updates…" joins the menu with DK-U1, and "Show logs folder" once the app writes a log file: an item with nothing behind it would be a control that does nothing. Closing the window leaves the app running, by design; clicking the Dock icon opens it again, or brings it forward. Quitting from the tray, the menu or `⌘Q` during a recording asks first, and the window opens where it was left.

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-M1 | An application menu with the system roles: akou (About, Settings… `⌘,`, Check for updates…, Hide, Quit `⌘Q`), Edit (undo, redo, cut, copy, paste, select all), Window (minimize, zoom, close `⌘W`), Help (Open the docs, Show logs folder). On Windows and Linux, the same items where the platform has a menu | P0 | ElectroBun Edit roles; Apple HIG menu bar | On the packaged macOS app, `⌘C` and `⌘V` copy and paste in the notepad and the ask box (hardware check recorded). Unit test: the menu passed to the fake contains the Edit roles | partial: the Edit roles and the rest of the menu (unit test); Check for updates… waits for DK-U1 and Show logs folder for a log file; the keyboard check is in the release checklist |
| DK-M2 | Handle `reopen`: clicking the Dock icon with no window shows the window | P1 | ElectroBun `reopen` event | Shell test: a fake `reopen` with no window calls `openWindow`; with a window, it brings it forward | has (`tests/desktop.test.ts`) |
| DK-M3 | Quitting while a call records asks first: "A call is recording. Stop it and quit?" with Cancel as the default. The question is asked in the window, never in the SDK's message box, which blocks the main process (TRAPS "A synchronous SDK dialog"). A call that started since, or replaced the one asked about, is asked about too. A start that does not settle refuses the quit, and a notification says so. Once accepted, a second quit request is held until the call's log is closed. What `akou quit` does during a call is in [CLI.md](CLI.md) | P0 | intent: recording never stops by accident | Shell test: quit with a live fake call asks the fake page, and on Cancel the call is still recording. On Stop and quit, the log gets `part.ended {reason: stop}` before exit (`stop` is the reason every user stop writes). UI test: Cancel has the focus, Return, Escape, its × and a click outside it keep the call | has: the tray, the menu's Quit and `⌘Q` ask in the window (`tests/desktop.test.ts`, `tests/ui/desktop.test.ts`, `tests/ui/dialogs.test.ts`); `akou quit` is CLI.md's |
| DK-M4 | Remember the window's frame and restore it inside the visible work area | P1 | gap: the window always opens at 1280 by 820 | Close at a frame, reopen, same frame. A saved frame off every display is clamped into the primary work area (unit test on the clamp function) | has: `shell.json` in the config folder, `placeFrame` (`tests/desktop.test.ts`) |
| DK-M6 | "Install command-line tool" in the akou menu: links the bundled `akou` into a folder on PATH, asking for a password only if the folder needs one | P1 | DESIGN 6.1 promises it; [getting-started.md](../getting-started.md) asks for a manual tarball step | On a clean Mac the menu item makes `akou --version` work in a new terminal and match the app's version (hardware check). A second run says it is already installed | has: the menu item, the link and the password path (`tests/desktop.test.ts`); the app carries `akou` since this change (`smoke-app.ts` runs it from the bundle); the clean-Mac terminal check is in the release checklist |
| DK-M7 | The main window on macOS draws no title bar: `titleBarStyle: "hiddenInset"`, the traffic lights float over the sidebar's top and the dark page runs to the top edge, as in Notes or Music. The sidebar, the composer row, the ask row and a page's header (Settings, and every page drawn from the same header) start 28 px down; that strip and those rows move the window, a double-click on them does what the user chose for a title bar double-click in System Settings (zoom by default; ElectroBun 2.0.8 runs it natively, so the page asks for nothing), and the controls in them stay controls. The title stays "akou" for the Window menu, Mission Control and VoiceOver. Windows and Linux keep their native frame and the page its spacing | P1 | owner: the grey strip saying "akou" above the dark window | Shell test: the main window opens hidden-inset on macOS and with the default frame on Windows and Linux, the small windows keep `hidden`. UI test: on macOS the wordmark, Record and the ask box start under 28 px, the three rows are drag regions and no control in them is left draggable (positive control: a control without `no-drag`), a double-click on the strip or on a field sends the main side nothing; the Settings page and a page under it keep a 28 px strip above their header that stays at the top while the page scrolls, the strip and the header are drag regions; on Windows, Linux and in a browser nothing changes. On a real Mac the drag and the zoom work (hardware check) | has (`tests/desktop.test.ts`, `tests/ui/desktop.test.ts`); the drag and the zoom on a real Mac are in the release checklist |
| DK-M8 | An app that stopped answering costs seconds, not minutes: the command line asks `/healthz` for an answer within 3 s before its first request; a hung app (the port accepts, nothing answers for 10 s, the watchdog's silence) is stopped and started again for a command that changes something, or with `--restart`, and the command is sent once more, within 15 s, with one line saying so. A read says the app is not answering and stops nothing. A call that is recording is never stopped; the message says the audio is still being written and how to restart by hand. On macOS a `sample` of the hung process is kept in `hangs/` in the config folder. Inside the app, a watchdog Worker logs a thread that has not moved for 10 s, with the machine's load and where its `sample` is or why there is none, and, with no call recording and the thread still silent after the sample, ends the app so the next command starts a fresh one, and opens it again when its window was open, at most once in ten minutes: a process of its own stops the bundle's launchers left with no app below them, opens the bundle, waits for the new app to answer, tries once more, and writes the outcome to `app.log`. The app writes `app.log` itself | P0 | owner: a meeting recording that started 21 minutes late because the app had stopped answering and nothing recovered; TRAPS "An app that takes the connection and never answers" | E2E against a fixture that listens and blocks its only thread with SIGTERM ignored (`tests/cli-heal.e2e.test.ts`): `akou start` restarts it and records within the budget, `akou status` stops nothing and `--restart` restarts it, a recording helper keeps both processes alive, `akou quit` stops it and starts no other. A request that gets nothing back proves the fixture is hung before each case. `tests/watchdog.test.ts`: a blocked thread is logged and ended, with the watchdog off as the positive control; a recording call keeps it alive; bursts under the silence and a stopped and continued process never fire it. `tests/app-log.test.ts`: start, calls by id and quit, no title or name | has |
| DK-M9 | A call an agent starts (the CLI's `akou start`, MCP `akou_start`, `POST /calls`) shows the main window on that call, in front of the app in front, on the Space the user is on: the window comes to that Space, the user is never moved to another. It does not take the keyboard from the app the user is typing in. A minimized window is restored where the OS can do it without taking the keyboard; on Linux it stays minimized and the indicator keeps showing. Not on a start from the window, the tray's Record or the hotkey, nor on an attach (`akou start --attach`), which starts nothing. `app.showOnAgentStart` on by default turns it off. The app does this itself: no skill or tool tells the agent to open the window | P1 | owner: an agent started a recording and nothing on screen said so until the user looked for the menu bar | Shell test: an announced start by `agent:<client>` opens the window hidden and raises it on the call without `show`; a minimized window is raised again; a start by `user`, a refused start, a share and the setting off raise nothing, the setting on is the positive control; over the real app, an API start raises it and the tray's start and an attach do not; the raise hides the indicator. Unit test of `raiseSteps`, each OS's steps: on Windows and Linux never the SDK's activating restore. Shell test: on Linux a minimized window stays minimized and the indicator stays; on Windows it is restored and the indicator goes. A source check on `native.ts` maps each step to the one SDK or user32 call it runs and finds no `show`, `focus` or `activate` in the raise; it reads the source only and proves nothing about what the OS does. UI test: the Settings row. On a real Mac, the window comes forward on the current Space while the keyboard stays in the other app, minimized or not (hardware check) | has (`tests/desktop.test.ts`, `tests/ui/settings-labels.test.ts`), from ElectroBun 2.0.1's native code. macOS: `showInactive` is `orderFrontRegardless`, with no app activation; ElectroBun has no `moveToActiveSpace`, so joining every Space for the moment of the raise brings the window to the current one; a minimized window is restored with `deminiaturize:`, and whether that activates akou is not verified yet. Over a meeting app in full screen the window stays on its own Space: a full-screen Space takes only windows marked for it. Windows: the SDK's restore is `SW_RESTORE`, which activates, so a minimized window is restored through user32 with `SW_SHOWNOACTIVATE`; `showInactive` is then `SW_SHOWNA` and `SetWindowPos(HWND_TOP, SWP_NOACTIVATE)`, and Windows may still keep the app in front above it. Linux: the SDK's only restore is `gtk_window_deiconify` with `gtk_window_present`, which activates, so a minimized window is left minimized; `showInactive` is `gtk_widget_show_all`. The Spaces calls are a no-op on Windows and Linux. The raise on a real Mac, minimized or not, is in the release checklist |

DK-M5 (Dock visibility modes) is in the parking list.

## 7. The floating indicator

This is the one design for akou's second window. It replaces the compact strip WINDOW.md used to carry (W3.6), and the setting `app.floatingIndicator` replaces `window.compactOnRecord`.

One small always-on-top window, no title bar, draggable, its position remembered. It shows only while a call records or a prompt is waiting, and only while the main window is closed or minimized: an open window already shows the call, so the two never say the same thing at once. It has two jobs:

1. **The indicator.** A recording dot, the elapsed time, two thin level bars (you, the call), Open transcript, Mute and Stop. The elapsed time is the call's recorded time: it carries on across a new part and stands still while paused. A degraded capture turns the dot into the warning mark with one word ("call side silent"). Open transcript (or a click on the dot and time) shows the main window on the live call; a call started from the tray or the hotkey opens only the indicator, and one an agent starts shows the main window in front (DK-M9), which hides the indicator until the window is closed or minimized; asking goes through the palette ([PRINCIPLES.md](PRINCIPLES.md)). The main process sends it only the live call's id, state and mute, the part, pause, resume and health events rebuilt field by field, and the levels; its only controls are stop, mute and unmute of the live call.
2. **Prompts with buttons.** The countdown of an auto-stop rule the user switched on, "Low disk. Stopping in 30 s" or "Maximum length reached. Stopping in 30 s", with Keep recording (matrix REC-02 and REC-03). The "Record this call?" prompt, only if open decision 1 is answered yes (DK-D1). The confirm for a link that asks akou to record, only if [PROGRAMMABILITY.md](PROGRAMMABILITY.md) PG-U2 ships. A prompt that nobody answers dismisses itself and does nothing.

It shows no transcript text, no speaker names and no answers, so it is safe to leave visible during a screen share. It is also hidden from capture along with every other akou window where the OS allows (DK-P3).

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-F1 | The floating indicator: dot, elapsed time, level bars, Open transcript, Mute, Stop, click to open; draggable, position remembered; shown only while the main window is closed or minimized, whether or not the window has the focus; `app.floatingIndicator` on by default | P1 | Granola floating nub; Wispr Flow bar; MacWhisper overlay; intent: reach the live call during the call | UI test against the indicator page with a fake call: Stop stops, Mute mutes, a click opens the main window, Open transcript opens it on the live call after a start that opened none, and the dot changes on a `health {state: dead}` event. A content test renders the page with segments, a title and names carrying unique markers and finds none of them; a positive control injects one and fails. An RPC test finds none of the markers in anything sent to the indicator page, while the main window's RPC over the same call carries them (the positive control) Shell test: the indicator window is created on `call.created`; hidden while the main window is open, with or without the focus; shown when the window is minimized or closed; hidden again when it is restored or reopened; closed on `part.ended`; the minimize check runs only while the indicator and the window are both open | has: `src/ui/indicator.ts` in its own ElectroBun view; ElectroBun 2.0.1 sends no event for a minimize or a restore, so while both windows are open the shell asks `isMinimized()` once a second (`MINIMIZED_POLL_MS`) and on every focus change; UI tests drive it inside the real shell (`tests/ui/desktop.test.ts`), shell tests in `tests/desktop.test.ts`. The window is transparent and exactly as wide as the pill: the page measures the pill and asks for its width each time it changes (a longer time, Unmute, Paused, a warning), and the shell resizes the window keeping its right edge (`fitIndicator`); a UI test checks the width in each of those states and that nothing around the pill is painted. The look over a real meeting, the drag, the bars moving and the edge of the window are in the release checklist |
| DK-F2 | The indicator as the prompt surface: a queue of at most one prompt, each with a timeout and a "do nothing" default | P1 | ElectroBun notifications have no buttons | Unit test: two prompts queue in order; a timed-out prompt performs no action and writes nothing to the log | missing |
| DK-F3 | Consent reminder for calls not started from the window, with Copy a notice. We dropped it on 2026-09-30: a row on every start that had to be dismissed each time was noise, and telling the others stays the user's job. The akou skill no longer reminds the user either | P1 | intent: an agent-started recording is announced on the machine | Starting a call from the window shows no reminder row (`tests/ui/window.test.ts` "the confirm bar"); the indicator has none | dropped |

## 8. Notifications

Native notifications carry information only. Any action goes through the tray, the floating indicator or the window. The policy is one pure function, `notifyFor(event, context)`, so it is table-tested.

| Event | Title | Body | When |
|---|---|---|---|
| A call started, not from the focused window | Recording started | "Started by an agent" / "from the command line" / "from the hotkey", from the call's `by` | Always, even with notifications at `errors` |
| Capture dead or permission-suspect | Call side silent / Microphone silent | What akou is doing about it ("rebuilding", "check the permission") | Window not focused |
| Per-app capture lost every app it tapped | Recording the whole computer now | The app quit or restarted, akou records the whole computer, stop if the meeting is over; never the app's name | Window not focused |
| A start refused (hotkey, tray, agent) | Could not start recording | The reason, naming a window card or a setting that exists | Always |
| Recording stopping or stopped by a rule (low disk, maximum length) | Recording stopping / Recording stopped | The rule, in words | Always |
| Recovered after a crash | akou recovered a call | "The recording up to the crash is saved" | At the next launch |
| Final pass done or failed | Transcript ready / Final pass failed | Nothing more | Window not focused |
| Hand-off failed (export, hook, webhook) | Hand-off failed | Which stage | Window not focused |
| A share link started by an agent | This call is shared live | "Stop it from the akou window" (the tray too, once DK-T4 adds Stop sharing) | Always |

Rules:

- **No call content.** No transcript text, no speaker names, no call titles, no workspace names. Notifications show on lock screens and in shared screenshots. DK-N4 is the one check for this rule, and every other doc that states it points there.
- **Quiet while the window is in front**, except the rows marked "Always". The window already shows the same thing as a banner.
- **One setting**, `app.notifications`: `all` (default), `errors` (the "Always" rows and the failures), `off` (the "Always" rows only, because an unseen start is a privacy hole).
- **Deduplicated.** The same event for the same call notifies once per minute at most.

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-N1 | `notifyFor` and the rows marked Always: started-not-from-window, start refused, agent-started share | P0 | intent: an agent-started recording is announced; gap: nothing calls `showNotification` | Table test over `notifyFor`. Shell test: `POST /calls` with `by: "agent"` and the window closed produces exactly one notification through the fake. Positive control: the same start from the focused window produces none | has |
| DK-N2 | Capture dead and permission-suspect while the window is not focused | P0 | intent: recording never stops silently | A fake helper emitting `health {state: dead}` with the window closed produces one notification, and a second within a minute produces none | has |
| DK-N3 | Recovered call, final pass done or failed, hand-off failed, stopping or stopped by a rule | P1 | Granola, Wispr Flow post-call notices; REC-02 | One table row per event. A fake final-pass failure notifies with the window closed and stays quiet with it focused | missing |
| DK-N4 | The content scan: no rendered notification contains the call's title, workspace, speaker names or any segment text | P0 | intent: private by default | A test renders every row with a call whose title, names and text are unique markers and greps the output for them. A positive control injects the title and the test fails | has |
| DK-N5 | `app.notifications` with `all`, `errors`, `off` | P1 | per-app notification settings in every competitor | Table test over the three values and every event | missing |
| DK-N6 | Notifications verified per OS: macOS Notification Center, Windows toast, Linux notification daemon | P1 (M3, M4) | ElectroBun behaviour per OS not verified | A shell-gate run per OS shows one notification and records a screenshot under `docs/gates/` | missing |

DK-N1, DK-N2 and DK-N4 ship as one bead: `notifyFor`, its first rows and the scan that guards them.

## 9. Meeting detection

This is open decision 1 in [PRINCIPLES.md](PRINCIPLES.md). Nothing here gets built, and nothing goes into the helper protocol, until it is answered.

If the answer is yes, the shape is fixed now so the decision is about something concrete. It is off by default, with one toggle in onboarding and in Settings. It never records without the click. It inspects no audio: the helper reports which processes hold the microphone, which it can already do on all three OSes (section 3), and a user-editable list of call apps decides whether to ask. A browser only tells us "Chrome is using the microphone", and the prompt says exactly that. The full design (the helper message, the matcher, the end-of-call countdown, detection on the event stream) is written after the yes.

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-D1 | "Record this call?" prompt from the OS's microphone-holder signal, off by default, per-app list, Not now, Never for this app | decision | Granola, Notion, MacWhisper, Minutes, anarlog; ROADMAP "Later"; REC-18 | Written after the yes. It will include a grep test proving the detector reads no audio buffers | missing |

Silence reminders (WINDOW W3.5), a maximum length and a low-disk stop are matrix rows REC-02 and REC-03, and their capture side lands in DESIGN 4.3 as `part.ended` with a reason. None of them starts a recording, so they are not auto-recording. None of them stops one without the countdown in the indicator (DK-F2) and the notification row in section 8, so [PRINCIPLES.md](PRINCIPLES.md) principle 1 holds.

## 10. Start at login

Built: `app.openAtLogin` writes a LaunchAgent, an XDG autostart entry or the `HKCU` Run key, with `AKOU_HEADLESS=1` in the environment. Settings, `akou config set` and `PATCH /config` apply it at once: a save that changes it asks the desktop shell to refresh, and the shell applies a value that differs from the one it last applied. An edit of the config file by hand applies at the next start. First run does not offer it.

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-L1 | Start at login, headless, with tray and hotkey ready; single instance brings the window forward | done | DESIGN 1.4 | Existing tests in `tests/` for `login-item.ts` and the single-instance path | has |
| DK-L2 | Changing `app.openAtLogin` from Settings, `akou config set` or `PATCH /config` writes or removes the login item at once | P0 | gap: only the tray applied it | `PATCH /config {"app.openAtLogin": true}` against a scratch home creates the LaunchAgent file (macOS), the autostart file (Linux) or calls the fake `reg.exe` (Windows); `false` removes exactly that | has (`tests/tray.test.ts`: `PATCH /config` turns the shell's login item on and off, another key leaves it alone) |
| DK-L3 | `app.headless` is file-only or environment-only, not a live checkbox in Settings | P1 | gap: saving it makes the next normal launch start with no window | `GET /config` marks `app.headless` as not API-writable, and `PATCH` refuses it with a message naming `AKOU_HEADLESS` | partial |

Offering "Open akou at login" in onboarding is step 6 of DK-O2. The Flatpak Background portal is in the parking list.

## 11. First run, permissions and the capture test

Today the first run is the window's setup ([WINDOW.md](WINDOW.md) section 10). While the speech models are missing and it was never finished, it takes the main area beside the sidebar, whose readiness row reads "Models missing" with "Set up" and puts an amber dot on Models. It asks what akou is for (calls, dictation or both), then shows only that use's steps, one a screen: where calls go and the first workspace; the permissions that use needs, each with its state and, once refused, a button to its pane; the dictation key, engine and languages; the speech models, one 3 GB download, checksummed and resumable, with its progress on the status push, and Qwen3-ASR with it when dictation runs on Best; and the assistant. Finish turns dictation on when it was chosen and lands on Calls or on the Dictation page; "Run the setup again" in Settings and on the Dictation page reopens it. Record is hidden and disabled with its reason until the download ends, then the models step, shown alone once the setup is finished, goes by itself. Beside it there is a permission-suspect banner with a button that opens the right settings pane. The 3 s capture test that DESIGN 7 lists is not built (`doctor.ts` says so). The costly failure is silent. A call records with the system-audio side empty because a grant was denied or lost after an update, and nobody knows until half the call is missing from the transcript.

This is the one first-run flow; [WINDOW.md](WINDOW.md) section 10 draws it. One screen at a time, each skippable, each reachable again from Settings > Run setup again. Every step writes a normal setting, so setup has no state of its own.

1. **You.** One sentence on what akou does, your name (`user.name`), the interface language (`app.language`), and "Download the speech models (3 GB)" with the size and free space shown. The download runs in the background from here on, so it never blocks the next screens. Until it finishes, Record is disabled with its reason (WINDOW W2.5).
2. **Microphone.** One sentence on why, and one Continue button that makes the helper open the mic, so the OS prompt names akou. Windows gets a button to the microphone privacy page when access is off. Linux skips this step.
3. **The other side of the call** (macOS). The same, for the system-audio tap.
4. **Capture test.** Two meters. "Say something" fills the mic meter. "Play any sound on this computer for 3 s (a video, music)" fills the call meter. akou cannot play the test sound itself, because the call channel excludes akou's own audio by design. Pass shows two ticks. A meter that stays flat names the pane to fix and offers to run the test again.
5. **Answers.** The harnesses found on PATH (Claude Code, Codex), or none, with the other providers named. No key is asked for unless the user picks an API provider. One button connects akou to each harness found, the way [PROGRAMMABILITY.md](PROGRAMMABILITY.md) section 5 defines it (PG-M1).
6. **Hand-off and desktop.** The export folder (optional), the hotkey as keycaps, the Accessibility step on macOS if DK-K1 finds it missing, Open at login (off until chosen), and Check for updates (off until chosen, DK-U1).
7. **"Record this call?" prompts**, off, only if open decision 1 is answered yes.

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-O1 | The 3 s capture test per channel, in the window and as `akou doctor --capture-test`, with a verdict per channel and the pane to fix | P1 | DESIGN 7; intent: recording never loses a side silently | With a fake helper delivering mic frames and zeros on the call side, the test reports `mic: ok, call: silent` and names the macOS pane; with both delivering, both are ok. The CLI exits non-zero on any silent channel (positive control: the zeros fixture) | missing |
| DK-O2 | The onboarding flow above, one permission per screen, one Continue button each, skippable, rerunnable | P1 | Apple HIG onboarding and privacy; Granola troubleshooting | Playwright walks the flow against the fake app to the end, and again skipping every step; skipping leaves login and update check off; Settings > Run setup again reopens it | partial (the setup in the welcome: the use, calls, dictation, models, permissions with their states, the assistant, rerun from Settings and Dictation; not built: your name and language, the capture test, login and updates) |
| DK-O3 | Free-space check before the model download, in the welcome and in `akou models pull` | P1 | gap | With a fake disk reporting less free space than the download, both refuse with "needs X GB, Y GB free" and start nothing | missing |
| DK-O4 | After an app update, the first recording checks the call channel within its first 10 s of output running. If it is silent, the permission banner and notification name the likely cause ("macOS may need the permission again after an update") | P1 | [getting-started.md](../getting-started.md): an ad-hoc build may lose its grants on update | Fake: `app.version` differs from the last recorded one, the call side is zeros while output runs, and the banner text contains the update hint. Same version, no hint | missing |
| DK-O5 | A "Report a problem" item (Help menu, `akou doctor --bundle`) that writes a zip with `doctor --json`, versions and a redacted config, and shows it in the file manager; never call content | P2 | desktop convention | The bundle from a scratch home with one call contains no file from the call folder and no segment text (grep test with a marker). It contains `doctor.json` | missing |

## 12. Updates

Builds are signed with the Developer ID and notarized since 0.6.1, the 0.x releases were prereleases, and 1.0.0 is the first stable one. Each release publishes the feed ElectroBun's updater reads ([CI-CD.md](../CI-CD.md) CI-23), but the app does not call the updater yet. An in-place update from an ad-hoc signed build (0.6.0 and older) may cost the permission grants, which makes silent auto-apply a bad default today.

The design has two steps and one mechanism, ElectroBun's `Updater`, fed by the release feed [CI-CD.md](../CI-CD.md) CI-23 publishes. First a notice. With `app.updateCheck` on, akou calls `Updater.checkForUpdate()` once a day and says that a newer version exists, in the tray (a badge and a menu item), in Settings, and in `akou status`. Clicking opens the release page. "Check for updates…" in the tray and the menu runs the same call whenever someone clicks it, because a click is the user asking. Second, once it is proven on hardware, apply in place through the same `Updater`. Never while a call records or a final pass runs. It applies on "Restart to update" or at the next quit, and DK-O4's post-update check follows.

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-U1 | Update notice through `Updater.checkForUpdate()`: a daily check while `app.updateCheck` is on, off by default and offered in onboarding step 6 and Settings; "Check for updates…" on demand; tray badge and item, Settings row, `akou status --json` field `update` | P1 | Granola, most desktop apps; DESIGN 9; [PRINCIPLES.md](PRINCIPLES.md) principle 10 | Against a fake feed with a higher version and the setting on, the tray shows the item and `status --json` carries it; an equal version shows nothing. With the setting off, a day passes on a fake clock and the fake feed receives no request (positive control: the same run with the setting on records one), while "Check for updates…" still sends one | missing |
| DK-U2 | In-place update through the same `Updater`, gated on no live call and no final pass, applied on restart or quit | P2 | DESIGN 9 | Shell test: an update ready while a fake call records is held until `part.ended`, then offered. Hardware: 0.x to 0.x+1 on the reference Mac applies, and the next recording passes DK-O4 (recorded) | missing |
| DK-U3 | The Windows updater always also links the full installer, because of the patch truncation bug | P2 (M3) | DESIGN 9 | The Windows update item has both actions (unit test on the menu) | missing |
| DK-U4 | Linux: no in-app update; Settings links the latest release, and the package manager installs it | P1 (M4) | DESIGN 9 | The link shows in the window on Linux and never on macOS | has: `tests/ui/settings-page.test.ts` |

A stable and prerelease channel setting is in the parking list.

## 13. The model manager

Today akou has one model bundle: one card, one download of every missing file, progress as a percentage, files checked against SHA-256, resumable, plus `akou models list|pull|import`. We want any number of speech engines, each downloaded and verified by akou when chosen, never a manual install. The engine design itself (which engines, their runtime per OS, fusion, streaming, language id) is not written yet; [PRINCIPLES.md](PRINCIPLES.md) lists it among the docs that lag. This section fixes only what the window, the CLI and the API draw, and they draw whatever the engine registry lists.

**What the registry must give them**, per engine: an id, a display name, its roles (`live`, `final`, `diarize`, `langid`), languages, the platforms it runs on, the files with their sizes and SHA-256, and whether it is the default for a role. Nothing else is needed, and adding an engine changes no UI code.

**Settings > Speech engines** is the model manager. One row per engine:

```
Parakeet TDT v3            live · final     25 languages      2.4 GB   Installed      Used: live, final
<engine B>                 final            en, es            3.1 GB   Download        ─
<diarizer>                 diarize          any               0.1 GB   Downloading 42 % · 18 MB/s · 2 min   Cancel
──────────
On disk 2.5 GB · 180 GB free · Models folder …            Verify all
```

Rules:

- **Choosing an engine that is not installed starts its download.** There is no separate install step.
- **A missing engine never blocks a recording.** Live runs on an installed live engine. The final pass runs with the selected engines that are installed and writes which were skipped and why, and `akou finalize --force` reruns it later.
- **Remove refuses while an engine is selected** and offers to deselect it first.
- **The same rows on every door.** `akou models list --json`, `GET /models` (per engine) and the MCP read tool list the same fields ([CLI.md](CLI.md), [PROGRAMMABILITY.md](PROGRAMMABILITY.md)).

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-E1 | `GET /models` per engine from the registry: state, bytes, total, roles, languages, used-by; the window and `akou models list` draw from it | P1 | intent: any number of engines | A test registry with a fake second engine appears in the window's list, the CLI table and the API without any UI or CLI code change (one test that adds only a registry entry) | partial: `GET /models` lists every catalog model with its kind (`speech`, `speakers`, `helper`), languages, state, bytes and size, and the window's Models page and the server's draw from it ([models-page.ts](../../src/ui/models-page.ts)); `akou models list` still reads the catalog itself, and no row says which role uses it |
| DK-E2 | Per-engine Download, Cancel, Remove, Verify, with speed and time left while downloading; progress on the status push, not a poll | P1 | Buzz, VoiceInk, MacWhisper model libraries; gap: the Models page polls `GET /models` every second | Fake downloader: Cancel stops and keeps the partial file for resume. Remove of a selected engine refuses with the deselect offer. Verify flags a corrupted fake file. Neither the welcome nor the Models page makes a timed request to `/models` while a download runs and the push is live | partial: the window's Models page ([models-page.ts](../../src/ui/models-page.ts), the same page as the server's, SERVER.md SV-U6, WINDOW W11.11) downloads one model with live progress, cancels it (`POST /models/cancel`: the partial file stays and the next download resumes from it, [model-store.test.ts](../../tests/model-store.test.ts)), removes one on a second press (the app's own set and the models the running recognizer holds draw no Remove, and their size's tooltip says why they are kept) and chooses the diarizer; `akou models delete MODEL` does the same from a terminal. Models unused for `server.models_unused_days` (30, 0 for never) are deleted by the hourly sweep in the app too, never the app's own set, one in use or one downloading ([models-desktop.e2e.test.ts](../../tests/models-desktop.e2e.test.ts)). The welcome takes the first-run download's progress from the status push, which the app sends at most once a second while it runs; its one-second `GET /models` poll runs only after the push has been quiet for 3 s (WINDOW W10.6). Missing: Verify, speed and time left, and the Models page still polls `GET /models` once a second while something downloads |
| DK-E3 | Selecting a missing engine in any door starts its download; a final pass with an engine still missing runs with the others and records the skip | P1 | intent: no user setup | `PATCH /config` selecting a missing fake engine moves it to `downloading`. A final pass meanwhile ends `final.done` with `skipped: [{engine, reason: "not installed"}]` | missing |
| DK-E4 | Measured cost per engine on this machine (real-time factor and peak memory from the last runs), shown in the row as information, never as a block | P2 | VoiceInk performance panel; intent: memory and speed are never a veto for an engine the user chose | After two fake final passes with timings, the row shows the median. An engine never run shows "not measured" | partial: each finished final pass (app) or job (server) records its real-time factor in `speed.json` in the models folder, timing the VAD and the decode only (no model load, Worker start or speaker labels, [measured-speed.test.ts](../../tests/measured-speed.test.ts)), and the row shows the median of the last 20 as "Measured here" beside the published speed bar; peak memory is not recorded ([models-desktop.e2e.test.ts](../../tests/models-desktop.e2e.test.ts), [models-on-demand.e2e.test.ts](../../tests/models-on-demand.e2e.test.ts)) |

## 14. Settings: the registry fields and the speech-engine keys

### 14.1 The registry fields

Today `GET /config` sends type, bounds and doc only, so every choice is a free text field. `PATCH /config` answers "takes effect at the next start" for every key, which is false for the tray-applied login item and will be false for most keys below. The registry grows four fields, and every door reads them: the window draws them ([WINDOW.md](WINDOW.md) section 11), the CLI prints them (`config show`, [CLI.md](CLI.md) CLI-35), and the API returns them (PG-A3).

- `values`: a fixed list, or the name of a source (`engines:live`, `engines:final`, `workspaces`), so the window draws a picker and the CLI completes and validates.
- `default`: shown next to the field, with Reset to default.
- `group`, one of: **Recording** (devices, call source, timings), **Speech engines**, **Provider** (provider, harness path, memo, templates, presets), **Export and hooks**, **Sharing**, **Shortcuts** (global hotkeys), **Desktop** (tray, floating indicator, notifications, login, updates), **Appearance** (theme, language, accessibility). File-only keys appear read-only in their group with "Edit config.json…". The vocabulary lives in the Words dialog ([WINDOW.md](WINDOW.md) section 9), not in a group.
- `applies`, one of `now`, `next-call`, `next-final`, `restart`, shown as "now", "next call", "next final pass" and "next app start". `PATCH /config` returns the `applies` of each changed key, and the window says it next to the field.

### 14.2 The speech-engine keys

Their exact names can still move with the engine design. What this section fixes is their shape, how every door draws them, and when each takes effect.

| Key | Type | Values come from | Takes effect |
|---|---|---|---|
| `asr.live` | `auto`, a live model's id, or `nemotron` or `parakeet` (`voxtral` listed as unavailable; the old `upgrade` is read as `nemotron` with `asr.review.model` `qwen`) | the catalog's live models; the Record row's Live panel and the Models page's Live section show each by name | next call |
| `asr.review.model` | `none`, a second-pass model's id, or `qwen` or `parakeet` | the catalog's second-pass models; the Live panel's Second pass slot and the Models page's Second pass section | next call |
| `asr.review.everySeconds` | whole seconds, 30 to 600 (the menus offer 1, 2 and 5 minutes) | fixed | next call |
| `asr.live.engine` | one engine id, used when `asr.live` resolves to `nemotron` | registry entries with role `live` | next call |
| `asr.final.engines` | ordered list of engine ids; the first is the primary | registry entries with role `final` | next final pass |
| `asr.final.fusion` | one method, shown only when two or more final engines are chosen | the engine design's list, for example `off`, a per-word vote among the engines, or per word by the provider | next final pass |
| `asr.language` | `auto` or a language code | the union of the chosen engines' languages | next call |
| `asr.diarizer` | one engine id | registry entries with role `diarize` | next final pass |
| `asr.liveLabels` | `clusters` (live speaker clustering, the default) or `channels` (You and Them only) | fixed; a live diarizer, if the engine design adds one, becomes a third value | next call |
| `asr.parakeet.decoding` | `greedy` (the default) or `beam`; only `beam` takes the decode list, at boost 1.5 | fixed | next app start; the final pass keeps the running recognizer's mode until then |

`asr.liveLabels` replaces the name `asr.liveSpeakers` WINDOW.md used for W4.3.

Live is one engine on purpose, because fusing live would delay the line the user reads. If live fusion is ever wanted, the key becomes a list with a migration.

The final pass runs after every stop without anyone asking, so a fusion method that calls the provider runs unattended. With the harness, it follows the rolling-memo rule in [providers.md](../providers.md): off unless the user turns it on, because it would spend the subscription after every call. The per-word vote needs no provider and has no such limit. providers.md's table gains a row for fusion when the engine design lands.

Each of these keys can be overridden per workspace (a Spanish workspace picks another engine or language), through one mechanism for every overridable key (DK-S6), not one per feature.

In the window, the group reads top to bottom as the questions a person asks: which engine runs live, which engines run after the call and how they are combined, which language, who spoke. Each choice is a list of rows with the install state inline, so choosing and downloading are one action.

### 14.3 New keys this design adds

Every key the ux docs name that the registry lacks, in one list, so the registry PR has a single source. The line that owns each key is where its acceptance lives.

| Key | Values | Default | Applies | Group | Line |
|---|---|---|---|---|---|
| `app.notifications` | `all`, `errors`, `off` | `all` | now | Desktop | DK-N5 |
| `app.updateCheck` | on, off | off | now | Desktop | DK-U1 |
| `app.floatingIndicator` | on, off | on | now | Desktop | DK-F1 |
| `app.showOnAgentStart` | on, off | on | now | Desktop | DK-M9 |
| `app.hideFromCapture` | on, off | on where measured to work | now | Desktop | DK-P3 |
| `app.hotkeyMute` | an accelerator or empty | empty | now | Shortcuts | DK-K6 |
| `app.language` | `system`, `en`, `es` | `system` | now | Appearance | [WINDOW.md](WINDOW.md) section 16 |
| `a11y.announceLines` | all, others, off | per WINDOW W15.4 | now | Appearance | W15.4 |
| `watch.words` | a list of words | empty | now | Provider | PG-S4 |
| `asr.live.engine`, `asr.final.engines`, `asr.final.fusion`, `asr.language`, `asr.diarizer`, `asr.liveLabels` | section 14.2 | the registry's defaults | section 14.2 | Speech engines | DK-S2 |

`window.compactOnRecord` and `window.hideFromCapture` are retired names, replaced by `app.floatingIndicator` and `app.hideFromCapture`. `detect.*` keys wait for open decision 1.

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-S1 | `values`, `default`, `group`, `applies` in the settings registry and in `GET /config`; `PATCH /config` reports `applies` per changed key | P0 | intent: every choice a setting; gap: one "next start" note for every key, including ones that apply at once | Schema test: every key has `group` and `applies`, and a key with a fixed set has `values`. `PATCH` of `app.hotkey` returns `applies: now`, of `asr.threads` returns `restart`. The settings reference doc generated from the registry diffs clean in CI | missing |
| DK-S2 | The engine keys above, validated against the engine registry, with per-workspace overrides through DK-S6. Lands with the engine design PR, not before | P1 | intent: any number of engines, every choice a setting | Setting `asr.final.engines` to an id not in the registry is refused on every door with the list of valid ids. A workspace override is used for a call in that workspace and not for another (fold or config test) | missing |
| DK-S3 | The Speech engines group in the window: live as a single choice, final as an ordered checklist with drag to reorder, fusion shown at two or more, language, diarizer, install state inline | P1 | intent; VS Code grouped settings | Playwright against a fake registry with three engines: choosing two final engines shows the fusion select, reordering changes the saved list, choosing a missing engine shows its progress | missing |
| DK-S4 | Settings grouped by `group`, with search, modified markers, Reset to default, pickers from `values`, and "Edit in config.json" for file-only keys | P1 | VS Code settings editor; audit: 37 flat fields, raw keys, no pickers | Playwright: typing "hotkey" leaves only the matching row; a changed key shows the marker and Reset restores the default; `provider.kind` renders as a picker | partial (flat list) |
| DK-S5 | Secrets from standard input: `akou config set provider.apiKey -`. Owned by [CLI.md](CLI.md) CLI-06; listed here only as the Settings side | P1 | clig.dev; shell history | CLI-06's acceptance | missing |
| DK-S6 | The keys DESIGN 7 and REQUIREMENTS promise and the registry lacks: default workspace, default template, share defaults, `final.speakerThreshold` (REQUIREMENTS F1.30), `capture.tapSilenceSeconds` and `capture.recover` (REQUIREMENTS I0.7); and one per-workspace override mechanism that any key can opt into, used first by the provider (DESIGN 7) | P1 | gap: promised in the docs, absent from `src/main/config/schema.ts` | A test reads every config key named in backticks in `docs/*.md` and `docs/ux/*.md` and fails for any that is not in the registry, retired, or listed as waiting for a decision; a positive control adds a made-up key to a fixture doc and fails. A per-workspace `provider.kind` is used for a call in that workspace and not another | missing |

## 15. Privacy indicators

What tells the person at the machine, and the people on the call, that akou is recording, sharing or visible. Most rows point back to a line above.

| Surface | What it shows | Line |
|---|---|---|
| Tray icon | Recording, paused, shared, degraded, as distinct shapes | DK-T1, DK-T2 |
| Floating indicator | Recording, elapsed time, levels, Stop; no transcript text | DK-F1 |
| Notification | A call started by an agent, the CLI or the hotkey; an agent-started share; never call content | DK-N1, DK-N4 |
| Window header | The shared-live pill with the viewer count (built) | [WINDOW.md](WINDOW.md) |
| The OS | macOS orange microphone dot, Windows microphone icon; akou never tries to hide them | none |

| Id | Feature | P | From | Acceptance | Today |
|---|---|---|---|---|---|
| DK-P1 | The share state in the tray icon and menu (Stop sharing) | P1 | DESIGN 8.3 promises a changed tray icon | Covered by the DK-T2 table with a shared fixture, and DK-T4's Stop sharing item stops the fake share | partial (text title) |
| DK-P2 | The call's `by` is shown wherever the call is: tray menu ("started by an agent"), notification, window header | P1 | intent: agentic and UI recording are equal, and visible | A call started with `by: "agent"` shows the words in the tray menu (unit) and the window header (Playwright) | partial (in the log only) |
| DK-P3 | Hide every akou window from screen capture, `app.hideFromCapture` on by default where the OS honours it. macOS: `NSWindow.sharingType` through the window pointer and `bun:ffi`. Windows: `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`. Linux: the setting says it cannot be guaranteed. Settings shows "measured on this OS version" or "not honoured here". The spike is the first bead; the feature follows only where it passed | P1 | Wispr Flow, Minutes; [PRINCIPLES.md](PRINCIPLES.md) principle 10; WIN-07 | Hard, not impossible: neither call is in ElectroBun 2.0.1. The spike sets both, then a real screen share in Zoom, Meet and Teams on the reference Mac and a Windows 11 machine records whether the window is absent. The result per OS and version is committed under `docs/gates/`, and the default is on only where it passed. If current macOS screen sharing ignores the flag, the setting says so instead of claiming protection | missing |

The content rule for notifications is DK-N4. The start and stop cue is in the parking list.

## 16. Trap candidates

Failures this design found that are not yet in [TRAPS.md](../TRAPS.md). Each becomes a trap entry and a test named after it when its line is built.

- **A hotkey that registers and never fires.** Given macOS without the Accessibility grant, ElectroBun 2.0.1's global monitor registers and receives nothing (2.0.8 uses a Carbon hotkey instead). akou must not treat a successful register as a working hotkey. It must check the grant, in the process the grant applies to, and say so (DK-K1).
- **A setting that says saved and does nothing.** Given a key that applies only at the next start, every door must say so for that key. Given a key that can apply at once, it must (DK-S1, DK-K3, DK-L2).
- **akou cannot test the call channel with its own sound.** Given the call tap excludes akou's own audio by design, a capture test that plays its own tone would always read silent. The test must ask for other audio (DK-O1).
- **The transcript on top of a screen share.** Given the floating indicator stays on top while the user shares their screen, it must carry no transcript text, names or answers (DK-F1).
- **AltGr swallowed by a global hotkey.** Given a Spanish or other AltGr layout, a `Ctrl+Alt` global hotkey can eat a typed character (DK-K4).
- **A URL scheme that never registers.** Given ElectroBun registers `urlSchemes` only for an app in `/Applications`, an install in `~/Applications` gets no `akou://` handler. The API must not hand out a link that opens nothing ([PROGRAMMABILITY.md](PROGRAMMABILITY.md) PG-U1).

## 17. Testing

Everything the shell decides is a pure function or goes through `NativeUi`, so the existing fake unit-tests it: tray menus and icons per state, the notification policy, the hotkey re-register, the quit confirm, the prompt queue. The window-side screens (onboarding, the model manager, the engine settings, the floating indicator page) run in the Playwright suite against the headless app with a fake helper. Some things only a real desktop can show: the icon in a real menu bar, the Accessibility grant, notifications per OS, hiding from a real screen share, an in-place update keeping grants. Each is a recorded hardware check with the date, OS version and akou version under `docs/gates/`, listed in the release checklist. Every check that guards a rule carries a positive control. The jobs are in [CI-CD.md](../CI-CD.md) and the layers in [TESTING.md](../TESTING.md).

## 18. Parking list

Seen, weighed and not scheduled. No acceptance and no bead until someone asks.

| Id | Item | Seen in | Note |
|---|---|---|---|
| DK-T7 | Left-click on the tray icon toggles recording (`app.trayClickRecords`) | Superwhisper | macOS and Windows only; AppIndicator gives no raw click |
| DK-M5 | `app.showInDock`: always, or only while the window is open (macOS) | tray-first apps | `setDockIconVisible` exists |
| DK-L5 | Flatpak autostart through the Background portal | XDG portal | Only if a Flatpak is ever built |
| DK-U5 | Update channel setting, stable or prerelease | Granola beta channel | Only once a stable release exists |
| DK-P5 | An opt-in start and stop cue, `app.recordingCue`, off by default, never used as a test signal | anarlog, Superwhisper, VoiceInk | The mic hears it, so the call hears it |

## P0 list

- **DK-T1** Ship a template tray icon and always set it, including idle.
- **DK-T5** A failed tray or hotkey start says why, instead of writing only a log line.
- **DK-K3** A changed hotkey re-registers at once from every door.
- **DK-M1** Set the application menu with the Edit roles, so copy and paste work in the notepad and ask box.
- **DK-M3** Confirm before quitting while a call records.
- **DK-N1, DK-N2, DK-N4** One `notifyFor` bead: notify when a call starts from anything but the focused window, when a start is refused, when an agent starts a share, and when capture dies with the window closed, with a marker scan proving no call content.
- **DK-L2** `app.openAtLogin` applies at once from every door.
- **DK-S1** `values`, `default`, `group` and `applies` in the settings registry, and `PATCH /config` reporting when each change takes effect.

Moved to P1 because they are design work or depend on a spike: DK-T2 and DK-P1 (the seven-state icon set), DK-K1 (the Accessibility check, after recording which process holds the grant), DK-O1 (the capture test), DK-S2 (engine keys, with the engine design).

## Summary

- The desktop layer is the tray, the hotkeys, the application menu, one floating indicator with no transcript text, informational notifications, first run with a real capture test, an opt-in update notice, and a model manager and engine settings drawn from a registry. It sits on the existing `NativeUi` seam, so almost all of it is unit-tested with fakes.
- ElectroBun shapes the design: notifications have no buttons, so the floating indicator carries every prompt; on 2.0.1 the macOS hotkey needed Accessibility and could fail silently (2.0.8 uses a Carbon hotkey); hiding a window from screen capture is a `bun:ffi` spike; URL schemes work only on macOS and only from `/Applications`; `Updater.checkForUpdate()` covers the update notice, so there is no second mechanism.
- This file owns the floating indicator, the first-run flow, the settings registry fields, the group list, the `applies` values and every new key. WINDOW.md and the matrix point here, and the priorities here win.
- The P0s are eight small fixes where a control does nothing or hides something today: the invisible idle tray, a failed start that says nothing, settings that claim to be saved but wait for a restart, no Edit menu, quitting a live call with one click, and no notification for an agent-started call or dead capture.
- Meeting detection is open decision 1, reduced to one row until it is answered. P3 niceties are in the parking list. The engine list, fusion methods and defaults wait for the engine design, and a provider-based fusion follows the harness rule for unattended work.
