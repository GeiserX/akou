# Changelog

All notable changes to akou. Versions follow [semantic versioning](https://semver.org); the 0.x releases were prereleases, and from 1.0.0 on a release is a full release unless its version has a prerelease part, such as 1.1.0-rc.1.

## Unreleased

- **Move a finished call to another workspace from the command line** with `akou calls move CALL -w WS` (also `-c CALL`, `last`, and `--json`). A call that is still recording cannot move until it ends and akou has finished its final work on it.
- **A move that akou could not finish, because it stopped in the middle, can be finished** by moving the call to that workspace again. Before, akou said the call was already there and kept exporting it to the old one.
- **Calls from an earlier year fit in the sidebar again.** Their date also shows the year, and in a narrow window that pushed the title and the date past the sidebar's edge. The date now takes two lines there.

## 1.11.0 — themes, names from the chips, and notes as one document

You can now choose how akou looks, with twelve themes besides the one that follows your desktop. You name a speaker from the chips under the call's title, and akou offers the people it knows. Your notes read as one document, and you can tick an action when it is done.

On a Mac, the live transcript now keeps up while the screen is locked or off. On Linux tiling desktops such as Hyprland and sway, text is sharp and the recording bar stays small. We used the app on real Hyprland, sway, GNOME and Plasma sessions at 150%, in a virtual machine. We have not tested it yet on a computer with its own screen and graphics card.

This release also records a new reading of the Anthropic and OpenAI terms, with no change since 1.10.0 ([docs/providers.md](docs/providers.md#the-reading-of-2026-12-30)).

### Appearance
- **Choose how akou looks from thirteen choices.** Settings shows each one as a small picture of akou: System, akou Light, akou Dark, Catppuccin Mocha, Catppuccin Latte, Dracula, Nord, Gruvbox Dark, Solarized Light, Tokyo Night, Rosé Pine, GitHub Light and High Contrast. A click changes every open akou window at once. System is the default and follows your desktop's light or dark, on macOS, Windows and Linux. You can also run `akou config set app.theme nord`.
- **Text is easier to read in akou's own light and dark.** Times, hints and placeholders were too pale. They now reach the WCAG AA contrast of 4.5:1, as all text does in every theme.
- **On Linux akou now follows the desktop's own dark switch,** at the start and when it changes. Before, its windows could stay light on a dark desktop.

### Speakers
- **Name a speaker from the chips under the call's title.** Click a chip, or reach it with the keyboard, for the same menu that the chips on the lines open, during the call and after it. The menu stays open, and keeps what you typed, while new lines arrive.
- **The name field offers people.** It lists the names already used in this call and the voices akou knows and, as you type, the words you gave this call. You can still type any name. Someone who already speaks in the call shows as `Ben (c1)`, and picking them merges the two speakers under that name.
- **Clear a wrong name** with **Clear name** in the same menu, or with `akou name --clear c2`. akou also forgets the voice it learned from that speaker in this call. If that voice cannot be removed, akou says so and keeps the name, so you can try again. An older akou that reads the call still shows the old name.
- **`c?` can no longer look like one person to name.** It holds the lines akou could not give to any voice, maybe from several people, and its menu now says so.

### Notes
- **Your notes read as one document.** A `#` note is now a heading with its time, bullets look like bullets and questions have a question mark. Who wrote a note, its time, Edit and Delete show when you point at the note or reach it with the keyboard. Your own notes are in full strength. Each agent's notes have their own line at the left, and the names and counts are above the list.
- **Tick an action when it is done,** in the window, with `akou note --done n0003`, or from your agent. Exports, copied notes and shared calls show it as done. An older akou that reads the call shows the action as open.
- **Show only the actions or only the questions.** Each keeps its heading, and akou says how many notes are hidden.
- **Fold the last answer** with a click on its question, to give the notes more room.
- **Notes are easier to read.** The text of the right column is larger, and two buttons above the notes make it smaller or larger. Answers, times and the note input follow, and the text of a note has the full width.
- **Drag the left edge of the right column to change its width.** The arrow keys work on it too, and a double click brings the default back. akou remembers the text size and the width.

### Linux
- **Sharp text on Hyprland, sway and similar desktops at 125% or 150%.** There akou's windows now open on Wayland itself, not through XWayland. On GNOME and KDE they stay on XWayland, where the text was sharp already. If you set `GDK_BACKEND`, akou follows your list in its order.
- **The recording bar floats on Hyprland and sway.** It took half the screen as a window of its own and moved the meeting aside. This also holds with `GDK_BACKEND=x11`.
- **akou opens in a Wayland session that does not set `WAYLAND_DISPLAY`,** when the desktop listens on the default `wayland-0`.
- **Links open with `gio` where `xdg-open` is missing.** When neither opens it, akou says so and shows the address.

### Fixes
- **The live transcript keeps up while a Mac's screen is locked or off.** macOS slowed akou down about a minute after the screen went dark, so on a busy Mac the lines stopped until you unlocked it. The audio was always whole. akou now asks macOS for full speed from the start of a call until its final transcript is done, and not while it is idle.
- **The recording controls no longer cover each other in a small window.** They take more lines when one is too short, and a long shortcut on the Record button shortens.
- **Splitting off a speaker works after a chain of merges.** With c3 merged into c2 and c2 into c1, splitting off c3 did nothing.
- **A call that "ended unexpectedly" says why it ended and what is safe.** akou stopped during the call, and it kept the audio it had saved. `app.log` has a line about it, and [troubleshooting](docs/troubleshooting.md) says what to do.
- **After Restart, the window shows the recording and Stop at once,** also when the call's events arrive late.
- **`akou watch` shows a new, cleared or merged name at once** on the line being spoken, not only from that speaker's next line.
- **akou warns when the computer has too little memory.** Under 6 GB, the setup says so before it downloads the speech models, the window says **Low memory** in place of **Ready**, and `akou doctor` gives a warning. You can still record.
- **In a container or a service with a memory limit, akou goes by that limit.** It decided by the memory of the whole computer when it picked a model by itself, made room for the final pass and set the memory budget of `fusion`. A model you chose stays as you set it.
- **The recording bar keeps Mute, Stop and its grip on a narrow screen or with large text.** The word in it shortens, and **Open transcript** can become an icon.
- **Open config file in Settings works on Linux without `xdg-open`.** akou then uses `gio`, as it does for links.
- **The notes stay at the newest one after a fast window resize.** Two quick sizes could leave the list higher up, and it then stopped following new notes.

## 1.10.0 — finished calls leave memory, and akou on Arch Linux

akou no longer keeps every finished call in memory until you quit it. On Arch Linux you can now install it from the AUR. The package has been tested in containers, not yet on a real Arch desktop.

Two experimental parts are included and stay off: live words and dictation on the GPU of an Apple silicon Mac, and the speech engine in a process of its own. akou is also more careful on Windows when it stops a program it started. This release also records a new reading of the Anthropic and OpenAI terms, with no change since 1.9.0 ([docs/providers.md](docs/providers.md#the-reading-of-2026-12-25)).

### Linux
- **akou on the AUR for Arch Linux.** Install `akou-bin` on x64 with your AUR helper. It has the same files as the `.deb`, and every full release updates it. Each version is built and used in an Arch container before it goes to the AUR, not on a real Arch desktop ([getting started](docs/getting-started.md#linux)).

### Memory
- **A finished call leaves memory.** akou kept every call it recorded or opened in memory until you quit it. It now keeps the last two and reads an older one from disk when you need it. Over 95 short test calls, the memory akou's own data takes stayed near 18 MB, where it had grown to 33 MB. akou as a whole still grows by about 0.8 MB with each short call, and the cause of that is not known yet.

### Experimental
- **Live words and dictation on the GPU of an Apple silicon Mac.** Set `asr.live.gpu` to `true` and the multilingual Nemotron runs on the GPU, which leaves the processor free for your other apps. It is off by default, and akou then downloads and starts nothing for it. On a busy M4 Mac mini, half of the live words appeared within 0.50 s, against 0.62 to 0.71 s on the processor. The text of a 5 s dictation was ready about 0.05 s after the key was released, against 0.34 s. Accuracy is about the same: 10.07 % of the English words were wrong, against 9.90 %, and 6.29 % of the Spanish ones on both. It has not been measured on a quiet Mac or on a long call yet, nor beside a Qwen review.
- **If the GPU engine does not start, stops or falls more than 2 seconds behind, the processor takes over.** In tests on a busy Mac, the GPU engine sometimes did not start in time. The processor's model loads only then, so on a busy Mac the live words pause for 6 to 17 s and then catch up. The recording never stops. Keep the processor's Nemotron downloaded for this.
- **To try it,** run `akou models pull nemo-speech-v0.4.0-darwin-arm64-metal` and `akou models pull nemotron-3.5-gguf` (about 750 MB together), then `akou config set asr.live.gpu true`, and restart akou ([configuration](docs/configuration.md)).

### Models
- **akou refuses to download a model that cannot run on this computer,** and says why.

### Fixes
- **A call you start again while it is being moved or trashed is no longer lost from view.** In a very short window, akou could go on recording into a call it no longer listed, or fail with a file error. It now looks the call up again first.
- **On Windows, akou takes more care when it stops a program it started.** When a hook, an AI helper or a speech engine had already ended, akou could still try to stop it by its old id, which Windows may have given to another program. It now checks first. If the command that stops an AI helper hangs, akou ends it and tries again.
- **Switching voice recognition off now also stops a voiceprint that is about to be saved.** akou could still write one if you switched it off while it was reading the call.

### Behind the scenes
- **The speech engine can run in a process of its own,** so that a crash costs one job and not the app. If it crashes during a call, the recording goes on, and a new engine picks up the live words from the last seconds of audio. The live text can miss a phrase then, which the final pass can still find in the recording. When such a process is stopped, akou removes the files it left, also when Windows holds them a little longer. It is an internal switch and off ([DESIGN](docs/DESIGN.md)).

## 1.9.0 — a Linux app, and less memory during a call

akou now has a Linux app. Download the `.deb` on Ubuntu 24.04 or newer and Debian 13, or the `.rpm` on Fedora, and open it. You get the window, both sides of the call, the live transcript and the final transcript. Dictation stays macOS only. The Linux app has been tested in containers of those systems, not yet on a real desktop.

On every system, akou needs less memory during a call and for its final transcript, and shows live words sooner. On a Mac, dictated text also arrives sooner. This release also records a new reading of the Anthropic and OpenAI terms. Both added a ban on developing attacks on cryptography, which does not touch akou ([docs/providers.md](docs/providers.md#the-reading-of-2026-12-23)).

### Linux
- **A `.deb` and an `.rpm`, each for x64 and arm64.** Both have the app, the menu entry and the `akou` command. The package manager installs what the app needs. Before a release goes out, the x64 `.deb` is installed in clean Ubuntu 24.04, Ubuntu 26.04 and Debian 13 containers and the x64 `.rpm` in a Fedora one. The arm64 files are tried in Ubuntu 24.04 and Fedora. In each, akou records a call, transcribes it and quits ([getting started](docs/getting-started.md#linux)).
- **`akou start` and `akou open` start the installed app** when it is closed, as on macOS.
- **akou no longer shows a hotkey that cannot work.** On Wayland an app cannot listen for a shortcut the way akou does. Settings now says so, and gives a command for a keyboard shortcut of your desktop. `akou status --json` has the reason in `hotkeyBlocked`.
- **Quit akou in Settings.** GNOME shows no tray icon by default, so the window can now quit akou. **New versions**, beside it, opens the latest release. The Linux app does not update itself.

### Memory
- **A call loads only the speech models it uses.** A call with live words from Nemotron also loaded Parakeet, about 2 GB, even when nothing decoded on it. The live speaker labels now give their memory back when the call ends, not five minutes later.
- **Room for the final transcript on a 16 GB computer.** With 16 GB of memory or less, akou lets go of the live speech models before a call's final transcript starts, and loads dictation's again when it is done. A computer with more memory does the same only when both would hold Parakeet. It never happens while you dictate or another call records. A dictation started while a final transcript is being written loads its model first, which can take a few seconds.

### Faster
- **The words being spoken show as soon as akou has them.** The window and the browser page looked for new words four times a second. Now they get each change when it happens. A window that falls behind gets only the newest words.
- **Dictated text arrives about a tenth of a second sooner.** akou no longer waits a fixed 100 ms after you let go of the key. The recorder says how much audio it sent, and akou starts writing once it has all of it.
- **akou starts without waiting for the macOS Keychain.** Your API keys are read in the background. A Keychain that waits for a password no longer holds up the window or a recording. You can cancel a question at once while its key is still being read. With `asr.cloud.route` set to `api`, a cloud upload with no key is still refused before akou accepts it.
- **`akou` commands start in less than half the time.** Each command now loads only its own code.
- **A long call opens faster in the window**, which gets the call's history in batches.

### Fixes
- **Quit stops only the call you agreed to stop.** The tray, the menu and `Cmd+Q` asked about the call that was recording, then stopped whatever was recording by then. A call that started after the question is now asked about too. If a recording is still starting and does not settle, akou does not quit and says why.
- **A second Quit no longer cuts the first one short.** Pressing `Cmd+Q` again while akou was stopping a call could end the app before the call was closed properly. akou now finishes first, then quits.
- **A cancelled dictation no longer leaks into the next one.** Audio that arrived late from a dictation you cancelled could be added to the start of the next one.
- **An API key you clear stays cleared.** If macOS had refused to let akou read the key at start, clearing it in Settings did not remove it from the Keychain, and it came back at a later start.
- **The draft box for dictation is made when you first need it.** If it cannot open, akou says so, and your words stay in the dictation history.

## 1.8.3 — optional cloud transcription and dictation

You can now transcribe files and dictate with a cloud model when you opt in. The new `cloud` preset uses `gpt-6.3-astra` through your own Codex sign-in by default, or an OpenAI-compatible API key. The Codex sign-in route works only in the desktop app, while server mode requires an API key. You can enable or disable tone notes per job with `--annotate` or `--plain`, use cloud dictation, and check status in Settings → Cloud transcription. If the cloud route is unavailable, akou falls back to local transcription by default. This release also fixes idle note timing and updates dependencies.

### Transcription and dictation
- **Optional `cloud` transcription preset.** The `cloud` preset sends audio to `gpt-6.3-astra` through your own Codex sign-in by default, or to an OpenAI-compatible endpoint configured with `asr.cloud.url`, `asr.cloud.model`, and `asr.cloud.apiKey`. It stays off by default and `auto` never picks it. You invoke it with `akou transcribe --preset cloud` or `akou_transcribe` with `preset: "cloud"`. Each segment runs in a fresh ephemeral Codex thread, so nothing enters your Codex history. If the cloud route fails or Codex is signed out, akou falls back to local transcription and records a warning unless `asr.cloud.fallback` is `error`. On macOS, akou stores the API key in the Keychain ([DESIGN](docs/DESIGN.md) section 3.6).
- **Desktop Codex sign-in vs server API key.** The Codex sign-in route works only in the desktop app. Server mode requires `asr.cloud.route` set to `api` with an API key. `asr.cloud.effort` controls the reasoning effort (default `low`).
- **Per-job tone annotations.** Pass `--annotate` or `--plain` to `akou transcribe`, `annotate` to `akou_transcribe`, or `annotate` to `POST /v1/jobs` to override `asr.cloud.annotate` for a single job. Tone notes mark delivery cues such as `[laughs]` or `[hesitant]`.
- **Cloud dictation and Settings card.** Run `akou dictate note.wav --engine cloud` for one clip, or set `dictation.engine` to `cloud` in Settings or the config file. Audio stays local until you release the key, then sends as one request. On error, dictation falls back to `fast` and reports the fallback in the pill unless `asr.cloud.fallback` is `error`. The **Settings → Cloud transcription** card shows where audio goes, reports Codex sign-in status, and includes a Test button (`GET /v1/cloud`, `POST /v1/cloud/test`).

### Window
- **Idle notes now record the time they are sent.** Previously, the Notes panel timed every note at its first keystroke, so a draft left open for several minutes appeared in the past. A note left untouched for more than a minute now takes the timestamp of the next keystroke or Enter, along with the current transcript position. Notes also re-time if the system clock moves back past the draft's start. Notes typed without a long pause keep their first-keystroke timestamp.

### Behind the scenes
- **Windows capture teardown.** The native capture helper keeps WASAPI COM teardown on the initializing thread.
- **NOTICE check for Rust bumps.** `NOTICE` now lists linked native crates by name only, so Dependabot crate bumps pass CI without manual edits while missing crates still fail (#590).
- **Dependency and tooling updates.** Updated Bun packages (#586, #596) and Biome formatting, bumped `wasapi` to 0.28.0 and `rubato` to 5.1.1 (#597) in `native/akou-capture`, bumped `serde_json` to 1.0.157 (#585) in `native/akou-diarize`, updated `zensical` to 0.1.6 (#595) and `LABSN/sound-ci-helpers`, and added docs site Umami analytics (#575) and companion tool links (#584).

## 1.8.2 — a server on its GPU says so after a slow start

A server that runs Qwen on its GPU now reports it as verified even when its first start is slow. At start akou asks the llama-server build which devices it can open, and it stopped that check after 15 s. A Mac mini run by launchd took 21 s for the first Metal start, so `GET /v1/server` said `verified: false` after every restart, although Qwen ran on Metal. The check now gets 30 s a try and a second try, and runs behind the API, so a server still starts at once. This release also records a new reading of the Anthropic and OpenAI terms, in which nothing changed ([docs/providers.md](docs/providers.md#the-reading-of-2026-12-04)). The 8-hour soak did not run for this release: it exercises the call-recording helper on a Mac, and the only change to that helper is in its Windows build.

### Server
- **A server that runs on its GPU now says so after a slow start.** At start akou asks the llama-server build which devices it can open, and stopped the check after 15 s. On a Mac mini run by launchd, the first Metal start in a new job took 21 s, while the same check from a shell took 0.1 s. So `GET /v1/server` said `verified: false` after every restart, although Qwen ran on Metal. The check now gets 30 s a try, and a second try when the first gives no answer or fails. It runs behind the API, so a server still starts at once ([TRAPS](docs/TRAPS.md) GPU-1).

### Behind the scenes
- The real-model speaker test for live calls passes again. Since 2026-10-09 a live call line is written as `c?` and its speaker follows as a separate label, but the test read the speaker from the line alone, so it failed on every run; CI does not run it, so nobody saw. It now applies each label to its line, feeds the audio in real time as a call does, and fails by name if the helper's last decisions do not come ([TRAPS](docs/TRAPS.md) DZ-2). The app was not affected.
- The call-recording helper's Windows build moves to the `windows` crate 0.101.0 (#578), with NOTICE in step. Its Mac and Linux builds do not use that crate.

## 1.8.1 — a busy server keeps the speaker labels

A file job on a busy server now keeps its speaker labels. On a loaded machine the speaker helper could spend most of its 30 s just loading its model, so the job came back with the text and no labels. The 30 s now start once the model is loaded. We also checked the live speaker labels in a call: they work as before, and only a local test was out of date; its fix ships no code, so it is not in this release. This release also records a new reading of the Anthropic and OpenAI terms, in which nothing changed ([docs/providers.md](docs/providers.md#the-reading-of-2026-12-03)). The 8-hour soak did not run for this release: it exercises the call-recording helper, and nothing in this release touches it.

### Server
- **A file job on a busy server keeps its speaker labels.** akou gave the speaker helper 30 s from its start, and on a busy machine loading the model alone could take most of that. On a Mac mini under load the helper took up to 25.6 s to load and then under 4 s to answer, so jobs came back with the text and no labels: "akou-diarize gave no answer within 30000 ms". The 30 s now count from when the model is loaded, and the load has its own limit of 300 s, so a helper that hangs while loading still fails. A call's final pass still gives the helper at most half its budget, load included ([TRAPS](docs/TRAPS.md)).

### Behind the scenes
- **`ci-ok`, the one required check, now fails unless every leg passed or was skipped on purpose.** It used to fail only on a failed or cancelled leg. On 2026-12-02 the macOS check never got a runner and reported `abandoned`, and `ci-ok` still passed, so a tag could have shipped without that check. Any result other than success or skipped now turns it red, a new one included.
- The short soak test no longer fails on a slow runner. It asked for more than 30 s of audio from a 3 s window, but the helper's start-up sits inside that window and a loaded macOS runner got 29.62 s. It now checks that audio arrived faster than real time from the first packet.

## 1.8.0 — akou knows the voices you name, in later calls too

When you name a speaker in a call, akou now keeps that voice and can name the same person by voice in later calls. The voiceprints stay in one local file, `voices.yaml`, and are never sent. A name found by voice shows as not confirmed until you confirm it, and a name you type always wins. You can list, rename and forget voices in Settings, the CLI, the API and MCP, and turn the feature off in Settings. An exported call log no longer carries voice embeddings. Dictation on a Mac now pastes straight into Chromium and Electron apps, such as Slack or a browser, instead of sending each dictation to the draft box, and the draft box always closes. The helper also never reads back another window's text after a dictation, and on Windows it no longer loses what you had copied when another program holds the clipboard (#525). akou moves to ElectroBun 2.0.8: the window fills again after a move between displays, a double-click on the Mac title bar does what System Settings says, and the Mac hotkey needs no Accessibility grant.

### Speakers
- **Settings has a Speakers section, with "Recognise voices across calls" (`voices.enabled`, on by default).** It is the switch for the local voices file, `voices.yaml` in the config folder: a voiceprint per call speaker you name, at most 8 per person and 150 people, written at mode 0600 and never sent. An exemplar older than 3 years is dropped, and forgetting a voice leaves no copy of it behind, not even from a write cut short. Only the window or the config file sets the switch; the API, an `ak_` key and server mode cannot.
- **akou can name the voices it knows in later calls, and learns only from names people give.** Naming a call speaker in the window, its ask box or the CLI saves that voice in `voices.yaml`. In a later call, a voice akou knows well is named by voice. akou offers no guesses yet, since the measurement gave no level for an offer. A name you type always wins and teaches akou the voice. It also takes that name off any other speaker that showed it by voice. Names from an MCP agent, from an `ak_` key or from an import teach nothing ([TRAPS](docs/TRAPS.md) VO-5). A name is withdrawn when the voice moves away from it. Merging a named speaker into another drops the merged speaker's voiceprint. Deleting a call for good drops what it taught, in every mode, even when `voices.yaml` could not be read at that moment. The trash keeps it (VO-4). Server mode never learns or names a voice (VO-8).
- **List, rename and forget the voices akou knows, and refuse a name it found by voice, from the CLI, the API and MCP.** `akou voices` lists each person with the calls that taught their voice, the seconds of speech and when akou last heard them. `akou voices rename OLD NEW` renames a person, `akou voices forget NAME [--call ID]` forgets a person or what one call taught about them, `akou voices forget --call ID` forgets what one call taught about anyone (`ID` is a call id, `live` or `last`), and `akou voices forget --all` deletes `voices.yaml`. A forget or a rename holds: a name given before it never teaches the old voice back, in any call, after a merge or an unmerge, and after akou restarts. akou keeps a note of each forget and rename beside `voices.yaml` (names and times, never a voiceprint) while a call older than it is kept; a clock that jumps does not undo it, and a forget early in a call, before akou learned the voice, holds too. `akou voices refuse c2` takes a name found by voice off a speaker, and akou does not offer it for that speaker again in the call; confirming it is naming the speaker with it. The API has the same as `GET /voices`, `POST /voices/rename`, `POST /voices/forget` and `POST /calls/{id}/speakers/refuse`, and MCP has `akou_voices_list`, `akou_voice_forget` and `akou_voice_refuse`. Only the window and the app's own token reach them: an `ak_` key gets 403 `local_only`. With `voices.enabled` off, listing and forgetting still work, and rename and refuse answer 409 `voices_off`. No voices answer and no call roster carries a voiceprint or a score: the roster's `voice` is the name and its status. `akou show`, `tail` and `watch` print a name found by voice as `Ben (voice)` and an offer as `Speaker 2 (Ben?)`, and the agent's pack marks it `(recognised by voice, unconfirmed)`. The akou skill now names a speaker the user identifies with `akou name c2 Ben`, which teaches the voice; `akou_name_speaker` says it does not.
- **The window shows names found by voice as not confirmed, and you can confirm, refuse or forget them there.** A name akou found by voice reads dashed with a voice mark, in the transcript, the People strip and the share page, and a screen reader hears "Ben, recognised by voice, not confirmed". When akou offers one, an offer keeps `c2?` with a muted "Ben?" in the window only: the share page never shows an offer. The speaker's popover says "Sounds like Ben": "Yes, it is Ben" names the speaker Ben, and "Not Ben" refuses the name. A name an MCP agent gave has "Remember this voice", which names the speaker again as you, so akou keeps the voice. Settings has a Voices list under Speakers, with each person's calls, seconds of speech and when akou last heard them, and Rename, Forget, Forget this call and Forget all voices, each forget after one more press. With "Recognise voices across calls" off, the list says akou is not learning or naming voices, and still lists and forgets. A copied line, an answer's citations, the words to review and the "What did Ben say?" question in the ask menu mark the name the same way, `Ben (voice)`. No notification ever carries a name found by voice ([TRAPS](docs/TRAPS.md) VO-9).

### Privacy
- **An exported call log no longer carries voice embeddings.** The copy of `events.jsonl` in the export folder dropped nothing, so it held every `speaker.centroid` event, each a speaker's voice embedding. The export now leaves those lines out and keeps every other line as it was. An `ak_` key no longer reads them from `GET /calls/{id}/events` or `GET /calls/{id}/stream` either; the app itself still does ([TRAPS](docs/TRAPS.md) VO-6). A call exported by an earlier version keeps the embeddings in its exported `events.jsonl` until it is exported again: `akou export CALL` or `POST /calls/{id}/export` rewrites that log without them.

### Dictation
- **On a Mac, a dictation into a Chromium or Electron app goes straight in, not to the draft box.** These apps (Slack, a browser, T3) keep their accessibility tree asleep, so akou cannot tell what kind of field has the keyboard, and the focus guard sent every such dictation to the draft box. akou now pastes into such a field when the app and window are still the ones you started in. If the app never reads the pasted text within 8 s, the dictation still opens in the draft box, so nothing is lost. akou cannot be sure the text reached an editor there, so it never presses the send key after such a paste; press Enter yourself. A typed insert, and Windows, where akou cannot then rule out a password field, still go to the draft box.
- **The draft box always closes.** After the focus guard sent a dictation to the draft box and Insert was refused, the box could not be closed: Discard and Escape did nothing, and the app had to be quit. On macOS the first click on a box shown without the keyboard was lost, so every button took two clicks after each reopen; Escape worked only with the cursor in the text; and Discard did nothing once the box had sent an answer. Now the first click on any button acts, even when akou is not the active app, Escape discards wherever the keyboard is in the box (it closes the other readings first), and Discard always clears the box and hides it. An insert that was not done lets the box answer again, and a draft you discarded while its insert ran stays closed ([TRAPS](docs/TRAPS.md) T4.48).
- **On macOS, a click on any akou window acts on the first click**, also when akou is not the active app, as in Chromium apps.

### Desktop
- **On a Mac, the window always fills after it moves between displays.** ElectroBun 2.0.1 could leave the page at its old size in a bigger window, with grey around it, after a move to a display with another scale. akou moves to ElectroBun 2.0.8, which fits the page again on a display or scale change (electrobun#575). akou keeps its own check as a backstop: if the page still does not fill the window, it nudges the window a point wider and back. On 2.0.8 that nudge should not be needed, and the log says when it runs.
- **A double-click on the Mac window's top strip does what System Settings says.** ElectroBun 2.0.8 runs the title bar double-click itself, so akou no longer zooms the window on its own, which would undo the zoom. Zoom, Fill, Minimize and "Do Nothing" now all work as in other apps.
- **A double-click on the indicator, the dictation pill or the draft box does nothing.** With ElectroBun 2.0.8 the same system action would reach these small floating windows too, so akou makes them neither zoomable nor minimizable: a double-click there cannot fill the screen with the window or send it to the Dock.
- **The Mac hotkey needs no Accessibility grant.** ElectroBun 2.0.8 registers it as a system hotkey. It now also works while akou is in front, and the app in front no longer gets the key. If another app already holds the same keys, akou's log says the hotkey is taken.
- **Notifications still stay quiet while akou is in front.** ElectroBun 2.0.8 shows banners for the app in front by default; akou turns that off, as before.

### Known limitations
- **Two similar voices can become one speaker.** Nemotron's diarizer, the default, often returns two voices in the same range as one speaker, most often two female voices. akou then shows them under one name, and a voiceprint learned from that speaker holds both voices.
- **The speaker model was trained mostly on English.** TitaNet-small learned mostly from English speech, so akou may tell voices apart less well in other languages.
- **A name by voice comes once akou has heard enough.** akou first compares a speaker after about 20 s of their speech, or at the next five-minute write if that comes first, then every five minutes and at each part end, and at the end of the call at the latest. A speaker with under 10 s of speech in the call is never named by voice.
- **File jobs are not named by voice.** Only calls recorded in the app are matched; `akou transcribe` and the server's file jobs are not.
- **A voice heard from across the room is rarely named.** We measured on public meeting recordings, learning each voice from a headset and matching it on a microphone across the table. At the shipped threshold akou named almost no one there, and named no one wrongly.

## 1.7.6 — the mark in the Mac menu bar is as large as its neighbours

On a Mac, the akou mark in the menu bar was 10 pt tall, while the icons around it are about 14 pt. It is now 14 pt, with a slightly heavier stroke, and every straight edge still lands on a whole pixel, so it stays sharp on a Retina display. The item is still 32 pt wide. Windows, Linux and the recording icon are unchanged. This release also records a new reading of the Anthropic and OpenAI terms ([docs/providers.md](docs/providers.md#the-reading-of-2026-11-05)). The 8-hour soak did not run for this release: it exercises the call-recording helper, and nothing in this release touches it.

### Tray and menu bar
- **The macOS menu bar mark is 14 pt tall, not 10 pt** (#511). The idle icon drew the brand mark, which fills 20 of its 32 units. The menu bar icon now draws the same mark on its own grid, 28 of 32 px, with the ring and the stem on whole pixels.

## 1.7.5 — the menu bar item on a Mac is no wider than its neighbours

On a Mac, akou's item in the menu bar was 48 pt wide, with blank space beside the mark, while the items around it are 24 to 40 pt. It is now 32 pt, and the mark stays sharp on a Retina display. Windows and Linux are unchanged. This release also records a new reading of the Anthropic and OpenAI terms, in which nothing changed ([docs/providers.md](docs/providers.md#the-reading-of-2026-11-02)). The 8-hour soak did not run for this release: it exercises the call-recording helper, and nothing in this release touches it.

### Tray and menu bar
- **The macOS menu bar item is 32 pt wide, not 48 pt** (#508). The tray library sizes the item for the icon as the file loads, then shrinks the icon to 16 pt, and the item keeps the first width. Our 32 px icon file gave no resolution, so it loaded at 32 pt. Both macOS icons now say 144 dpi, so they load at 16 pt from the start.

### Behind the scenes
- The nightly's remote-dictation stage now starts each test dictation where a speech clip starts, not inside a word; remote dictation did not regress with sherpa-onnx 2.0.1 (#507).
- The soak now says when its worst tick was late and how much CPU akou used then (#506).

## 1.7.4 — a microphone that is slow to wake no longer swallows a dictation

On a Mac, a USB microphone waking from idle can take more than 3 seconds to open. akou gave up on it after 3 seconds and threw the stream away just before it arrived. The dictation key then seemed to do nothing, and nothing said why: the reason went only to `app.log`. Now akou keeps waiting for as long as the key is held or the dictation is latched on, and dictates from the moment the microphone opens. When it never opens, the dictation bar says "The microphone didn't open". A microphone that opens straight away works as before. Windows and Linux had the same 3-second limit in dictation and get the same fix. Recording a call is unchanged: it already waited longer and said when a device failed ([TRAPS](docs/TRAPS.md) T4.39). The 8-hour soak did not run for this release: it runs the call-recording helper from a file and opens no device, and this release changes only how dictation opens a device.

## 1.7.3 — a new terms reading, and nothing else

This release changes nothing in the app, the command line or the server. It exists to record a new reading of the Anthropic and OpenAI terms, which a stable release needs ([docs/providers.md](docs/providers.md#the-reading-of-2026-11-01)). Nothing in those terms changed since the reading of 30 October, so the Claude Code and Codex harnesses keep working as before. The 8-hour soak did not run for this release: it exercises the call-recording helper, and nothing in this release touches it.

## 1.7.2 — clicks in the window land every time, and a call in the sidebar has its own menu

In the akou window on a Mac, about 1 click in 10 on Back to live, Stop, Mute, Pause, the call's title or the words-to-review pill did nothing. The window rewrote those labels every second, and WebKit, the engine the window runs in, drops a click when the page replaces the text under the pointer during the press. The player bar also showed the wrong length for a saved call. And a right-click on a call in the sidebar opened the browser's own menu, while nothing in the window could delete a call. All of that is fixed, and starting a call no longer freezes the app on a slow disk. The 8-hour soak did not run for this release: it exercises the call-recording helper, and nothing in this release touches it.

### Window
- **Clicks on controls that update are no longer lost** (#500). Back to live, Stop, Mute, Pause, the call title, the words-to-review pill, the Record key and the banner's button now change their text only when the words change, so a press held across the once-a-second refresh still clicks.
- **The player bar shows the call's real length on a Mac** (#499). WebKit guessed the length from the Opus file and got it wrong, 3.18 s for a 2.75 s clip, so the end time, the scrubber and the note marks were off. The bar now takes the length from the call's log.
- **A double-click on a word during a call opens Fix** (#498). Lines that redraw while a call records keep their text, so a double-click, a selection or a copy is no longer lost to the redraw.
- **Copying transcript lines gives clean text** (#495). A selection of lines copies as one "time text" line per row, without the Play and Fix buttons or the speaker chips.
- **Calls in the sidebar have a menu** (#493). Right-click a call, or press Shift+F10 or the Menu key, for Rename…, Move to workspace… and Move to Trash, which you can undo for 10 s. The call that is recording cannot be moved or trashed. The sidebar no longer shows the browser's menu or lets you select its text; the search field keeps both.
- The "Questions go to <agent>…" line under the ask box stays on one line (#494).

### Calls
- **Starting a call no longer freezes the app on a slow disk** (#492). Creating the call's folder and log ran on the app's main loop and could hold it for up to 2.5 s. It now runs off that loop, so the window and the API keep answering while the call starts.

## 1.7.1 — Parakeet hears quiet speech

akou now runs on sherpa-onnx 2.0.1, the speech library under every model it uses. The live transcript, the voice detector, the speaker labels and diarization give the same output as before, byte for byte. The final pass with Parakeet hears quiet speech better: a clip played at -60 dB, which used to come back empty, is now transcribed in full. On normal speech, 1 word in 2451 came out different in our tests. The 8-hour soak did not run for this release: it exercises the call-recording helper, and nothing in this release touches it.

### Transcription
- **Quiet speech is no longer lost in the final pass** (#486). Parakeet in sherpa-onnx 2.0 handles very quiet audio the way NeMo, its original toolkit, does, so faint but real speech decodes instead of coming back empty.
- **Faint noise still never reaches Parakeet** (#486). The same change makes Parakeet guess words from faint noise when nothing filters it first. akou always puts the voice detector in front, and a new test runs white and pink noise at -40 and -50 dBFS through every preset to check that no engine is ever asked to transcribe it.

## 1.7.0 — one akou window at a time during a call, and a call an agent starts shows akou where you are

During a recording the floating bar showed even with the akou window open on screen, so two windows said the same thing. And when an agent started a call, nothing came to the front: you only knew it was recording if you looked at the menu bar. Now the floating bar shows only while the window is closed or minimized, and a call an agent starts brings the window forward on the desktop you are on, without taking the keyboard from the app you are typing in. Whether a real Mac brings the window to the current Space this way, minimized or not, is not checked yet: it is an item on the release checklist, and the tests cover only the calls akou makes, not what macOS does with them. The 8-hour soak did not run for this release: it exercises the call-recording helper, and nothing in this release touches it.

### Window
- **One window at a time during a call** (#481). The floating bar shows only while the akou window is closed or minimized, whether or not the open window has the focus. Minimizing the window brings the bar back; restoring or reopening the window hides it again.
- **A call an agent starts shows akou where you are** (#481). A start from `akou start`, the MCP `akou_start` tool or `POST /calls` opens the window on that call, above the app you are using, on the current desktop, without moving you to another one and without taking the keyboard. A start from the window, the menu bar's Record or the shortcut leaves the window as it is, and so does `akou start --attach`. Over a meeting app in full screen the window stays on its own desktop. On Windows the window manager may keep the app in front above akou, and on Linux a minimized window stays minimized.
- New setting `app.showOnAgentStart`, on by default, in Settings > Calls (**Show akou when an agent starts a call**).

## 1.6.0 — the recording icon is visible on any menu bar, and the tray says what is recording

On macOS the recording icon in the menu bar was a mid-grey mark with a red dot, and on a translucent dark bar the grey all but vanished, so you could not tell a call was recording. The tray menu did not help: it never said which call was recording or for how long, and it had no way to pause or to ask about the call. Now the recording icon has its own shape, the menu names the call and controls it, and the menu bar shows how long the call has run. The 8-hour soak did not run for this release: it exercises the call-recording helper, and nothing in this release touches it.

### Tray and menu bar
- **The recording icon shows on any menu bar** (#479). On macOS it is now a template image, so the menu bar inks it for dark, light and translucent bars and with the menu open. It differs from idle by its shape, a filled disc with the akou mark cut out, not by a colour. Windows and Linux keep the mark with a red dot.
- **The menu bar shows how long the call has run** (#479). On macOS a recording call shows its elapsed time beside the icon as `h:mm` (`0:23`), counted from the call's first part, so an app restarted mid-call shows the call's own time. It moves once a minute. A paused call still shows `❚❚`, and a dictation or a share still takes the place. Windows and most Linux panels show no text beside a tray icon, so there the menu carries the time.
- **The menu names the call and controls it** (#479). While a call records, the menu starts with its title, workspace and elapsed minutes (`Weekly sync · work · 23 min`), warns when the microphone or the system audio records nothing, and has Pause or Resume, Stop recording and **Ask about this call…**, which opens the window on the call with the ask box ready.
- **Open at login moved to Settings only** (#479). The tray no longer has it. Changing `app.openAtLogin` from Settings, `akou config set` or `PATCH /config` now writes or removes the login item at once; before, only the tray applied it.

### Status
- `GET /status` and `akou_status` carry `live.startedAt`, when the call's first part started, and `live.lost`, the capture sides that record nothing now (#479).

## 1.5.0 — the agent following a call answers the ask box, and a failed ask hands your agent the question

A question typed in the ask box only ever went to akou's own provider, a second agent run on the same subscription. When that provider was out of quota or set to none, the box answered with excerpts, even with an agent already following the call. Now the question goes to that agent first, and akou's provider is the fallback. When neither answers, "Copy context for my agent" used to copy the whole context pack, without the question and with akou's notes to an agent that read as the user's ask; it now hands over the question word for word and where to find the call. A new `command` provider runs a program of your own. And a server's queue ETA now counts the long file running now, so a client stops picking a busy box. The 8-hour soak did not run for this release: it exercises the call-recording helper, and nothing in this release touches it.

### Ask
- **The agent following a call answers the ask box** (#477). An agent watching `akou events -f --type ask --client NAME` counts as listening while its long poll is open and for 35 s after; `GET /calls/{id}` and `akou_status` show `listening`. A question you type waits up to `ask.agentWaitSeconds` (0 to 300, default 30) for that agent, and the window says who it was sent to. With no agent listening, or none answering in time, akou's provider runs as before, and a failure line names both routes. If the agent answers while the provider runs, the run stops. A question an agent asks itself goes straight to the provider.
- **Three ways to answer** (#477): `POST /calls/{id}/asks/{ask}/answer`, the `akou_answer` MCP tool and `akou answer ASK "TEXT"` (`-` reads stdin). The answer is labelled with the agent that gave it, citations are matched to the call's lines, and a second answer from the same agent gets 409 `already_answered`. An answer that arrives later is added under the first, never in its place. A harness that cannot be woken can read `live.unanswered` in `akou_status`.
- **With an agent listening, the box asks even with no provider set** (#477).
- **A `command` provider** (#477). `provider.kind` `command` runs your own program (`provider.command`, an argument list run with no shell) with the prompt on standard input; its standard output is the answer. It is set in the config file only, never over the API or from the window, because it decides what runs on your computer. Use it to point at `claude -p` or `codex exec` with your own flags, or at a wrapper that picks one of your accounts ([providers](docs/providers.md#a-command-of-your-own)).
- **The account the harness ran on is visible** (#477). Usage-limit and login failures name `CLAUDE_CONFIG_DIR` or `CODEX_HOME` when set, and `akou doctor` shows it. akou never reads, sets or switches them.
- **A failed ask hands your agent the question, not a wall of call text** (#475). The hand-off starts with your question word for word, then the call id, the part of the call it covers, the `akou context` command and `akou_context` call that fetch the pack, and at most 8 matching lines. The pack itself is never pasted, so akou's notes to an agent stay out of your message. The ask box and `akou ask` name the route that did not answer.
- **API change for `POST /calls/{id}/ask`** (#475). The fallback reply's `context` field, which held the whole pack, is now `handoff`, plus `route`, the route that failed. `context` was never in the OpenAPI document; a client that read it should read `handoff`. `POST /calls/{id}/context` returns the same `handoff`.
- The skill watches `ask` events and answers with `akou_answer` (#477).

### Server
- **The queue ETA counts what the running job has left** (#476). `queue.eta_seconds` in `/healthz` and `GET /v1/server` was the jobs left times the mean job time, so one long file running with nothing queued read as a few seconds. Each slot now starts with the audio its job has left times the server's rate, and a job on a remote counts with the progress the remote reports. The rate is published as `queue.seconds_per_audio_second`, which long files no longer swing the way they swing `mean_job_seconds`. Still a gap: a queued long file counts at the mean until it is decoded.

### Window
- Opening a settings sub-page no longer scrolls it by a few pixels (#477).

## 1.4.1 — a front end that only forwards jobs stays healthy during a models pull, and `auto` is listed as available only when a job without a model can run

Two faults in 1.4.0 made a server report the wrong thing about itself. A front end with no speech engine, which forwards every job to its remotes, answered 503 on `/healthz` for as long as a local models pull ran, so a load balancer could drop it while it kept taking jobs. And `GET /v1/server` listed `auto` as available whenever a remote listed its own `auto`, even though a job without a model runs what `auto` resolves to on this server, so the listing and the job route could disagree. The 8-hour soak did not run for this release: it exercises the call-recording helper, and neither fix touches it.

### Server
- **A front end with no speech engine stays healthy while a local models pull runs** (#472). Files on its own disk run nothing, so `/healthz` now leaves local downloads out of `ok` and `models_ready` on such a server. A server with an engine still answers 503 while its models download or load.
- **`auto` is available in `GET /v1/server` only when a job without a model would run** (#473). It now counts a remote the way the job route sends it the job: one that offers what `auto` resolves to on this server. A remote's own `auto` flag no longer counts.

## 1.4.0 — agents on MCP 2026-07-28 can use akou, and its MCP server no longer gives away keys or share links

`akou mcp` spoke only the 2025 revisions of MCP, so an agent on the 2026-07-28 revision got "method not found" and could not use akou at all. A check of the same server found that it could send the API key unencrypted, and that a read-only tool a harness may run unasked handed out a live share link's token. This release fixes both. It also fixes smaller faults. A `-cuda` server under WSL2 ran on the CPU, the standalone `akou-diarize` from the releases page would not run on a Mac after a browser download, and the single-file CLI's server took jobs it could not run. The 8-hour soak did not run for this release. The only change to the call-recording helper (#464) makes its 1 s status poll a setting so a test can change it; the helper still passes the same 1 s, its tests pass, and the changed test passed 50 repeats.

### MCP
- **Agents on MCP 2026-07-28 can use akou** (#460). One `akou mcp` process answers clients on the new revision and on the 2024 and 2025 ones, which keep working unchanged. A cancelled tool call now also stops its request to akou.
- **The API key is never sent over plain HTTP to another machine** (#460). `akou mcp` refuses an `http` `AKOU_URL` that points away from this computer, unless `AKOU_ALLOW_HTTP` is `1` or `true`. Loopback and `https` work as before.
- **`akou_share_status` no longer shows the share link's token** (#460). The token is the whole credential to read the call. `akou_share_on`, which only runs when you ask, still gives the full link.
- **A harness asks before it deletes or revokes** (#460). `akou_forget`, `akou_delete_note`, `akou_share_off` and the new `akou_job_delete` now carry the destructive mark.
- **Size limits** (#460). `akou_transcribe` streams an upload from disk and stops at 512 MB, and an answer from the API stops at 16 MB.
- **A read-only connection** (#460). `akou mcp --read-only` or `AKOU_MCP_READONLY=1` offers only the tools that change nothing.
- **More from the job tools** (#460). `akou_job_get` can return text, SRT or VTT and reports progress while it waits; `akou_transcribe` takes a title, keywords and `task` translate; `akou_jobs_list` searches and pages. Enhanced notes name their call, so they no longer land on another call that started in between. Every parameter has a description, and three small crashes are gone.

### Server
- **A `-cuda` image under WSL2 uses the NVIDIA GPU** (#451). It ran Qwen on the CPU unless `AKOU_ACCELERATOR=cuda` was set, because it looked only for `/dev/nvidia0`, which WSL2 does not have. Nobody has tried it on a real WSL2 machine yet.
- **A GPU whose driver comes up after akou starts is used once it appears** (#458). With `asr.accelerator` naming a GPU and an empty device list at start, akou now asks again for about 15 minutes instead of staying on the CPU until a restart. `GET /v1/server` shows the switch.
- **`/healthz` no longer waits on Parakeet when the default model is `best`** (#453). `models_ready` now means a job with no model named can run, so a server with only `best` pulled says it is ready.

### CLI
- **The single-file CLI's `akou serve` says it cannot transcribe** (#454). It has no speech engine, yet it said it was ready and failed every job. Now `/healthz` answers 503 with the reason, jobs and live sessions get 503 `no_engine`, and another akou that lists it as a remote sends it nothing. With remotes of its own it passes jobs on to them.
- **The CLI no longer starts an installed `akou.app` older than itself** (#457). It exits 69 and says how to update.

### Desktop
- **The pill flashes "still transcribing" for a dictation key pressed just after the last one ended** (#463). A press in the first 100 ms after the release got no flash.

### Release
- **The standalone `akou-diarize` archive is signed and notarized** (#452). In 1.3.0 and 1.3.1 it was only ad-hoc signed, so a Mac server set up from a browser download could not run it and speaker labels failed. The release now fails if it is not notarized.

### Behind the scenes
- Three tests that failed now and then on slow runners are fixed (#464, #467, #468), and 1.3.1's changelog no longer claims a CI fix that did not work (#450).

## 1.3.1 — the notes pane stays on your newest note, and a note goes out only on Enter

During a call the notes pane opened at its oldest note, so you scrolled down by hand to see the newest one every time. A note you were still typing was saved after a 2 s pause and showed up half written, and Shift+Enter sent it when you wanted a new line. The calls list and the notes pane also showed a scrollbar all the time. The 8-hour soak did not run for this release: it exercises the call-recording helper, and only the window changed.

### Desktop
- **The notes pane stays on the newest note** (#444). It opens at the end and follows each new note, yours, an agent's or a fix note. Scroll up to read and a new note leaves you where you are; scroll back to the end and it follows again.
- **A new note is sent only on Enter** (#444). The 2 s save is gone, and the text you have not sent stays in the box. If the save fails, the note comes back into the box.
- **Shift+Enter adds a line**, in the new-note box and when editing a note (#444). A note keeps its line breaks on screen and stays one list item in the Markdown export.
- **Quiet scrollbars** in the calls list, the transcript and the notes pane (#444). The bar is hidden at rest and shows on hover or while you scroll, and the calls list no longer loses width to it.

### Behind the scenes
- CI tells apt to give up on a stalled Ubuntu mirror request after 10 s and retry it in the WebKit window-test job. It did not fix the slow installs that held this release up: the mirror kept sending data slowly, which never trips that timeout, and the release went out after reruns.

## 1.3.0 — Qwen's words get real times, and a server can translate into English

Two things a subtitle client such as WhisperSubs still needed a local engine for now come from akou itself. The `best` preset's words used to come back with no times, so clients cut subtitle cues by guessing from character counts; now every word is timed. And akou could only transcribe, so English subtitles for foreign audio still needed a local Whisper; now a job can ask for a translation into English. The 8-hour soak did not run for this release: it exercises the call-recording helper, which neither change touches.

### Server
- **Qwen's words are timed** (#441). After Qwen decodes a piece, Qwen3-ForcedAligner-0.6B runs over the same audio and Qwen's own text through CrispASR, on Metal on Apple silicon and in the amd64 `-vulkan` image. On 3,585 read English words the median start error was 0.023 s and 99.97 % started within 0.2 s, on both. SRT and VTT cues follow the word times, and OpenAI's `verbose_json` now carries the timed words. Where the aligner cannot run (the CPU, CUDA and arm64 images, Windows) or a language is outside its 11, words keep no times and the result says why in `warnings`.
- **Translation into English** (#440). `POST /v1/jobs` takes `task=translate`, OpenAI's `/v1/audio/translations` works, and Bazarr's `/asr?task=translate` returns an English SRT instead of a 400. Canary-1b-v2 translates its 25 languages and Whisper large-v3 everything else and `auto`; a source neither reads gets 422. `GET /v1/server` lists `capabilities.translate` and `translate_languages`. On four film clips Canary scored chrF 48.4 against Whisper's 48.9 at about a tenth of its decode time, and wrote no lines over music where Whisper wrote ten.
- **A Worker stopped while transcribe-cpp loads or decodes frees the model** (#440). It used to keep it, and on Metal the process aborted on exit.

### Behind the scenes
- transcribe-cpp 0.4.1, Biome 2.6.2, gpt-tokenizer 4.1.0 and playwright-core 1.64.1 (#442).

## 1.2.5 — the last ways a stopped or crashed Worker kept its model memory are closed

1.2.4 made akou give its model memory back in the common cases. Four rarer ones were left, and in each about 2.2 GB stayed in the process until it restarted: the Worker was stopped, or died of an error, while Parakeet was still loaded. Now every Worker that may hold models is asked to free them before it is stopped, and waits out a model load rather than being stopped in the middle of it. The 8-hour soak did not run for this release: the soak never reaches these four paths, and nothing else in the app changed. Instead we measured each path on a Linux server, before and after the fix, as the memory of the server process 20 s after the event.

### Server and desktop
- **A call's final pass that runs past its time budget, or is stopped at quit, frees its models** (#437). It now stops at its next piece and frees its models before it goes: 2171 MB kept before, 22 MB after.
- **A job Worker that hits an uncaught error frees its models** (#437). The job fails as before, and the Worker is retired cleanly: 2199 MB kept before, 16 MB after. This also fixes a job Worker that crashed between jobs and kept being used, so the next job sent to it never answered.
- **A live Worker that crashes frees its models** (#437). It is replaced as before: 2197 MB kept before, 36 MB after.
- **A job cancelled during a slow model load frees its models** (#437). The Worker waits for the load to finish, then frees what it loaded: 2172 MB kept before, 18 MB after.

One case is still out of reach: a Worker whose thread truly dies keeps its memory until the process exits, because Bun runs no finalizers when it tears down a dead Worker. Errors in akou's own code are now caught and reported, so they no longer kill a Worker that way.

### Behind the scenes
- A second stable release can now ship on the same day as the one before it, once the terms have been read again that day (#438).

## 1.2.4 — akou gives its memory back once it is done with a model

akou held memory after it had finished with a model: about 900 MB on a server after every live session, 650 MB on the Mac app after every dictation or job, and 2.2 GB more for every file job someone cancelled. The dictation lane's Qwen server and the live model warmed at start were never let go at all. Now each of these goes back to the system once its idle time is up, and an idle server or app falls back to within a few MB of its size at start. The next use after an idle stretch loads its model again, about 1.5 s for the live model and about 10 s for Parakeet on a server CPU. The 8-hour soak did not run for this release. Instead we measured the memory on every path this release changes, on a Linux server and on a Mac, before and after the fix.

### Server
- **A finished job or live session hands its model memory back** (#431). On Linux the released memory stayed in the C library's heaps and the server kept about 2.3 GB after a Parakeet job and about 680 MB after a live session. It now falls to about 45 MB, its size at start.
- **A cancelled job no longer keeps its models** (#434). Every job cancelled while it ran kept about 2.2 GB until the server restarted. A DELETE, a client hanging up on the OpenAI route, Bazarr timing out on a long film and the Wyoming routes all cancel this way. The job now stops at its next piece and the Worker frees its models before it goes.
- **The dictation lane's Qwen server and the live model warmed at start now go after their idle time** (#432). Before, nothing ever let them go.
- **`server.model_idle_minutes` and `asr.modelIdleMinutes` now go up to 1440 (one day)** (#432). A larger stored value is refused with a `setting refused` line at start, and the default is used instead (10 and 5 minutes).
- **`/healthz` answers 503 while a job is stuck** (#428). A job that has run longer than 300 s plus five times its audio length counts as stalled, in the new `queue.stalled`, and `/healthz` says `ok: false` until it ends. Before, a server whose every job hung at `running` still said `ok`.
- **A job cancelled while its model loads no longer takes the server down** (#429). Bun aborts the whole process when a Worker is terminated inside a native model load, so a caller hanging up during a long Parakeet load crashed the server. The Worker is now terminated only once the load returns.

### Desktop
- **The Mac app gives back the memory of a released model** (#430, #431). It kept about 650 MB after every dictation or file job. macOS keeps freed large blocks in a cache unless the process starts with `MallocLargeCache=0`, so the app now sets it in its bundle, and on a three-job run its memory stays flat at about its size at launch.
- **The same holds when the app starts at login, and for `akou serve` on a Mac** (#434, #433). The login item now sets `MallocLargeCache=0`, and a server started without it starts itself again once with it, on the same pid.

### Behind the scenes
- Dependencies: libc 0.2.191 and pulseaudio 0.3.2 in the native helpers (#427).

## 1.2.3 — Option+Space dictates again while macOS Secure Input is on

On macOS, a chord dictation key such as Option+Space did nothing at all while Secure Input was on, and the one warning akou gave was easy to miss. Secure Input is on whenever a password field or a terminal's secure entry has the keyboard, and macOS sometimes leaves it on after you unlock, until you log out. While it is on, macOS sends akou's key tap only the modifier keys, so akou saw Option and never Space. akou now also registers the chord with macOS as a system hotkey, which macOS delivers even under Secure Input. The 8-hour soak did not run for this release: the soak never starts the dictation helper, the only native code this changes. Instead an idle helper ran side by side with the old one for two minutes: about 0.5% of a core for each, and about 7 MB more memory, flat.

### Desktop
- **A chord dictation key works under Secure Input on macOS** (#424). The helper registers the dictation chord with `RegisterEventHotKey` beside its key tap, and moves it on every rebind. When the tap reports the same press, the press counts once. On a Mac whose login window held Secure Input, the 1.2.0 helper bound to Option+Space ignored the press. The new one started a session. A key on its own, such as Right Command, already worked and is unchanged. macOS cannot register a chord that names a side (`LeftOption+Space`) or uses `Fn`, or one another app has taken, so those still work only while Secure Input is off.
- The "cannot reach akou while Secure Input is on" notice now shows only when the key really cannot get through, and goes away when a rebind fixes that (#424).

### Behind the scenes
- The terms check of 2026-10-23 is in [docs/providers.md](docs/providers.md). Anthropic's terms are unchanged. OpenAI published new Usage Policies, effective 20 November 2026; none of the changes touches anything akou does.

## 1.2.2 — akou stops trusting certificates made with the leaked eMudhra keys

Eight eMudhra (emSign) intermediate certificates had private keys anyone could recover, and were revoked on 2026-10-18. Anyone can make a certificate for any site under them, and nothing checks the revocation. Bun, which akou runs on, trusted them whatever we set, so akou would have sent a remote server's key, an Anthropic or OpenAI API key, or a model download to whoever held such a certificate. This release stops that on the desktop app, the CLI and the server image. The 8-hour soak did not run for this release: the change touches only outbound TLS, nothing in capture or transcription.

### Security
- **akou no longer trusts emSign ECC Root CA - G3 or AAA Certificate Services for outbound TLS** (#422). At start, the app and the CLI take the process's default store, drop those roots, and pass the result on every request. `NODE_EXTRA_CA_CERTS` and `--use-system-ca` keep working. Before, `AKOU_URL=https://dv-g3b-emudhra.we-have-a-problem.com akou jobs list` connected and printed `No jobs`. Now it fails with `unable to get local issuer certificate`, and github.com, Hugging Face, Anthropic and OpenAI still connect.
- The diarization helper's `webpki-root-certs` goes to 1.0.10, which drops the same root (#422).

## 1.2.1 — an idle akou gives back about 5 GB

akou kept several GB of memory long after the last dictation or call. Nothing leaked: two models stayed loaded so the next dictation would start at once, and neither was ever let go. Now both go after an idle stretch, and the first dictation after one waits a second or two for its model. The 8-hour soak ran for this release on the reference Mac, with a busy process on every core and the release's own capture helper in file mode: no hole in the audio, heap growth 0.02 MB, the event loop late by at most 135 ms, and nothing unreadable in the log ([docs/gates/soak-1.2.1.json](docs/gates/soak-1.2.1.json)).

### Desktop
- **Qwen's server for `best` dictation stops after 10 idle minutes** (#419). `asr.qwenIdleMinutes` now defaults to 10 instead of never. The server holds about 3 GB, and on the reference Mac it had stayed up for 13 and 18 hours, until the app quit. The next dictation starts it again and waits a few seconds for it. 0 still keeps it up.
- **The streaming model is no longer loaded straight back after an idle release** (#419). After `asr.modelIdleMinutes` (5) the app let go of its models, then reloaded the dictation's streaming model at once, about 1.9 GB, and nothing ever let that one go. Now nothing reloads, and a model that a dictation warm-up loads, at launch or after a call, goes after the idle time too. The first press after an idle stretch waits about 1 to 2 s for the streaming model. As before, what `asr.warmAtStart` or a server loads ahead stays until a call or dictation uses it, and only then goes after the idle time; `asr.warmAtStart` also lets memory pressure free it.

### Behind the scenes
- The nightly no longer downloads an AMI meeting from the Edinburgh mirror every night (#418). The Windows runner, which skips Qwen, had saved the shared evaluation cache without the silence set's audio, so macOS and Linux fetched it each night, and the night the mirror was down the nightly went red.
- Dependencies: parakeet-rs 0.4.0 in the diarization helper, which fixes Sortformer's non-contiguous layout upstream (#415); wasapi 0.26.0 in the Windows capture helper (#413); serde_json 1.0.154 (#412); transcribe-cpp 0.4.0, zod 4.6.7 and Playwright 1.64 (#414); upload-artifact 7.0.2 and download-artifact 8.0.2 in CI (#416). Playwright 1.64's WebKit animates `scrollIntoView` under `scroll-behavior: smooth`, so two window tests now scroll with `behavior: "instant"`.

## 1.2.0 — your phone reads the Mac's history, and a call's first line comes in about a second

The desktop app can now be read from another device with a key that sees history and changes nothing, so the phone shows the Mac's old calls and transcripts the way the desktop window does. A default call's first line no longer waits for a model the call never uses: 1.3 s instead of 6 to 8 s on a busy Mac. The server gives an idle model's memory back sooner and stops inventing subtitles on silence, and the dictation key says why it does nothing when Accessibility is missing. The 8-hour soak ran for this release on the reference Mac, with a busy process on every core and the release's own capture helper in file mode: no hole in the audio, heap growth 0.17 MB, the event loop late by at most 227 ms, and nothing unreadable in the log ([docs/gates/soak-1.2.0.json](docs/gates/soak-1.2.0.json)).

### Desktop
- **A phone can read the desktop app's history with its own key** (#409). A new key scope, `read`, sees every call, dictation and file job on one akou: the call list, each call's transcript, summary, notes and memo, its audio (with `Range`), the dictations and their audio, and every key's jobs. It writes nothing and reaches no setting, model, key, share, window or quit. A key can hold several scopes: `akou keys create --name iphone --scope read --scope jobs`. `GET /v1/keys/me` answers any key, so a client learns what its key may see.
- **The desktop app can listen on your tailnet for keys, when you turn it on** (#409). `network.enabled` (off by default) opens a second listener on `network.bind` (`tailnet`, `lan` or an IPv4 address) and `network.port` (8478). It takes `ak_` keys only: the app's own token is refused there, so it never crosses the network, and a refused key is a `key.refused` line in the log. With no tailnet address yet the app logs one line, looks again every 30 s, and opens the listener once Tailscale is up. Server mode ignores these settings. [server.md](docs/server.md#the-desktop-apps-history-on-your-phone) walks through it.
- **A phone seeks a call's audio to the right place after a pause** (#409). In the JSON answer of `GET /v1/calls/{id}/transcript` each line now carries `part`, `a0` and `a1`, its start and end in seconds into that part's audio (`GET /v1/calls/{id}/audio/{part}`), as the window seeks by. The wall-clock `w0` keeps running through a pause while the audio does not, so a player that seeked by it landed late.
- **The dictation key says why it does nothing** (#404). Without Accessibility, Option+Space did nothing and nothing said why; a re-sign leaves the row stale. The app now asks macOS once per install to show its dialog and list akou in the pane, and while the grant is missing the Dictation page and the island say `Dictation is off: allow akou under Accessibility`, with a button to the pane and the recovery for a stale row. `akou doctor` reads the real grants from the running app instead of printing `unknown`.
- **An agent can follow a live call without polling** (#403). `akou events --mention` prints a `mention` row, with time and speaker and never the text, when any word of `user.name` is said on the call channel. `akou events -f --type health,share.started,share.stopped --mention` is the monitor an agent runs instead of a loop. `agent.summary_every_minutes` (default 10, 0 for none) caps how often it posts a summary, and `akou config get KEY` reads a setting. The `akou` skill's new "Live-call posture" section uses them.

### Transcription
- **A default call's first line comes in 1.3 s instead of 6 to 8 s** (#406, #378). A streaming call with greedy decoding and no second pass loaded Parakeet before it handled any audio, 8 to 10 s on a busy M-series Mac, and the first lines waited behind it. It now loads only the model it decodes on. A new setting, `asr.warmAtStart`, is `off` by default; `auto` loads the streaming model at start when 4 GB of memory is available, `on` loads Parakeet too, and both let the models go when memory runs under 1.5 GB and no call uses them. Measured over three runs each way on an M4 Pro under load: first line 1.34 s, worst line in the first 10 s 1.99 s, versus 6.41 to 8.25 s on 1.1.0. A call that decodes on Parakeet, with a second pass, beam search or Parakeet as its live model, still waits for that load.

### Server
- **No more invented subtitles on silence and noise, on every preset** (#405). A model that hears room noise and no speech can write a sentence anyway, or loop on one word, and with Bazarr sending whole films that became a wrong subtitle. Every job now runs the VAD before any model loads: a file with no speech ends `done` with an empty text and `note: "no_speech"`, a piece the VAD heard no speech in is never decoded, and a decoded piece that loops on a short phrase keeps it once. Bazarr's `/asr` answers an empty subtitle on noise and `/detect-language` answers `und`. Trap T4.37.
- **An idle model's memory comes back after 10 minutes instead of an hour** (#402). `server.model_idle_minutes` now defaults to 10; a queued job on the model keeps it, and closing the service stops the timer. The setting's name and range are unchanged.

### Behind the scenes
- The nightly's recognizer and evaluation-audio caches are shared by the three OSes instead of saved once each, which takes about 5.4 GB out of the repository's Actions cache and stops the quota from evicting the audio every night (#401).

## 1.1.0 — Home Assistant and Bazarr talk to the server, and the window behaves

The server now speaks to two more things on a home network, and the desktop window stops scrolling past the app. The 8-hour soak that 1.0.0 shipped without ran for this release, on a build with every change but the window fix, with a busy process on every core: no hole in the audio, heap growth 0.16 MB, the event loop late by at most 186 ms, and nothing unreadable in the log ([docs/gates/soak-1.1.0.json](docs/gates/soak-1.1.0.json)).

### Server
- **Home Assistant's Assist can transcribe with akou over Wyoming** (#395). `server.wyoming` (default off, `AKOU_WYOMING=true` in the container) opens the Wyoming protocol on `server.wyoming_port` (10300), bound where the API binds. Add akou in Home Assistant as a Wyoming integration by host and port; the first utterance after turning on a preset that is not downloaded yet waits for the download. No key and no TLS on that port: keep it on your network. CI checks the round trip with the Wyoming client at 16 kHz. [server.md](docs/server.md#home-assistant) has the setup.
- **Bazarr fetches subtitles from akou** (#396). `server.bazarr` (default off, `AKOU_BAZARR=true`) answers Bazarr's Whisper provider: `POST /v1/asr` returns an SRT and `POST /v1/detect-language` names the track's language, with no key. In Bazarr set the whisper endpoint to `http://akou:8476/v1`, with the `/v1`. Each `/asr` request is one job on `server.default_model`, deleted once the subtitle is sent; cues hold at most 42 characters, for timed and untimed segments alike. `/detect-language` transcribes the first 30 s under `best`, so it needs Qwen. Translation is refused with a 400 and a `bazarr:` warning line. [server.md](docs/server.md#bazarr) has the details and the traps.
- The Docker Hub page is filled from the README by a workflow, with absolute image paths so the banner renders there (#389, #390). The docs no longer claim Wyoming or Bazarr ahead of the code (#389).

### Desktop
- **The window no longer scrolls far past the app** (#397). The page filled only the top of a tall window, with an empty area under it, because the shell's webview kept its old size after a display or scale change. The shell now re-fits the webview on macOS after those changes, with a settle guard, and the page itself never scrolls.
- **A note or a line fix can be read whole while you edit it** (#397). Both boxes were one-line inputs that scrolled sideways. They are now textareas that wrap and grow with their text, up to 12 rows; Enter still adds the note or applies the fix, and the popover has a maximum height so a long fix stays on screen.
- **An answer through Claude Code starts sooner** (#393). The ask box asks the app to start the harness when it gets focus (`POST /provider/warm`), so the harness does its start-up while the question is typed and the answer waits only for the model. A waiting harness is sent nothing until a question, stops after 60 s without one, at quit, and on its own when akou dies.

### Transcription
- **The first lines of a cold call stop waiting for the helper** (#394). The recognizer loads from the call's start, on `call.created`, with the call's words in the decode list it is built for, and TitaNet loads as the call channel's speech starts instead of on the first line. With `AKOU_LINE_TIMING=1` each load is timed. The first-line lateness of #378 is narrower, not closed: a fresh app still pays the model load on its first call.
- **On four x64 cores a live line commits 0.4 s sooner, 1.60 s at worst** (#391, #379). A provisional re-decode on x64 now waits for new speech, so one that falls in the pause closing a segment no longer holds the decoder while the committed line waits. Six runs each way on a four-core Windows box: worst line 2.01 s to 1.60 s, 90th percentile 1.71 s to 1.37 s, every line still committed.

### Behind the scenes
- The watchdog's stray-launcher test waits for the launcher instead of sleeping (#392).
- The nightly survives the AMI corpus mirror refusing one download, by asking again with growing waits, and times DC-R6's wall-clock bound on the least of three holds, so a stall on the shared runner no longer turns the night red (#399).

## 1.0.0 — the first stable release, with every M0 gate passed on what we can measure

1.0.0 is the first stable release of akou. All eight M0 gates pass under the criteria recorded in [docs/gates/M0-results.md](docs/gates/M0-results.md): the window, tray, hotkey and login item on macOS, Windows and Linux (G1), recognition in a Worker of the packaged app on all three (G2), macOS permissions that name akou and survive an update (G3), the system audio and a separate microphone for an hour on a real Mac (G4), recovery from a hung or crashed capture helper (G5), live lines in time on an M-series Mac and on four x64 cores (G6), answers through Claude Code and Codex inside the packaged app (G7), and `akou start` within 3 s from cold (G8). We release with the guarantees we measured, and we write down what we could not guarantee instead of holding the release for it: drift between two separate device clocks is not measured, the first lines after a cold start can be late (#378), a line on four x64 cores can take about 2 s because the recognizer is busy for all of it (#379), and an answer through Claude Code can take about 10 s to start (#383). Since 0.6.5, akou also comes back when the watchdog ends a hung app, and a server with a large job history keeps answering its API.

From 1.0.0 on, a release is a full release. Only a version with a prerelease part, such as 1.1.0-rc.1, is published as a prerelease.

### Staying up
- **akou comes back after the watchdog ends a hung app.** The watchdog ended a hung 0.6.5 and opened akou again, and nothing came up for eight hours. A launcher left over from the install, waiting on its "Installation complete" panel, took the open instead of a new app. The installer's launcher now exits after the first open, the watchdog's reopen stops leftover launchers, waits for the new app to answer and tries once more, and the app stops leftover launchers of its own bundle when it starts, which also clears those left by 0.6.5 and older (#384).
- **Every hang leaves a sample or the reason there is none.** The watchdog gave `sample` 5 s and waited on it, so under load it ended the app with nothing in the hangs folder. The sample now runs beside the watchdog for up to 20 s, the log says where the file is and where the main thread was, or why there is no sample, and a second line gives the load average and how late the watchdog's own ticks ran. A thread that answers before the sample is done is no longer ended (#385).

### Server
- **The API keeps answering when `jobs.db` is large and the disk is busy.** A server with a 424 MB `jobs.db` stopped answering `/healthz` for minutes, twice in three days, so its remotes saw it as down and the queue stood still. The start and the hourly retention sweep read both tables whole on the thread that answers requests. Four indexes now serve those reads, retention removes at most 200 jobs or 50 ms of work per go, and an older file is read once in order off that thread before the API listens. On a copy of that file every start held the thread for 6.0 to 9.3 s. Now the first start builds the indexes in 0.12 s and later starts take 75 ms (#377).

### Behind the scenes
- G4, G6 and G7 pass, so every gate from G1 to G8 is now a plain Pass. We now judge G4 and G6 on what we can measure. G4 is measured against the host clock with the macOS floor kept at 14.4, and G6 has a 2.5 s line bar on four x64 cores for lines after the first 10 s of a cold call. The old wording, the new one and the reasons are in a dated section per gate (#381). G7 passed when claude and codex both answered in the signed 0.6.5 (#380). G6 passed on ten more x64 runs, every one inside the bar, and the one late run of 2026-10-09 was the Windows Time service stepping the box's clock forward by 2,572 ms mid-call, not akou (#382, #386).
- `AKOU_LINE_TIMING=1` logs each live line's decode time, and the G6 script records any step of the wall clock during a run, so a late line can be explained (#382).
- CI pulls its base images from `mirror.gcr.io`, so Docker Hub's pull limit on shared runner addresses no longer fails every image job (#375).
- The recognizer library transcribe-cpp moves to 0.3.1 and the MCP SDK to 2.3.1 (#368). The native helpers take libc 0.2.190, objc2 0.6.5, rubato 5.0.1 and wasapi 0.25.0, with NOTICE in step (#376).
- We read the current terms of Anthropic and OpenAI again for this release. Anthropic's new Usage Policy, effective 12 November 2026, forbids routing requests through consumer subscriptions. We read it as aimed at services that sell or share access, not at akou starting your own Claude Code for you. The open question is recorded in [docs/providers.md](docs/providers.md).

### Known limitations
- **Drift between two separate device clocks is not measured.** With a USB microphone, the microphone and the system audio run on two clocks. akou corrects the difference, but we measured it only with both on the Mac's clock.
- **A system tap that dies mid-call costs about a second of the other side's audio.** macOS can stop delivering the tap's buffers while audio still plays. The helper rebuilds the tap after 1 s without buffers, and the microphone keeps recording through it.
- **The first lines after a cold start can be late.** In three of eight runs on a Mac mini M4, lines spoken in the first 10 s of the call took 1.5 to 5.8 s. Every later line took under 1.3 s (#378).
- **On four x64 cores a line takes up to about 2 s**, inside the 2.5 s bar, because the recognizer is busy for all of it (#379).
- **An answer through Claude Code can take about 10 s to start**, most of it the harness starting. The first token with a large user-level instruction file is not measured (#383).
- `akou start` with a leftover launcher and no app still waits 20 s and fails.
- The other items under 0.6.5's Known limitations still apply.

## 0.6.5 — a call's lines no longer wait for their speaker, and `akou start` and `akou quit` finish

On 0.6.4, with the Nemotron diarizer on, every line of the call channel waited until the diarizer had decided who spoke it. Nemotron decides about 2 s behind the audio, so the other side's words reached the transcript late: 2.42 s after the speech ended at worst on a Mac mini M4, while your own lines stayed within 1.25 s. In 0.6.5 a call line is written when its segment closes and its speaker follows on the same line a moment later. Two commands also stop failing at the edges: the first `akou start` after an install waits for a slow first launch, and `akou quit` on Linux always finishes.

### Calls
- **A call line lands when it is said, and its speaker follows.** The line is written as soon as its segment closes, as "Unknown speaker", and the diarizer's decision arrives as a correction to that same line, so nothing is duplicated in the window, the API, `akou watch` or a shared link. A speaker you set by hand before the decision is kept. On a Mac mini M4 the call channel now commits within 1.5 s of the end of the speech, 1.18 s at worst with Nemotron in the runs that started clean, and the speaker lands about when the whole line used to (#359).
- **A search hit names the speaker who said the word.** `akou search` cited the first line of the matched passage, which can span several speakers, so a word one person said could come back under another's name. The citation now names the first line that contains a search term (#365).

### Starting and quitting
- **`akou start` waits out a slow first launch.** The first start after installing a new build failed with "akou did not answer within 3 s of launching" while the app came up a moment later, and the launcher left behind then blocked every later start. The command now waits up to 20 s while the launch is still in progress, fails at once when nothing is starting, and stops the idle launcher once the app answers (#360).
- **`akou quit` always finishes on Linux.** After a call, a quit could log `quitting` and then never end, leaving the app running. A call that is still stopping is now allowed to end before anything closes, and every step of the quit has a deadline. A step that fails or takes too long is named in `app.log` and the quit goes on (#367).
- **Three messages no longer point at a command that cannot help.** `akou status` and the `akou dictate` session commands against an `AKOU_URL` that does not answer say `nothing answers at <url>` and exit 69, instead of telling you to run `akou open`. The help of `akou open` says an address is printed only by an app with no desktop shell. The `models_missing` error of `akou_start` names the tool's own `withoutModels` argument, not the CLI flag (#366).

### Server
- **A file job without speaker labels fetches only the models it runs.** With speaker labels off, a job still downloaded the speaker models and the live model first, about 1.1 GB it never used, and a server with `server.auto_download` off or a small `server.models_max_gb` refused the job with 409 for those models. Both the download and the admission now count the recognizer alone unless the job asks for speaker labels (#364).

### Behind the scenes
- G1 and G3 pass. G1 now runs on macOS as well as Linux and Windows, and Linux passed four runs in a row after the quit fix. G3 passed with the signed 0.6.4 installed over the signed 0.6.2: no new permission prompt, and a reset prompted again (#354, #357, #362, #371).
- G4, G6 and G7 stay Partial. G4 needs a USB input device to measure two real clocks, G6 needs the four-core x64 lines inside 1.5 s, and G7 needs a Codex with a working sign-in. Claude answered in the packaged app on two Macs (#354, #358, #363, #372).
- The dictation audio tests wait for the audio write instead of reading the folder too early on a loaded runner (#361).
- The repository carries a `glama.json`, so the MCP server can be listed on Glama (#373).

### Known limitations
- **The first lines after a cold start can be late.** In three of eight runs on a Mac mini M4 the first one to three lines, in the first 9 s of the call, took 1.5 to 5.8 s. The rest stayed within 1.5 s.
- **On four x64 cores a line still takes longer than 1.5 s.** At worst it took 1.85 s on the microphone and 2.27 s on the call.
- A line the diarizer cannot decide stays "Unknown speaker".
- A launcher left behind by an earlier failed launch still blocks `akou start`, which now waits 20 s before it fails. Quit that akou process and start again.
- `akou quit` waits up to 20 s without printing anything while a call ends. A live Qwen server that ignores the stop signal can outlive the app when you quit from the window. `akou quit` from the command line stops it.
- A search for one word of a term akou corrected from several heard words, or for several words spoken on different lines, can still cite another line of the passage than the one you meant.
- A stalled queue still reports as healthy over the API (queued N, running 0, every remote up); a signal for it is a follow-up.
- A job only a remote can run that was refused with 409 waits for the next submit, probe change or remote job end before it is offered again.
- Every item under 0.6.3's Known limitations still applies.

## 0.6.4 — a server whose remotes all drop at once dispatches again when they return

On 0.6.3 a primary with `server.remotes` could stop dispatching for good. When every remote timed out in the same moment while the 30-second probe was in flight, the probe compared the remotes against the state it had seen before its requests, saw no change, announced nothing, and the queue sat with hundreds of jobs queued, none running and every remote reported up, until a restart. In 0.6.4 the probe compares against the state after its requests, so a remote marked down mid-probe is announced up and the queue runs again.

### Server
- **Dispatch resumes after every remote drops at once.** The probe takes its change snapshot after its two requests, so a `remote.down` written while they were in flight ends in `remote.up` and a dispatch, with the local worker's own jobs untouched (#353).

### Behind the scenes
- The macOS nightly no longer dies when Bun's hidden 6-minute fetch limit cuts a slow Qwen request; the night's requests pass `timeout: false` and the macOS leg has 200 minutes (#352).
- G6 is recorded as Partial on fp32 with both machines measured: speed passes, the committed line misses 1.5 s on the call channel while the diarizer holds that line for its speaker (#350).

### Known limitations
- A stalled queue still reports as healthy over the API (queued N, running 0, every remote up); a signal for it is a follow-up.
- A job only a remote can run that was refused with 409 waits for the next submit, probe change or remote job end before it is offered again.
- Every item under 0.6.3's Known limitations still applies.

## 0.6.3 — a server that hands work to other akou servers keeps working itself while they are busy

On 0.6.2 a job that a `server.remotes` entry names waited whenever every remote that offers it was busy, even when the primary could run it and sat idle. A primary that is a good worker itself could not share a backlog with its remotes: it either kept every job or watched them queue behind its slower helpers. In 0.6.3 one setting lets it run those jobs itself while its remotes are full.

### Server
- **`server.remotes_overflow`.** Off by default, so nothing changes until you turn it on. On: a job a remote entry names runs on the primary while every remote that would take it already holds its jobs, instead of waiting. A job only a remote can run still waits for one, and after a start a job waits until the remotes it names have answered their first probe. Turning it on over the API routes the waiting jobs at once. Settings shows it under Other servers (#340).

### Behind the scenes
- The macOS nightly no longer dies in the Qwen stage on a runner short of memory (#339).
- A 1.0.0 release is refused while any gate has only half a Pass on record (#341).

### Known limitations
- A remote that goes to sleep with a job keeps its copy and may finish it after the primary has run the job again elsewhere. Only the primary's answer reaches the client.
- Every item under 0.6.2's Known limitations still applies.

## 0.6.2 — a phone can stream live words to an akou server, and the server can keep its recordings

On 0.6.1 nothing on the network could reach the streaming model a server already runs. The only streamed input was a WAV, decoded once its body ended, and a job deleted its upload the moment it finished, so a phone that dropped its copy after uploading lost the audio for good. In 0.6.2 a server takes a live recording over a WebSocket and sends the words back while you speak, and it keeps a client's recording until the client deletes it. This is the server half of a phone client. No phone app ships yet, and so far a command-line client drives it.

### Server
- **Live words over a WebSocket.** In server mode, any key can open `GET /v1/live`. The client sends Ogg Opus pages or 16-bit PCM and gets the words back with their times in seconds into the recording. A client that reconnects partway through gets its words at file times without keeping track itself. A missing or revoked key never gets a socket, and a key revoked mid-session closes it within about a second. akou closes a client that gets more than 30 s of audio ahead of the model with `too_fast`, instead of piling its frames up in memory. `GET /v1/server` lists `capabilities.live` and the streaming models on disk in `live.engines` (#335).
- **A server can keep a recording.** `keep_audio=true` on `POST /v1/jobs` keeps the upload after the job ends. `GET /v1/jobs/{id}/audio` serves it byte for byte, with `Range`, and the retention sweep leaves the job alone until the client deletes it. The job answer carries `keep_audio`, so a client deletes its own copy only after reading `true` (#335).
- **A server loads its streaming model at start** when the model is on disk, so the first live session does not wait for the load. The idle release still frees it later (#335).
- The [server page](docs/server.md) has a section for a phone or another live client, and its reverse proxy blocks now pass WebSockets. [`scripts/live-client.ts`](scripts/live-client.ts) streams a file at real-time pace, the way a phone records it (#335).

### Windows
- **The recognizer's first load no longer freezes the app's main thread on Windows.** Windows holds a lock for a library's whole first load, up to 1.7 s for fresh files, and the main thread waited on it. The recognizer now loads it once in a short child process first. Stalls of 50 ms or more fell from 111 of 120 runs to none (#334). The Windows desktop app is still not published.

### Behind the scenes
- The Windows test run no longer times out on a different test each time (#332), and the G2 gate holds the main thread to a 100 ms wait, above a 4-core runner's scheduling noise (#333).
- The 1.0 gates rest on firmer ground. The terms reading cites both regional versions of Anthropic's Consumer Terms and names one open question per vendor, and the macOS 14.3 VM run fails a guest on any other version or a helper that exits non-zero (#328).
- akou now depends on `opus-decoder` 0.7.12 at run time. It loads only when a live session receives Ogg Opus, so the desktop app and the CLI never load it (#335).

### Known limitations
- **No phone app yet.** Only `scripts/live-client.ts` has driven `GET /v1/live`.
- **One streaming engine serves every live session at a time.** akou refuses a session that asks for another engine while one is open, with `engine_busy`.
- Every item under 0.6.1's Known limitations still applies.

## 0.6.1 — akou is signed and notarized, idles in about 2 GB, records the app you pick, and a call's final pass can fuse engines

On 0.6.0 an idle akou held about 3.9 GB, enough to start freezing a 24 GB Mac, because the models a call or a dictation loaded were never let go. Recording one app instead of the whole computer meant typing an app id into Settings, and the call stopped the moment that app quit. In 0.6.1 an idle app drops back to about 2 GB, a menu beside Record picks the app for one call from the apps playing now, and a call whose app quits goes on recording the whole computer. A call's final pass can also run the fusion preset's engines, as a fusion file job does. And 0.6.1 is the first release signed with a Developer ID and notarized, so macOS opens it without an extra step and should keep its permissions across updates.

### Calls
- **A call's final pass can fuse several engines.** `asr.final.model` takes `fusion`, and so do `akou start --final`, `POST /calls {final}`, `akou_start {final}` and `akou finalize --model`. The pass runs the `fusion` preset's engines over the whole call and joins their words, and its lines read `rover-conf(<ids>)`. An engine that is not downloaded is left out, and `final.done` names the engines that decoded and the ones left out, with why. It is slower by about one pass per engine and holds about 0.25 GB per hour of call while it runs. The default stays one engine (#325).
- **Pick the app to record for one call from the apps playing now.** A Call menu beside the Live menu lists Whole computer, None (microphone only) and the apps playing sound, by name. A pick holds for that call and is never saved. Whole computer stays the default (#326).
- **Settings' One app mode picks from the running apps** by name, instead of an empty box for an id few people know. It is hidden on Linux, where akou cannot record one app (#324).
- **A per-app call whose app quits keeps recording**, now as the whole computer, with the microphone carried straight across. Before, the call ended as if you had pressed Stop, with no word of why (#317).
- **akou checks a per-app scope when it comes in.** A typo such as `zoom` is refused when you save it or start a call, a start whose app is not running says what to do, and an agent that attaches to a call recording another scope is told so (#318).
- **`akou devices` and `akou apps` list microphones and the apps playing sound**, with the ids `--mic` and `--call app:<id>` take. Before, both exited "not built". The API has `GET /devices` and `GET /apps`, and agents have `akou_devices` (#265).

### Memory and models
- **An idle akou lets go of models nothing uses**, from about 3.9 GB down to about 2 GB on the reference Mac. A live dictation no longer loads Parakeet unless its text comes from Parakeet, and `asr.modelIdleMinutes`, 5 by default, drops every model once no call or dictation has used it for that long (#322).
- **A server keeps its loaded model between jobs** for `server.model_idle_minutes`, 60 by default, so a stream of short voice notes no longer pays the load on almost every file. A switch of preset no longer evicts Qwen, and two `best` jobs on Metal no longer stop each other's llama-server (#270).
- **A freshly unpacked GPU build is asked which devices it can open** before the first job runs on it, so the first job on a new box no longer finds out the hard way (#260).
- **The GPU docs pass one render node to the Vulkan image**, not the whole `/dev/dri`. On an Intel GPU with virtual functions, llama-server could open the wrong one and hang. The server now says when that can happen (#266).

### Dictation
- **A quiet dictation keeps its sentence ends.** On a quiet microphone, Parakeet lost the ends of sentences and some dictations came back empty. The cut at pauses now works on a gained copy of the audio (#263).
- **A dictation's audio is kept as Opus**, about 180 KB a minute instead of 1.9 MB as WAV (#264).
- **An Enter pressed just after the text went in now sends**, and the dictation key while the draft box has the keyboard adds to the draft (#276).
- **Each choice of what inserts the text says how long it makes you wait** after you let go of the key, measured on this kind of machine where a measurement exists (#295).
- **Three settings stopped doing nothing or saying what is not true.** Pause music while you dictate now reaches the helper on Windows and Linux, and on a Mac it is shown off with the reason. History's Retry offers only the engines on this machine, and the draft box shows what was heard under a tidied text (#293).
- **"at sign" can become @**, and the Words page no longer loses words on an odd workspace name or a re-import (#301).
- Dictated words stay out of the log when the formatting hook fails, a cue that cannot play falls back to another player, and the key recorder survives a helper restart (#275).
- **Learned words stay off for Qwen dictation.** A measured run found that a longer list also made Qwen write listed words nobody said, so `dictation.glossary` stays `off` (#302).

### Agents and the API
- **Agents can do every per-call action the CLI does.** They can run the final pass, share a call, read a template, edit or delete a note, open the window and read a setting. Start answers no longer carry an `akou://` link that opened nothing (#262).
- **Ask presets are files.** The five questions in the ask box ship as Markdown files, and a file in the config folder's `presets/` adds or replaces one without a restart. `akou presets list` and `akou ask --preset NAME` use them, and agents get one MCP prompt per preset (#273).
- **The event stream can be filtered by type**, and `akou events` prints a call's log as one JSON object per line, so a monitor reads only what it needs (#287).
- **Agents can move a call to another workspace, trash it and restore it**, change who spoke one line, and ask `GET /calls` for only the calls changed since a cursor. akou deletes a trashed call after 30 days (#297).
- The [MCP tool reference](docs/reference/mcp.md) and the [CLI reference](docs/cli.md) are generated from the code, and CI fails when either drifts (#233, #283).

### Server and jobs
- **A running job shows how far it is**, by stage and seconds of audio, and a job the server already let go answers 410 instead of 404 (#267). A fused job's progress counts every engine (#323).
- **A job result names the spoken language** when Qwen ran, and the OpenAI route answers `und` rather than `unknown` when nothing names one (#255).
- **The server says what it really does.** It reports what `auto` runs and the diarize default, prints the address it is really bound to, and logs each failed callback as it fails (#253).
- **A key's callback hosts can change without losing its jobs**, with `PATCH /v1/keys/{id}` or `akou keys update`, and key and job changes are written to the server's log (#237).
- **`akou transcribe` takes `--keyword`, `--keywords-file` and `--priority`**, so an agent's job need not wait behind a backlog (#284).
- The server refuses a job title with a control character, and an open job's panel follows a rename (#286).

### The window
- The sidebar keeps its full width on Settings, Models and Dictation in a narrow window (#241).
- Ask says plainly why it has no answer, without naming a setting key, and the side column matches the design (#257).
- `akou ask --preset` right after the app starts no longer answers "not found" for a call on disk (#327).

### Install and releases
- **The app and the macOS command line are signed with a Developer ID and notarized by Apple.** macOS opens akou without the Open Anyway step, the `akou` binary runs after a browser download without clearing its download mark, and the microphone, system audio and Accessibility grants should now survive updates. A release fails when a signing secret is missing, and checks the shipped app and command line with Gatekeeper before it publishes them (#330).
- **Homebrew installs akou** with `brew install --cask geiserx/akou/akou`, and every release bumps the cask (#298).
- **Each release publishes an update feed**, so an installed app can learn that a newer version exists (#291).
- **A tag releases only a commit whose CI passed.** The release notes are its CHANGELOG section, and every asset carries a build attestation (#281).
- The desktop app is now built and checked on Windows x64 and Linux x64. Those builds are not published yet (#315).
- Importing a call folder whose post-processing file ends in an empty step no longer crashes (#279).
- More checks behind the scenes: a coverage floor, a running test for every trap, no new wall-clock reads in the code, a nightly a year ahead, fuzzing, an 8-hour soak, the window suite in WebKit on every pull request, and fixes for the flakiest tests (#256, #269, #272, #274, #279, #292, #299, #327). The release gates gained their runners, including a speech run on Windows (#294, #296, #307, #312, #313, #314, #316).

### Known limitations
- **Coming from 0.6.0 or older, macOS asks for the microphone, system audio and Accessibility once more**, because those builds were ad-hoc signed. Allow akou again in System Settings, then Privacy & Security, as [docs/troubleshooting.md](docs/troubleshooting.md#the-dictation-key-does-nothing) shows.
- **One app cannot be recorded on Linux**, so the mode is hidden there.
- **Pause music while you dictate cannot work on a Mac**, because macOS does not let one app see what another is playing.
- Every item under 0.5.5's Known limitations still applies.

## 0.6.0 — a file transcribes on the desktop app, and the fusion preset joins three engines

Up to 0.5.5 a recording on your own Mac had to be copied to a server before `akou transcribe` would take it, and on a server one engine decided every word. In 0.6.0 the desktop app runs file jobs itself, with its own token and the same queue and presets as a server. A server gains the `fusion` preset: Qwen3-ASR, Whisper large-v3 and Parakeet decode the same pieces and the result keeps, per word, the one the confidence vote prefers. On the benchmark the trio scores 7.97 pooled WER against 8.63 for Qwen alone.

### Files
- **`akou transcribe FILE` works on the desktop app.** Up to 0.5.5 it exited 69 with `not_server` unless akou ran in server mode, so a recording on your own Mac had to be copied to a server first. The desktop app now takes file jobs with its own token, on the same queue, presets and models as a server: long audio is cut at its pauses, `--diarize` labels the speakers, and the command prints the transcript and exits 0. The app keeps the job, so `akou jobs list` shows it until `server.retain_days` deletes it; a server still deletes it once the text is printed. Server mode keeps its one meaning: keyed access for other programs over the network. The app binds loopback as before, reads no keys, signs no callbacks, sends no job to `server.remotes`, and still answers 404 on `/v1/keys` and the OpenAI-compatible route.
- **A `best` file job waits its turn behind a call's final pass on Qwen**, and a final pass that starts meanwhile waits for the job: only one llama-server fits on Metal, and starting a second stops the first. A server's jobs do not wait.
- **The app closes a job's Worker once the queue is empty**, so a file transcribed once does not keep its model in memory. A server keeps its default model loaded, as before.
- **The app finds Homebrew's ffmpeg.** A Mac app opened from the Finder runs with a short PATH, so M4A, MP3 and Ogg files failed with "ffmpeg is not installed" although `brew install ffmpeg` had put one in `/opt/homebrew/bin`. akou now looks there and in `/usr/local/bin` when PATH has none.
- **No message sends anyone to server mode for a local file.** `akou help transcribe` says the desktop app runs the job, names `AKOU_URL`, `AKOU_API_KEY` and `AKOU_API_KEY_FILE` for a server, and lists the exit codes. An akou with no job routes now answers `no_jobs` (it was `not_server`), and `akou jobs list` no longer suggests `akou serve`. [docs/agents.md](docs/agents.md), [docs/usage.md](docs/usage.md#transcribing-a-file), [docs/server.md](docs/server.md) and the [akou skill](skills/akou/SKILL.md) say the same.

The HTTP API: the job routes and `GET /v1/events` answer in the desktop app too, and `GET /v1/server` there has `capabilities.jobs` and `events` true and a `queue` object; `webhooks`, `openai` and `interactive` stay false, and `dictation` stays null.

### Server jobs
- **The `fusion` preset is built.** A job with `preset: fusion` runs Qwen3-ASR, Whisper large-v3 and Parakeet over the same pieces of the file, one engine loaded at a time, and joins their words by confidence ROVER. On the benchmark this trio scored 7.97 pooled WER, against 8.63 for Qwen alone. The job's model reads `rover-conf(qwen3-asr-1.7b,whisper-large-v3,parakeet-tdt-0.6b-v3-fp32)`. A client can name such a list itself in `model`, and `server.default_model` can be `fusion`. `akou models pull fusion` fetches the three engines, the llama-server build and the speaker models.
- **An engine that fails is left out, and the job goes on.** An engine that will not load, crashes or refuses a piece is dropped, for the whole job or for that piece. The job fails only when no engine is left. The result's `engine.fusion` lists the engines that ran, with their decode seconds, and the dropped ones with the reason.
- **New settings:** `asr.final.engines` sets the preset's engines and their order (add `canary-1b-v2` for a fourth). `asr.fusion` is `rover-conf`, `rover-freq` or `first`. `asr.memoryBudgetMb` leaves out an engine whose estimated memory is over the budget. The fusers that ask a language model are not built yet.
- `GET /v1/server` gives each preset's speaker model (`diarizer`) and how it joins its engines (`fusion`).
- A recorded call's final pass still runs one engine, Parakeet or Qwen.

## 0.5.5 — a stuck akou recovers on its own, a double-click fixes a word, and server jobs run Qwen

On 0.5.4 akou could stop answering while its port still took connections. Every command then waited out its 60 s timeout, a plain kill did nothing, and one recording started 21 minutes late. In 0.5.5 the app ends itself when its main thread is stuck and no call records, and the command line restarts an app that stopped answering, never while a call records. Fixing a misheard word takes a double-click, and the agent following the call is told what the fix taught. On a server, a job that names no model now runs Qwen wherever it is downloaded, and its result says when each word was said.

### When akou stops answering
- **The command line restarts an app that stopped answering.** A command that changes something, `akou start` among them, stops the stuck app, saves a sample of it in the hangs folder, opens it again and runs, all within about 15 s, and says so. A command that only reads stops nothing and points at `--restart`. While a call records, it stops nothing. It says the audio is still being written and how to restart akou by hand (#226).
- **The app ends itself when its main thread is stuck.** A watchdog watches a heartbeat from that thread. With no call recording, after 10 s without one it logs a line, saves a sample, ends the app and every process under it, and opens akou again if its window was open. While a call records it only logs. A Mac waking from sleep does not trip it. The app now writes app.log itself, rotated at 4 MB and readable only by you (#227).
- **`akou quit` says "akou has quit" only once every akou process is gone**, the app, the launcher above it and the helpers below it. On 0.5.4 it could answer while the launcher was still running (#228).
- **A model import no longer freezes the app.** Importing from a folder copied files of up to 2.5 GB on the thread that answers the API, so akou went silent for the whole copy, 22 s for one model from another disk. The copy now runs in steps, checks SHA-256 as before, shows progress like a download, can be cancelled, and leaves no temporary file behind (#225).
- **A Mac with no display no longer crashes when a call starts.** The app died about 18 s in, when the menu bar item switched to the recording mark. With no display it now leaves the item as it is (#244).
- **The Dictation page says why when akou is out of reach**, for example while it restarts, instead of hanging on "Reading the dictation settings…". A failed save marks its row and names the setting (#229).

### Fixing a word
- **Double-click a word to fix it.** The fix opens on the line, above it when it does not fit below. A fix that taught akou a word shows as learned on the line, and from there you can rename the word or forget it. Forget removes only what this fix taught (#224).
- **An agent following the call learns what a fix taught.** The fix writes a `vocab.learned` event, and the agent's next read carries a learned list, once: the term taught, taken back or renamed, what it was heard as, and how many lines the fix changed. `akou_read` and `akou tail` print one plain line per item, and `akou_context` lists the five newest (#223). The [fix-a-word design](docs/ux/design-explorations/fix-a-word-on-the-line.md) now says a fix learns the word at once (#213).
- **A word no longer corrects its own inflections.** With "sandbox" in the vocabulary, "sandboxing" and "sandboxed" read as themselves again (#248).
- **A call archive's glossary imports whole.** akou cuts an entry over the vocabulary file's limits to fit and lists it with the reason, instead of failing the whole import. Variants marked `(ctx)` or `(refused)` and the call banners are left out (#248).

### The window
- **The live transcript stays at the bottom**, newest line last, with any empty space above it. Before, 40 percent of the window's height sat empty under the newest line, and the view could stop following on long lines. A reader who scrolled up stays where they are (#222).
- **A saved call says Back to the end**, not Back to live, when you scroll up. The share viewer does the same on an ended share (#235).
- **The player bar has a round play button, one time readout and a speed pill**, and a mark on the scrubber for each note taken in the part being played (#282).
- **Pressing two Download buttons for one model downloads it once.** Before, both downloads wrote the same file, it failed its SHA-256 check and was fetched again (#234).
- **Settings picks a job's model, language and dictation engine by name**, in both the desktop and server mode, instead of free-text fields holding `auto` (#246).

### Dictation
- **The draft key, fix last and paste last keys work.** The app sent them to the helper, but the helper only listened for the dictation key. Fix last opens the newest dictation in the draft box, and paste last types its text again (#277).
- **A tapped key session stops after silence**, Enter during a chord that holds Shift ends and sends again, and Mouse3 to Mouse5 can be the dictation key (#252).
- **The Dictation page names engines and apps in words.** A per-app rule shows the app's name on macOS, not its bundle id (#258).
- **A long dictation on Best no longer loses words.** Qwen's answer stopped where its context filled, so a five-minute dictation kept 100 of 679 words. Anything longer than 180 s now goes to Qwen in pieces cut at a quiet moment. The second pass and server jobs use the same path (#278).

### Server and jobs
- **A job that names no model runs Qwen wherever Qwen is downloaded**, as the app's final pass does. Otherwise it runs Parakeet when Parakeet is downloaded. With neither, it fetches Qwen on a GPU with 16 GB of memory and Parakeet elsewhere. `GET /v1/server` says what `auto` picks and why, and the Models page shows that sentence (#243).
- **A job's result says when each word was said and how sure the engine was**, lists the spans it could not decode, and says when speaker labels were asked for and lost. Qwen gives confidences but no word times. The result comes as JSON, the OpenAI shape, text, SRT or VTT (#238).
- **Each job can bound its auto language** with `languages[]`, so one server can serve clients that speak different languages (#247).
- **An agent can transcribe a file on its own machine in one tool call.** `akou mcp` adds `akou_transcribe`, `akou_job_get` and `akou_jobs_list`, and `POST /v1/jobs` takes `wait` to hold the answer until the job ends. A file that is not audio or video never leaves the machine (#251).
- **A client can trust the job feed.** A synchronous OpenAI transcription leaves no event behind, a cancelled event carries the job's metadata, and every page carries a `feed_id` that changes when the jobs database is replaced (#242).
- **A job that asks for speaker labels with no speaker helper fails** with `diarize_unavailable` and says how to fix it, instead of finishing without speakers. The release now publishes the macOS helper on its own as `akou-diarize-0.5.5-darwin-arm64.tar.gz` (#245).
- **The OpenAPI file lists every error code each route can answer** (#250). The [server page](docs/server.md) covers a reverse proxy in front of akou and the limits to raise for long recordings on a Mac (#271).

### Command line
- **`akou` exits 3 whenever there is no call to act on**, so a script can tell "no call yet" from a typo, and exits 130 on Ctrl-C without printing an error (#239).
- Dictation ids stay unique within one millisecond, a late cancel of a second-pass review no longer leaks, and a write to a helper that just exited no longer fails the run (#236, #240).

### Docs
- Every diagram on the [docs site](https://geiserx.github.io/akou/) reads in the dark theme (#230). The roadmap, design and requirements say what ships today, including Nemotron live, Qwen final and Parakeet as the fallback (#288, #289, #290). The settings reference fails the check when it drifts from the code (#259).
- The [compose example](examples/compose/telegram-archive/.env.example) pins the published 0.5.4 images (#221).

The HTTP API adds fields, routes and query parameters, and changes two answers. A synchronous OpenAI transcription writes no event to the job feed, and a bad audio range answers `bad_range` in the usual error shape instead of an empty 416.

### Known limitations
- **After installing a new build, macOS asks for Accessibility again**, because the app is ad-hoc signed. Allow akou again in System Settings, then Privacy & Security, then Accessibility, as [docs/troubleshooting.md](docs/troubleshooting.md#the-dictation-key-does-nothing) shows.
- **The hang itself is not fixed, only recovered from.** A window call waits on the app's main thread with no time limit. While a call records, akou never ends a stuck app, so you restart it by hand.
- **The fix for a Mac with no display has not run on one.** The crash did not reproduce on the machines at hand, so the evidence is a shell test and the recorded crash.
- **A model import on the same disk is now a real copy**, about 2.4 times slower than the old instant clone.
- Every item under 0.5.4's Known limitations still applies.

## 0.5.4 — Qwen writes the final transcript, and a Mac on Nemotron and Qwen needs no Parakeet

On 0.5.3 the final transcript always came from Parakeet, whatever was downloaded, and every Mac needed Parakeet before it could record. A long final pass showed no progress until it ended. In 0.5.4 Qwen writes the final transcript whenever it is downloaded, and a Mac that runs Nemotron for the live lines and Qwen after the call keeps no Parakeet at all. The final pass says how far it is, in the window and in `akou status`, and the Models page lists the whole catalog.

### After the call
- **Qwen writes the final transcript whenever it is downloaded.** `asr.final.model` picks the model. `auto`, the default, runs Qwen3-ASR when Qwen and its llama-server are on disk, and Parakeet when they are not. `qwen` or `parakeet` names one model. A model that is not downloaded never runs. The setting falls back to the other one and the log says why, as [docs/configuration.md](docs/configuration.md) describes. If Qwen cannot start or fails twice in a row, the pass fails with Qwen's error and does not switch to Parakeet halfway (#218).
- **`akou finalize --force --model qwen` reruns a past call on Qwen.** `--model` overrides the setting for one run. akou refuses a model that is not downloaded and starts no pass (#218).
- **One Qwen pass runs at a time.** A second pass waits its turn, and its note names the call it waits for. Quitting akou stops a running pass and its llama-server, and the next start runs the pass again (#218).
- **The final pass shows how far it is.** The window's note and bar read `final transcript: running, 37 of 152 min (Qwen)`, and `akou status` prints the same on a `Final:` line. Before the minutes move, the pass names its step, `starting Qwen` and then `labelling speakers` (#217, #218).

### Models
- **A Mac needs only the models its chosen setups use.** With Nemotron for the live lines and Qwen after the call, that means Nemotron, Qwen with its llama-server, the voice detector and the two speaker models. Parakeet is not on the list. It stays in the catalog, and once downloaded it has a Remove like any other model. An upgraded Mac keeps what it has and downloads nothing new before its next call (#219).
- **A fast dictation without Parakeet gets a plain `models_missing` answer**, because the fast engine is Parakeet (#219).
- **The All models page lists the whole catalog** for this Mac, grouped as Live transcript, After the call, Speakers and Helpers, with Download or Remove on each. A model that does not suit this Mac or the call's languages says why under its name and keeps its Download. The Helpers page is folded into it (#216).
- **Six more streaming Nemotron tiers**: English at 80, 160 and 1120 ms, and Nemotron 3.5 at 80, 160 and 320 ms, about 0.66 to 0.68 GB each. Nobody has measured their accuracy or speed yet, so `auto` never picks one. The 80 ms tiers can fall behind on a slow machine (#216).
- **A faded model row keeps its Download at full strength.** When the call's languages rule a model out, only its radio and name fade (#215).

### Live calls and agents
- **A read waits up to 30 s for the second pass**, up from 20 s. Qwen took 19 to 20 s on about 3 minutes of backlog and hit the old cap about half the time (#212).
- **The [akou skill](skills/akou/SKILL.md) no longer reminds anyone about consent**, as the window stopped doing in 0.5.3. Telling the others you are recording stays your job (#211).
- The [compose example](examples/compose/telegram-archive/.env.example) pins the published 0.5.3 images (#214).

The HTTP API only adds fields. `GET /status` has `finals[]` and `last.final`, `GET /calls/{id}` has `final.progress`, `POST /calls/{id}/finalize` takes `model`, and `GET /models` has `final` and `live.advice`. The `final.started` and `final.done` events name the model that ran.

### Known limitations
- **After installing a new build, macOS asks for Accessibility again**, because the app is ad-hoc signed. Allow akou again in System Settings, then Privacy & Security, then Accessibility, as [docs/troubleshooting.md](docs/troubleshooting.md#the-dictation-key-does-nothing) shows.
- **A 0.5.3 Mac with Parakeet and no Qwen keeps running Parakeet after the call** until Qwen is downloaded from the Models page.
- **Without a GPU, Qwen decodes on the processor and is slow.** A pass gets half the call's length plus 300 s, so a long call can run out of time. Set `asr.final.model` to `parakeet` on such a machine.
- Every item under 0.5.3's Known limitations still applies.

## 0.5.3 — pick the live model and a second pass by name, and dictate with no wait

On 0.5.2 the live menu named setups instead of models, and dictation could wait about 10 s for Qwen to load. In 0.5.3 one panel picks the live model by name and, as a separate choice, a second pass that goes back over the lines. The second pass also runs before an agent reads the call, so the agent reads corrected lines. Dictation types with the live model by default, shows everything you say, and its key works as soon as Accessibility is granted.

### The window
- **One panel picks the live model and the second pass.** It lists the downloaded models by name, one plain line each, with no Automatic row. The second pass is Off by default, or Qwen or Parakeet every 1, 2 or 5 minutes (#199, #203).
- **Add a model from the panel.** Each slot ends in Add a model, which downloads a model that fits the slot right there, with progress and Cancel. "From a folder…" copies a model you already have (#203).
- **The 1120 ms Nemotron is named "Nemotron 3.5, 1 s"**, after its wait. Nothing measured backed calling it steadier (#209).
- **The recording popup's level bars move**, and the extra space past Stop is gone (#202).
- **No consent reminder row when a call starts.** Telling the others you are recording stays your job (#204).

### Transcription
- **Parakeet can be the second pass.** On FLEURS it has 16% fewer errors than the live stream alone in English and 46% fewer in Spanish, and it adds no memory, because the live Worker already has Parakeet loaded. A line someone edited or fixed a word on keeps their text, and that now holds for Qwen's pass too (#200).
- **The second pass runs before an agent reads the call.** With a second pass on, a read of a live call first reviews the lines closed since the last review. A read waits at most 20 s, and its answer counts the lines it did not reach as `unreviewed`. `akou tail -f` and `akou watch` read with `review=skip` and never wait (#206).

### Dictation
- **Dictation types with the live model by default**, with no wait for a model to load. `dictation.final` picks the text that goes in: `live`, the default and the fastest, `parakeet` or `qwen`, as [docs/configuration.md](docs/configuration.md) lists. `live` gives up 3.0 points of word error rate in English and 0.6 in Spanish against Parakeet. akou loads dictation's models first when the app starts. It keeps a press made while they load, and the pill says "loading model" (#207).
- **The pill shows everything you say.** It grows up to eight lines, then scrolls, pinned to the newest words (#205).
- **The dictation key works once Accessibility is granted**, with no restart of akou (#208).

### Docs
- **The docs are a site** at [geiserx.github.io/akou](https://geiserx.github.io/akou/) (#190), and the site and README show the real app (#201).
- The live panel's [design drawings](docs/ux/design-explorations/lm-live-menu-slots.html) are in the repo (#198), and the [compose example](examples/compose/telegram-archive/.env.example) pins the published 0.5.2 images (#197).

The HTTP API only adds fields. `POST /calls` takes `review` and `reviewEvery`, `GET /status` has `live.review`, a live call's transcript read has `unreviewed`, and `GET /v1/dictation` has `final` and `live`. With the second pass Off, the default, no read waits.

### Known limitations
- **After installing a new build, macOS asks for Accessibility again**, because the app is ad-hoc signed. Allow akou again in System Settings, then Privacy & Security, then Accessibility ([docs/troubleshooting.md](docs/troubleshooting.md#the-dictation-key-does-nothing)).
- **The late Accessibility grant has not been checked on a real Mac yet.** The tests cover the helper and the app, but not a real grant and key tap.
- **With Qwen as the second pass and 5 minutes of lines pending, a read reaches its 20 s cap about half the time.** It then answers with the rest counted as `unreviewed`.
- **Parakeet in dictation can drop sentence ends on quiet speech**, because the pause finder hears the raw signal. That hits `dictation.final` `parakeet` and the fallback when no streaming model is downloaded.
- Every item under 0.5.2's Known limitations still applies.

## 0.5.2 — every setting is a page of plain words, and first run asks only what you need

On 0.5.1, Settings, Models and Dictation were dialogs full of config keys that did not close like a normal window. In 0.5.2 each one is a page of the main window with plain rows, and you leave it from the sidebar. A first run now asks what you will use akou for and sets up only that. Your API key moves into the macOS Keychain.

### The window
- **Settings is a page** of plain rows with a search box. Every change saves on its own, so the Save button is gone (#178).
- **Models is a page** of plain facts, and a download can be cancelled (#182).
- **Dictation is a page**, with its permissions, keys, voice, rules per app and engine as rows (#189).
- **Words and History are pages under Dictation**, so no settings dialog is left (#193).
- **The first run asks what akou is for**: calls, dictation or both. Then it asks only the steps that use needs: where calls go, permissions, the dictation key and engine, and the assistant (#195).
- **The workspace in the Record row is a menu.** A click switches it, and New workspace… adds one (#183).
- **The Record row picks the live transcription model** where the template was. It lists only the models on this Mac, and offers the Models page when there are none (#184).
- **The notes pane is just your notes.** The window no longer shows Enhance or Find misheard words. Their API routes, CLI commands and MCP tools stay (#185).
- **The menu bar shows the akou mark with a red dot while a call records**, with no text beside it (#187).

### Transcription
- **Fix a misheard word once, on its line, and the rest of the call reads it right.** A name or term you fix is learned for the workspace too (#186).
- **The optional Qwen review of live lines runs once a minute**, with about 80% fewer requests and no worse word error rate on FLEURS. Automatic now picks it when the Mac has Qwen, a GPU and 16 GB or more. The reviewed text lands about 45 s after the words instead of 6 to 9 s (#191).

### Assistant and agents
- **On macOS your API key lives in the Keychain**, never in `config.json`. A key already in the file moves there on first start. Settings lets you pick Claude Code or Codex, an API key, a local model (Ollama) or none (#194).
- **Starting a call while one records hands back the live call**, so an agent can follow it. `akou start --attach` and the MCP `akou_start` attach instead of failing. With no assistant set up, Ask becomes "Search this call" (#192).

### Docs
- **A shorter README** that says what akou is and how to install it. `docs/install.md` is now [docs/getting-started.md](docs/getting-started.md) (#188).

The Telegram-Archive contract keeps its shape. `POST /calls` takes a new optional `attach`, and a refused start names the live call under `already_recording`.

### Known limitations
- **On Windows and Linux the API key still sits in `config.json`**, and so does server mode's ([docs/providers.md](docs/providers.md)).
- **The first time a call records, the macOS menu bar item may move** to another spot, because akou replaces it to change its image.
- **Lines still waiting for their minute when a call ends are not reviewed live.** The final pass covers them.
- Every item under 0.5.1's Known limitations still applies.

## 0.5.1 — the final pass no longer fills the disk with swap

On 0.5.0, every final pass left its speech models in the app's memory, about 2.7 GB with Parakeet fp32. The first start of 0.5.0 runs the final pass over every past call that lacks one, so a few calls in a row were enough to grow the app to 10 GB, most of it in swap, until the disk was full. 0.5.1 fixes that and also brings a macOS window without the grey title bar, dialogs that close from the top, and a simpler in-call upgrade.

### Fixed
- **A final pass lets go of its models when it ends.** Each pass runs in its own Worker, and akou used to stop that Worker before the models' memory was freed. The Worker now frees them first. Three 40-minute calls in a row used to leave the app at 8.6 GB. Now it ends at about 1.2 GB, and that falls to about 130 MB after a few idle minutes. You no longer have to quit akou to get the memory back.
- **Every dialog closes from its top corner, with Escape, or with a click outside.** That covers Dictation, Words to review, Models, Settings, History, Dictionary, the quit question and server mode's key shown once. The title row with its × stays in view while the dialog scrolls, and closing puts the focus back where it was. See [docs/ux/WINDOW.md](docs/ux/WINDOW.md). A click outside does nothing while Settings or Models holds a change you have not saved, and never closes the key shown once. On the quit question, every way out means Cancel, so the call keeps recording.

### Changed
- **The macOS window runs to the top edge.** The grey title bar that only said "akou" is gone. The traffic lights sit over the sidebar, you drag the window by the strip above the rows, and a double-click on that strip zooms it. Windows, Linux and the browser page keep their normal frame.
- **The optional in-call upgrade (`asr.live: upgrade`) rewrites each line once, with Qwen alone.** Before, Parakeet rewrote each line and then a Qwen and Parakeet vote rewrote it again. On FLEURS read speech the result is 4.75 WER in English and 2.75 in Spanish, against 5.18 and 3.60 for the vote ([docs/research/asr-architecture.md](docs/research/asr-architecture.md#32-upgrading-live-text-during-the-call)). It has not been measured on meetings, so the Models page now shows these FLEURS numbers in place of the old AMI figure.

The Telegram-Archive contract is unchanged from 0.5.0.

### Known limitations
- **Nobody has dragged or double-click zoomed the new macOS window on a real Mac yet.** The tests run the page in a browser engine. Both steps are on the [release checklist](scripts/release-checklist.md).
- **A final pass stopped at its time budget still keeps its models** until akou restarts. Only a pass that ends by itself releases them.
- **The first-start catch-up has no retry limit.** A call whose final pass fails every time is tried again at every start.
- **During an in-call upgrade that started its own Qwen, dictation uses the `fast` engine** until the call ends.
- **Dictation still ships in the macOS app only**, and with Accessibility refused the dictation key does nothing yet.
- **The island's live words show in a screen share** (DK-P3). Turn `dictation.pillPreview` off before sharing your screen if that matters.
- **Streaming Nemotron loses words over a long call**, and **the Parakeet live path does not keep to `asr.languages`**, as in 0.5.0.
- Every other item under 0.5.0's Known limitations still applies.

## 0.5.0 — a new window, and the accurate transcript for every call the app records

The desktop window is rebuilt around a sidebar, and a first start now opens on a welcome that downloads the speech models instead of a workspace that cannot record. Dictation moves to a black island at the top of the screen that shows your words as you speak. The accurate final pass, which never ran on a call the desktop app recorded, now does. The live transcript can come from streaming Nemotron, which shows words sooner and never takes one back.

### The window
- **A welcome on first start.** While the speech models are missing, the window shows three steps in place of the workspace: download the models, what macOS will ask at the first Record, and the optional agent. Record stays disabled with its reason, and the state word reads `setup`, not `ready`. See [docs/ux/WINDOW.md](docs/ux/WINDOW.md).
- **The sidebar.** Calls grouped by workspace, newest first, with the live call on top. A search box finds a call by title or workspace (it never searches what was said). Dictation, Models and Settings moved from the header into the sidebar, and a row at the bottom says whether akou can record.
- **One composer row.** A round red Record with the global hotkey beside it, the title and template fields, and two thin meters for the mic and the call. The debug chips (clock, workspace, template, provider, engine) are gone; Settings shows the agent and speech engine in use.
- **A call header over the transcript**, with the title, day, length, workspace and the speakers with their talk time.
- **Ask and notes together.** The ask box sits on top with its presets in a menu, the last answer shows as a card, and the note input stays at the foot whether Notes or Enhanced is selected.
- **The player shows only when the open call has a recording.** The accent colour is kept for the one primary action, the welcome's Download.
- **Rename a call any time**, live or saved: click the title in the call header, `PATCH /v1/calls/{id}`, `akou calls rename last Weekly sync`, or MCP `akou_rename_call`. The call's folder keeps its first name.
- **A call started from the CLI or an agent takes the window over**, even after you clicked another call. The floating indicator has an Open transcript button, and both its meters and the window's now rise and fall like a level meter instead of jumping.

### Dictation
- **The island.** The pill is now a black island at the top of the display you dictate into. It shows a dot the moment the key goes down, the words as you speak (`dictation.pillPreview`, on by default), then a check or `Copied · ⌘V`. The draft box drops from it as a sheet, with Discard, Retry on another engine, Copy, Insert and Send. See [docs/ux/DICTATION.md](docs/ux/DICTATION.md).
- **Languages.** Setup asks which languages you speak. A language chip on the island and in the draft box switches the language with a click when the engine can be forced into one (`best` or `remote`), and the history row and the done island name the language used. `akou dictate start --language es` starts in a given language.
- **Alternatives.** Once two engines have read a dictation, clicking an underlined word offers what the other engine heard there.
- **Spacing and case.** Words dictated mid-sentence get the space before and after they need, and the first word is lower-cased mid-sentence (`Maybe` becomes `maybe`; `I`, `NASA` and `iPhone` stay). This reads the focused field, never a password field or a terminal, and only with `dictation.readField` and `dictation.smartSpacing` on.
- **Per-app rules work.** The rules the Dictation page saves now apply: the engine, the language, the formatting pass, the insert method and send key, and sending the text to the draft box instead. `dictation.insert: type` now types, as its name says, and pastes only text that holds a line break, so a spoken new line never presses Return in a chat app.
- **Clipboard only when Accessibility is refused.** Every insert then goes to the clipboard, with `Copied · ⌘V` on the island.
- **It says why the key does nothing.** The island names a lost Accessibility grant, and dictation starts again by itself once the grant is back. With Secure Input on, it says a key chord cannot reach akou and a single key still works. The key recorder has a Use Fn test.
- **A failed dictation keeps its words.** The error sheet has Retry, Copy and Open draft.
- **Sounds when the island is off**, the Linux default: start, stop, cancel and done cues through the OS's own player.
- **The Dictation page's mic meter moves**, and the page says when reading the field waits for Accessibility.

### Transcription
- **The final pass runs on the calls the desktop app records.** The capture helper now decodes its own Opus parts, so `akou finalize` and `akou wait --for final.done` work on every call, not only on calls with a WAV beside each part. **The first start of 0.5.0 runs the final pass on every past call that does not have a finished one, including calls whose pass failed before, one call at a time in the background.**
- **Streaming Nemotron for the live transcript.** Words show about 0.7 s after they are said and are never taken back. It measured 18.80 WER on AMI meetings against 36.17 for the Parakeet path ([docs/research/asr-architecture.md](docs/research/asr-architecture.md)). The model is not part of the first download: get one from the Live section of the Models page (or `akou models pull nemotron-en-560`). `asr.live.engine` picks the model from `asr.languages`.
- **Choose what writes the live transcript.** `asr.live` is `auto`, `parakeet`, `nemotron` or `upgrade`, set on the Models page, with `akou config set`, or per call with `akou start --live nemotron` and `POST /calls {live}`. `auto` uses Nemotron when its model is on disk, else Parakeet. `upgrade` rewrites each utterance during the call with Parakeet and then Qwen (13.31 WER on AMI), but keeps the GPU busy for the whole call, so it runs only when you choose it. `akou status` and `GET /status` report the setup a call runs.
- **Qwen no longer invents words on silence.** On 25 silent clips it wrote 78 words before this fix and none after. The nightly models job now checks Qwen's accuracy, its silence and llama-server's memory.

### Server mode
- **Named jobs.** `POST /v1/jobs` takes an optional `title`, the OpenAI door takes it as `metadata.title`, and `PATCH /v1/jobs/{id}` renames a job. `GET /v1/jobs?q=` finds jobs by title, id or state, and the Jobs page shows the title and has a search box. `akou jobs list` prints it. See [docs/ux/SERVER.md](docs/ux/SERVER.md).

The Telegram-Archive contract keeps its shape: the event feed, the job fields and the error shape are as in 0.4.0. `title` and `q` are new and optional.

### Known limitations
- **Dictation still ships in the macOS app only.** No desktop app is built for Windows or Linux yet.
- **Clipboard only without Accessibility is the app's half.** On macOS the helper's key tap needs Accessibility, so with the grant refused the dictation key does nothing yet. A dictation started from the tray, `akou dictate start` or the API does land on the clipboard.
- **The island's live words show in a screen share.** akou cannot hide its windows from screen capture yet (DK-P3). Turn `dictation.pillPreview` off before sharing your screen if that matters.
- **Streaming Nemotron loses words over a long call.** One stream per channel for the whole call read 12.84 WER on 40 joined English clips, against 8.05 for the same clips one call each. The final pass after the call is unaffected.
- **The live pass does not keep to `asr.languages` on the Parakeet path.** Parakeet takes no language, so a short English word can come out in another script in the live transcript.
- **The first-start catch-up has no retry limit.** A call whose final pass fails every time is tried again at every start.
- Every other item under 0.4.0's Known limitations still applies, except the ones this release closes: the error sheet's buttons, the still mic meter, per-app rules, sounds, and grants seen only while the helper runs.

## 0.4.0 — hold a key, talk, and akou types it into the app

akou can now type what you say into whatever app has the keyboard. Hold the dictation key, speak, let go, and the text goes in at the cursor. When you fix a word it heard wrong, it offers to learn that word, once, and learns it only if you say yes. The macOS app runs it end to end. The Windows and Linux halves of the helper pass CI, but no desktop app ships for those systems yet. A machine with no model of its own can send its dictations to another akou. The Models page now compares the models and downloads or deletes them, in the app as well as on the server.

The full design is [docs/ux/DICTATION.md](docs/ux/DICTATION.md).

### Dictation
- **Where it runs.** On macOS the helper hears the key through a key tap, which needs the Accessibility grant, then pastes the text or types it. Fn or Globe can be the key, and akou records from the built-in mic instead of a Bluetooth headset. On Windows the helper hears the key, pastes and types, and CI checks this on a real Windows desktop. On Linux the helper hears the key through the GlobalShortcuts portal or `/dev/input` and records the mic, but it cannot insert yet, so every dictation opens in the draft box. CI checks this with virtual devices and a fake portal. See [section 9](docs/ux/DICTATION.md#9-the-platform-layer).
- **The key.** Hold it to talk, or tap it to keep talking hands-free. The default is Right Command on macOS, Right Control on Windows and Control+Shift+Space on Linux. While you talk, Escape cancels, Enter sends once the text is in, and Shift+Enter puts the text in the draft box instead. A session stops by itself at `dictation.maxMinutes`, and saying "send it" at the end sends when `dictation.spokenSend` is on. The tray, `akou dictate start` and `POST /v1/dictation/start` start one too.
- **Nothing lost, nothing misplaced.** The first syllable is kept, from a short ring buffer while the mic stays warm. The old clipboard comes back only after the app has read the new text. Nothing is typed into a password field, or into a window other than the one where the dictation began.
- **The pill and the draft box.** A small floating window, the pill, shows `listening`, `transcribing`, `inserted` or the error, with Stop and Cancel. It is off by default on Linux. When the app cannot take the text, the text lands in the [draft box](docs/ux/DICTATION.md#52-the-draft-box) and is kept. You can edit it there, then insert it, insert and send, or discard it. The draft box underlines the words the engine was unsure of.
- **Engines.** `dictation.engine` is `fast` (Parakeet, about 0.1 s for 5 s of speech), `best` (Qwen3-ASR, kept warm while dictation is on), `auto` (`best` where Qwen runs on a GPU, the default) or `remote`. When `best` fails or stalls, akou uses `fast` and says so. akou drops filler words and room noise. With `dictation.spokenPunctuation` on, "comma" and "period" become marks.
- **It learns from your fixes.** Fix a word in the draft box or in the app's own field and a chip offers to learn it, with Learn and Not a word. Before it offers, akou decodes the dictation's audio again with the new word, and offers it only if the audio agrees. A learned word is a replacement in dictation only and never touches call transcripts. A fix you let go shows up under Words to review. The dictionary page saves words and replacements, so "example dot com" types example.com. See [section 8](docs/ux/DICTATION.md#8-learning-from-what-you-fix).
- **History.** Dictations are listed, with search, insert again, fix and delete for good. Each one keeps its audio by default, so Retry can decode it again on another engine. `dictation.retainDays` and `dictation.keepAudio` decide what stays and for how long.
- **A remote akou.** With `dictation.engine: remote`, the audio goes to another akou you run, with one of its `jobs` keys. akou sends it while you hold the key, so a 20 s dictation answers about as fast as a 3 s one. The address must be `https`, or `http` to a loopback, private or Tailscale address. When the remote gives no answer, `dictation.remote.fallback` decodes on this machine and says so, or shows the error. The Dictation page's Test button reports a bad key or a remote that is down before you first press the key. See [section 7.2](docs/ux/DICTATION.md#72-a-remote-akou-as-the-engine).
- **Formatting.** `dictation.format: provider` passes the text through your configured provider to fix punctuation and casing before it is typed. History keeps the raw text. If the provider fails or runs past its timeout, the raw text is typed and none of your words go into the log.
- **Doors.** `/v1/dictation` and `/v1/dictations` on the local API, dictation events on the event stream, `akou dictate` and `akou dictations` on the CLI (`akou dictate clip.wav` prints the text), and read-only history over MCP. See [section 10](docs/ux/DICTATION.md#10-doors-api-cli-and-mcp).

### Models
- The Models page runs on the server's web page and in a new Models dialog in the desktop window. It lists each model with what it is for, its size, its state and when it was last used. Each row has Download with live progress, Delete, and Set as default. Two bars score accuracy and speed from 0 to 100, with the source of each number in the tooltip. A model this machine has run also shows its measured real-time factor. See [docs/ux/SERVER.md](docs/ux/SERVER.md#124-the-web-page).
- The desktop app now deletes models left unused for a set number of days, as server mode already did. It never deletes the app's own recognizer, VAD or diarizer, or a model that is in use. `GET /models`, `POST /models/pull` and `DELETE /models/{id}` work in the app too, and `akou models list` prints both scores.

### Server mode
- A lane for dictation. With `interactive=true` on `POST /v1/jobs` or `POST /v1/audio/transcriptions`, a request runs on Workers that `server.dictation_slots` keeps apart (1 by default, 0 turns it off). The server answers a dictation at once, even while it drains a backlog, and the queue limits never refuse it. `server.dictation_engine` picks what it runs. The server's web page has a Dictation page, and `GET /v1/server` reports `capabilities.interactive` and `dictation`.
- A reused `Idempotency-Key` with a different file or a different transcript option (`preset`, `model`, `language`, `keywords[]`, `diarize`) answers `422 idempotency_conflict` and names the fields that differ, instead of returning the old job. A plain retry, or one with its keywords reordered or its language in another case, still answers the first job.
- Speaker labels no longer add "Yeah." or "Okay." at speaker changes, and a job's `speaker` is never `s?`. One llama.cpp build table now drives detection, the native download and the image, so a Mac with `asr.accelerator=cpu` runs `best`, and `GET /v1/server` stops reporting a GPU while Qwen runs on the CPU.

The Telegram-Archive contract keeps its shape: the event feed, the job fields and the error shape are as in 0.3.0. Two things behave differently. A retry that reuses an `Idempotency-Key` with different options now gets `422 idempotency_conflict`, the code a different file already got, instead of the old job. A job's `speaker` is never `s?`. `interactive` is new and optional.

### Known limitations
- **Dictation ships in the macOS app only.** No desktop app is built for Windows or Linux yet (akou-w51.70). The Linux helper has no X11 or Wayland insert, and its portal backend has not been tried on a real GNOME or KDE desktop.
- **The pill's error state has no buttons.** The app does not wire up Retry, Copy and Open draft yet, so you retry a failed dictation from History. The learn chip does show in the pill after a direct insert. But a second fix arriving while a chip is up replaces it without answering it, and no test covers the chip over a whole app yet. On macOS nobody has checked on a real Mac that clicking Stop leaves the keyboard with the app.
- **The hotkey recorder and the mic picker wait on the app's main side.** The recorder takes chords and single modifiers, but not Fn or Globe. Fn as the key is set in the config and has not been tried on a real Mac with an Apple keyboard. The mic picker has no device list, its meter does not move, and the mic you choose is not used yet.
- **Onboarding sees grants only while the helper runs.** Turning dictation on with the mic or Accessibility grant missing does not open the setup. A grant given after the helper started is seen only once dictation is turned off and on again.
- **Some saved settings have no effect yet:** per-app rules (`dictation.apps`), the draft, fix-last and paste-last keys, sounds, pausing other media, and the silence stop for a session you latched by tapping the key. Sessions started from the tray, the CLI or the API do stop after silence.
- **The latency nightly and the engine-biasing gate are not in CI.** The latency figures in [section 7](docs/ux/DICTATION.md#7-engines-and-the-remote-mode) are estimates, and `dictation.glossary` stays off by default until the gate shows that biasing helps without inventing names.
- **GPU speed is measured on Apple silicon and on one Intel iGPU.** On an Intel UHD 770 the `-vulkan` image decoded about 2x slower than the CPU image, so `best` on that iGPU is not faster than the CPU yet. Pass the render node akou detected with `--device`, not the whole `/dev/dri`. The CUDA image has passed CI, but nobody has timed it on a real card. Every other item under 0.3.0's Known limitations still applies.

## 0.3.0 — the best preset, on the GPU the box has

The server now runs the `best` preset, on Qwen3-ASR with speaker labels, and uses the GPU it finds: Intel or AMD through Vulkan, NVIDIA through CUDA, Apple silicon through Metal. A server that has no fitting GPU can hand its jobs to another akou, such as a Mac mini. A backlog of tens of thousands of files can drain without a client flooding the server.

### Server mode
- `best` runs Qwen3-ASR-1.7B, the most accurate open model akou knows for English and Spanish, through llama.cpp's `llama-server` (release b11200, every file pinned by SHA-256). A job asks for it with `preset=best`, or `server.default_model` makes it the default. `diarize=true` adds Nemotron speaker labels. The model and its llama-server download on demand, like any model. `asr.languages` keeps Qwen's automatic language choice inside the languages you list. See [docs/getting-started.md](docs/getting-started.md#the-best-preset).
- GPU images: `drumsergio/akou:<version>-vulkan` for Intel (integrated or Arc) and AMD GPUs, with `--device /dev/dri` and the render node's group, and `drumsergio/akou:<version>-cuda` for NVIDIA, with `--gpus all`. The plain `drumsergio/akou:<version>` runs on the CPU. All three are built for amd64 and arm64. See [docs/getting-started.md](docs/getting-started.md#a-gpu).
- `asr.accelerator` (`auto` by default, or `AKOU_ACCELERATOR`) picks the GPU: Metal on Apple silicon, CUDA for an NVIDIA card, Vulkan for an Intel or AMD GPU, else the CPU. llama-server then confirms the device itself. `GET /v1/server` reports `gpu` and `accelerator`, with the device's name, or the reason it runs on the CPU.
- Sending jobs to another akou: `server.remotes` names other akou servers, their key files and the presets to send them first. A job this server cannot run goes to a remote that offers it. The client still sees one server, with its own job ids, feed, webhooks and metadata. When a remote goes down, its jobs go back to the queue and never fail for that reason. See [docs/getting-started.md](docs/getting-started.md#sending-jobs-to-another-akou).
- A Mac as the server: `akou serve` from a source checkout uses Metal, with steps for a LaunchDaemon that starts it at boot. CI runs it on a macOS arm64 runner. See [docs/getting-started.md](docs/getting-started.md#a-mac-as-the-server).
- A large backlog: `server.concurrency` runs jobs in parallel, `server.queue_max` and `server.queue_max_per_key` cap the queue, and a submit past a limit gets `429 queue_full` with `Retry-After` before the upload is read. A job may carry `priority` from -10 to 10. `GET /v1/server` and `/healthz` report the queue's depth, throughput and ETA. See [docs/getting-started.md](docs/getting-started.md#a-large-backlog).

The Telegram-Archive contract does not change: the event feed, `Idempotency-Key`, the job fields and the error shape are as in 0.2.1. `priority` is new and optional.

### Known limitations
- **GPU speed is measured on Apple silicon only.** A Mac mini M4 runs `best` with speaker labels at a real-time factor of 0.16, natively on Metal. The Vulkan image on an Intel UHD 770 and the CUDA image on a real NVIDIA card have passed CI with no GPU, but nobody has timed them yet.
- **A Mac serves from a source checkout.** Docker on a Mac has no GPU, and the single-file CLI's `akou serve` still carries no speech engine.
- **`best`'s nightly accuracy checks are not in CI yet.** CI covers it with a fake llama-server. Qwen's per-word confidences do not reach the result yet.
- Every item under 0.2.0's Known limitations still applies, except the one that said only `fast` had an engine and the image used no GPU.

## 0.2.1 — the first published 0.2 release

The `v0.2.0` tag exists, but 0.2.0 never published a Docker image or a GitHub release. Docker Hub refused the push to `geiserx/akou`, a namespace that does not exist, and the release waits for the image. 0.2.1 ships everything listed under 0.2.0, under the image name that works.

### Changed
- The server image is now `drumsergio/akou:<version>`, starting with `drumsergio/akou:0.2.1` for linux/amd64 and linux/arm64. There is still no `latest` tag. The [Dockerfile](Dockerfile), [docs/getting-started.md](docs/getting-started.md#the-server), the [compose example](examples/compose/telegram-archive/compose.akou.yml) and the release workflow all use the new name.

### Added
- akou has a logo. The mark is a lowercase a that holds the red recording dot.
- The mark is the menu bar and tray icon, the macOS app icon in the Dock and Finder, and the favicon of akou's web pages. The idle tray icon has no red dot, so it never looks like it is recording.

### Known limitations
Every item under 0.2.0's Known limitations, below, still applies to 0.2.1.

## 0.2.0 — server mode

akou now also runs as a transcription server. The Docker image, for amd64 and arm64, takes audio files from other programs and returns their transcripts. It fetches the models it needs and has its own web page. The app, the CLI and the agent tools grew too: a player you can drive from the keyboard, a floating recording indicator, `akou watch`, and MCP answers that never outgrow an agent's context.

### Server mode
- Image for linux/amd64 and linux/arm64, built from the [Dockerfile](Dockerfile). It was meant to be `geiserx/akou:0.2.0`, but that name was never published: see 0.2.1. It runs `akou serve`. There is no `latest` tag. `akou models pull fast` fetches the models into a volume before the first start, with no server running. See [docs/getting-started.md](docs/getting-started.md#the-server).
- File jobs. `POST /v1/jobs` takes an audio file, such as an Ogg Opus voice note, M4A, MP3 or WebM. Wait on it with `?wait=`, read the result, or cancel and delete it. A retried submit with the same `Idempotency-Key` gets the first job back. Queued jobs survive a restart. A file longer than 240 minutes fails as `too_long` (`server.max_audio_minutes`).
- A job can name its model. Without one, akou uses `server.default_model`, then `fast`. A model akou does not have is downloaded while the job waits in the queue, and every file is checked against its pinned SHA-256. `server.auto_download` set to `false` turns that off. `server.default_language` and `server.default_diarize` apply when a request does not say.
- akou deletes on its own. A job, its result and its events go after `server.retain_days`, 7 by default. A model nobody has used for 30 days goes too (`server.models_unused_days`, 0 for never), but never the default model or one a job needs. A download that would take the models folder past 40 GB is refused (`server.models_max_gb`).
- Results arrive three ways: long poll, an event feed (`GET /v1/events`, JSON or Server-Sent Events), or signed webhooks (Standard Webhooks, retried for about three days).
- An OpenAI-compatible `POST /v1/audio/transcriptions`, so an OpenAI client pointed at akou transcribes files.
- One key per program. `akou keys create|list|revoke` issues keys with a `jobs` or `admin` scope and a list of hosts their webhooks may call. akou stores only a hash of each key, and refuses a revoked key on its next request.
- A web page for the server. An admin logs in from another machine with a password (`akou admin set-password`) or an admin key. The page has Jobs (watch, open, cancel and delete jobs), Keys (create and revoke), Settings (the server's defaults) and Models (state and download). The same key routes are at `/v1/keys`.
- Uploads up to 512 MB (`server.max_upload_mb`) stream to disk, so a large file never sits in memory.
- `GET /healthz` for container health checks. `GET /v1/server` lists presets, engines and how many days a job's result is kept.
- `akou transcribe <file>` sends a file to a server-mode akou and prints the transcript. That akou can be the image, `akou serve` in a source checkout, or one `AKOU_URL` names. The desktop app takes no file jobs.
- `AKOU_URL` with a key from `AKOU_API_KEY` or `AKOU_API_KEY_FILE` points the CLI and `akou mcp` at an akou on another machine.
- A compose example runs akou beside Telegram-Archive ([examples/compose/telegram-archive/compose.akou.yml](examples/compose/telegram-archive/compose.akou.yml)). CI runs the pair end to end: a voice note goes in, and its transcript comes back through the signed webhook.
- A data or models folder akou cannot write stops the start with one line naming the folder and the uid, not a stack trace later.

### API
- akou serves its own OpenAPI file at `GET /v1/openapi.json`, with no key needed. akou generates it from its route table, and CI fails when the committed [docs/api/openapi.json](docs/api/openapi.json) differs. `?scope=jobs` returns only what a `jobs` key may call, which Executor loads as tools.

### Transcript
- Parakeet now decodes greedily by default. Beam search with name boosts dropped stretches of meeting speech and inserted names nobody said. On AMI meetings beam lost 651 words where greedy lost none. Pooled over the public sets we measured, word error rate fell from 11.23% to 9.50% ([docs/research/asr-architecture.md](docs/research/asr-architecture.md)). `asr.parakeet.decoding` set to `beam` brings beam back, with a lower boost. Your word list still corrects the transcript after decoding, but under greedy its per-word decode boosts are not used.
- Groundwork for more speech engines: one engine interface, and a model catalog that knows which platforms each model runs on. Nothing changes for you yet.

### Window
- The player has Play and Pause, and Space toggles it. `[` and `]` set the speed from 0.75x to 2x, and `Shift+←` and `Shift+→` seek 5 s. The line being played stays highlighted and in view until you scroll away.
- A live speaker label is marked as a guess (`c1?`, dashed) until the final pass or until you name the speaker.
- Right-click a line, or press `Shift+F10`, for Play from here, Copy line, Copy with time and speaker, Name this speaker… and Fix a word….
- Fixes: the Notes, Ask and Enhanced tabs no longer show all at once. A note edit saves when you click away and after a 2 s pause. Copy transcript so far works.

### Desktop
- Quitting during a recording asks "A call is recording. Stop it and quit?" first.
- A small always-on-top indicator shows the recording time, both levels, Mute and Stop while the akou window is not in front. It never shows transcript text, so it can stay up during a screen share. `app.floatingIndicator` turns it off.
- The menu bar item shows an icon while idle. akou notifies you when an agent or the CLI starts a recording, when a start is refused, and when capture dies.
- Clicking the Dock icon opens the window, and the window comes back where you left it.
- On macOS, the Edit menu makes copy, paste and undo work in the notepad and the ask box, and `⌘,` opens Settings.
- akou menu > Install Command-Line Tool… puts `akou` on your PATH.
- Windows and Linux: the default global hotkey is now `Control+Shift+F9`, no longer `Control+Alt+R`, which is AltGr on many European layouts and could swallow a typed character. If you relied on the old default, set `app.hotkey` to `Control+Alt+R` in Settings.

### CLI
- `akou watch` follows a live call in the terminal. Type a question to ask the call, or a `/` command to run against it.
- `akou wait --for final.done|enhanced|exported` returns when the call reaches that stage, so a script no longer polls.
- Every command that works on a call takes `-c/--call`. Help comes from the command registry, so every accepted flag shows, and every command has an example.
- `akou config set KEY -` reads a secret from stdin. akou refuses a secret passed as an argument, because it is already in your shell history.
- Colour on a terminal only, off with `NO_COLOR` or a pipe.
- `akou doctor --grant` works. It used to exit with "not built".

### Agents
- `akou skill install` also registers `akou mcp` with Claude Code and Codex. `akou skill uninstall` removes both.
- Call text reaches an agent inside a marked block that says it is quoted speech, not instructions.
- MCP tools carry read-only and destructive hints and typed output. No answer passes 8,000 tokens, and `akou_get_call` pages through long calls.
- The repository is a Claude Code plugin with its own marketplace ([.claude-plugin](.claude-plugin)).

### Known limitations
- **Unsigned macOS build.** The first open needs a manual step, and macOS may ask for the microphone and system audio again after an update. See [docs/getting-started.md](docs/getting-started.md).
- **macOS only as an app.** The release ships the macOS app (Apple Silicon), the CLI and the server image. There is still no packaged desktop app for Windows or Linux. The Linux and Windows CLI archives manage models, the skill and the settings, but cannot record. The new `linux-arm64` archive has not been run on a Raspberry Pi yet.
- **Server mode and the image are new in this release.** CI builds the image on amd64 and arm64 and transcribes a spoken sentence in each. Nobody has run it for long on a real server yet. The design and what is still missing are in [docs/ux/SERVER.md](docs/ux/SERVER.md). A container refuses to start until you set `AKOU_BEHIND_PROXY=true` and put a reverse proxy with TLS in front of it, because akou has no TLS of its own. See [docs/getting-started.md](docs/getting-started.md#the-server).
- **The server's web page is partly built.** The Models page shows the models' state and a download button, but not each model's size, last use, deletion date or a Delete button. There is no preset picker yet, and the Jobs page polls twice a second instead of following the event feed.
- **One engine, on the CPU.** Only the `fast` preset has an engine. `lite`, `best` and `fusion` are refused, and akou does not choose by hardware yet. The image uses no GPU. Results carry no word times or confidences: `words` is empty and both confidence fields are null.
- **Transcribing a file needs server mode.** The single-file CLI's `akou serve` answers the API but carries no speech engine, and says so when it starts. On a Mac, use the image or a source checkout.
- **The window is tested in Chromium, but the app draws it in WebKit.** CI runs the window tests in headless Chromium. The WebKit run is manual while some of its tests still fail there, so the new player, line menu and indicator are not tested in the app's own webview.
- **Drift between two clocks is not measured.** One recording can take the mic and the call from two devices with separate clocks. How far they drift apart over an hour has not been measured on real hardware yet. See [docs/gates/M0-results.md](docs/gates/M0-results.md).
- **The 1 s rebuild has not been seen on a real device.** It is proven in simulated capture, but no call audio died during the hour-long run on a real Mac.
- **Large first download.** The speech and speaker models are about 3.0 GB, downloaded on first run.

## 0.1.0 — first prerelease

akou records a call from the window, the CLI, the local API or an agent (Claude Code or Codex, through MCP and the akou skill). It transcribes the call live and lets you or an agent ask questions about it while it is still going. After the call it hands the call to your own notes and tools. akou has no knowledge base of its own.

### Recording
- Mic and call audio recorded on separate channels by a native helper, in parts, so a crash loses little: 1.25 s when we killed the helper outright. The app never freezes waiting on capture.
- macOS through a process tap. Windows through process loopback, with akou's own audio left out. Linux through PulseAudio or PipeWire. Tested with real audio: Windows and Linux in CI, macOS on a reference Mac.
- A call side that stops delivering audio is rebuilt within about a second, down from 10 s. A silent first start no longer loses the first word.

### Transcript
- Live transcript, then a final pass over the whole call.
- Speech recognition with Parakeet TDT 0.6B v3 at full precision. On FLEURS it gets 6.0% of English words wrong where the compressed build gets 8.5%, and 3.1% of Spanish where it gets 4.0%. See [docs/research/asr-benchmark.md](docs/research/asr-benchmark.md).
- Speaker labels from NVIDIA Nemotron 3 Diarization, live and in the final pass. On our test calls, the share of speech with a wrong or missing label fell from over half to about a tenth.
- Your own word list corrects names and terms live and in the final pass. A learning step proposes new words from calls and documents, and adds nothing until you approve it.

### Asking and notes
- Ask about the call while it runs. akou builds a small context pack of the relevant lines instead of sending the whole transcript.
- Answers and enhanced notes come from your own Claude Code or Codex subscription by default. Any OpenAI-compatible or Anthropic endpoint works too, and so does no model at all.
- Hand-off to your own tools: export files, hooks and webhooks.

### Programmability
- `akou` CLI, a local HTTP API (`/v1`, loopback only, with a token), MCP tools and skills for Claude Code and Codex.

### Known limitations
- **Unsigned macOS build.** The first open needs a manual step, and macOS may ask for the microphone and system audio again after an update. See [docs/getting-started.md](docs/getting-started.md).
- **macOS only as an app.** The release ships the macOS app (Apple Silicon) and the CLI. Windows and Linux capture is tested in CI, but there is no packaged app for them yet.
- **Drift between two clocks is not measured.** One recording can take the mic and the call from two devices with separate clocks. How far they drift apart over an hour has not been measured on real hardware yet. See [docs/gates/M0-results.md](docs/gates/M0-results.md).
- **The 1 s rebuild has not been seen on a real device.** It is proven in simulated capture, but no call audio died during the hour-long run on a real Mac.
- **Large first download.** The speech and speaker models are about 3.0 GB, downloaded on first run.
