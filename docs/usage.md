---
title: "Record a call, read the live transcript and take notes"
description: "How the window works: record a call, follow the live transcript, name speakers, take timed notes, ask questions, play it back, or transcribe a file."
---

# Usage

akou is one window with three columns: your calls on the left, the transcript in the middle, and Ask and your notes on the right. Everything here also exists on the command line and the local API, so what you do in the window and what your agent does land in the same call. See [Agents and the command line](agents.md).

![A saved call: the sidebar lists the calls by workspace, the header shows three speakers with their talk time, the transcript has a time and a name on every line, and the notes sit on the right](images/screenshots/calls.png)

## The first run

The first time akou opens, it asks what you will use it for: **Calls**, **Dictation** or **Both**. It then asks only the steps that choice needs: where calls go, the permissions, the dictation key and engine, the speech models and the assistant. The models step downloads the speech models once, about 3.0 to 3.7 GB by what your Mac runs, and Record stays disabled with its reason until they are on disk. **Run the setup again** in Settings brings the same steps back. See [Getting started](getting-started.md).

## The sidebar

- **Calls**, grouped by workspace, newest first, with the live call on top. Each row shows the title, the day and the length.
- **Search calls** finds a call by its title or workspace. It never searches what was said: that belongs to the system you hand calls to ([Hand-off to your knowledge system](knowledge-handoff.md)).
- **New workspace** adds a workspace. A call recorded into a new workspace also creates it.
- **Dictation**, **Models** and **Settings** open their pages in the window. You leave a page from the sidebar.
- The row at the foot says whether akou can record: **Ready · Runs on this Mac**, or what is missing, such as **Models missing · Set up**.

## Recording a call

The Record row at the top holds everything a new call needs:

- the **workspace** menu, which also offers **New workspace…**;
- the **call title** (optional; you can rename the call later);
- the **Live:** menu, which picks the model that writes the live transcript from the models on this Mac, and offers the Models page when there are none;
- the **Mic** and **Call** meters, one for each side of the call;
- **Record**, with its shortcut beside it. The default is `Option+Command+R`, and it works from any app; Settings changes it.

![A call being recorded: the elapsed time, the microphone and call meters, Stop, the live transcript, the notes already added and another one being typed](images/screenshots/recording.png)

While a call records, the row shows **REC**, the elapsed time, **Stop**, and buttons to mute your microphone and to pause. While the akou window is closed or minimized, a small floating bar shows the time, the levels, Mute, Ask and Stop. It carries no transcript text, so it can stay up during a screen share; Settings turns it off (**Floating bar while recording**).

When an agent starts a call (`akou start`, the MCP tool or the API), akou shows its window on that call, in front, on the desktop you are on, without taking the keyboard from the app you are typing in. Settings turns this off (**Show akou when an agent starts a call**). A start from the window, the menu bar's Record or the shortcut leaves the window as it is.

The first Record asks macOS for the microphone and for the system audio of the call. See [Permissions](getting-started.md#permissions).

## The call header and the transcript

Over the transcript, the header shows the call's title, day, length, workspace and number of lines, and a chip for each speaker with their talk time. Click the title to rename the call, live or saved; the call's folder keeps its first name. **Copy transcript** copies the transcript so far as Markdown, and **Share** turns on a read-only live link to the call on your own network (off until you turn it on; `share.bind` in [Configuration](configuration.md#share) picks the network).

Every line of the transcript carries its time of day and its speaker. Lines still being spoken are drafts and change as more audio arrives; after the call, the final pass rewrites the transcript with its accurate model and labels the speakers again. While you scroll back during a call, **Back to live** returns to the newest line; on a saved call the same button reads **Back to the end**.

Right-click a line, or press `Shift+F10` on it, for its menu: **Play from here**, **Copy line**, **Copy with time and speaker** (`[15:41:07 Maya] ...`), **Name this speaker…** and **Fix this line…**. A word you fix once on its line is fixed on every line of the call that has the same heard form, and a name or term you fix is learned for the workspace too.

## Speakers

A new voice shows up as `c1?`, `c2?` and so on until you name it. Click a speaker's chip, under the call's title or on one of their lines, to name them, during the call or after it. Type any name, or pick one: the menu offers the people already named in this call and the voices akou knows, and, as you type, the words you gave this call. Picking someone who already speaks in the call, shown as `Ben (c1)`, merges the two speakers under that name; from your own chip it only names your side. The same menu clears a wrong name (**Clear name**, which also forgets the voice it taught akou), merges two speakers who are really one person (**Merge into**) and splits them again.

`c?` holds the lines akou could not give to any voice. They may be from several people, so they cannot be named as one.

Your own side is labelled with the name from Settings (**Your name**). An agent can do the same with `akou name c2 Maya`.

Once you name a speaker, akou keeps a voiceprint of their voice on this Mac and names them by voice in later calls. Such a name shows dashed, with a voice mark, until you confirm it: the speaker's popover says "Sounds like Maya", with **Yes, it is Maya** and **Not Maya**. Settings > Voices lists the voices akou keeps, and renames and forgets them. See [Voices you named](how-it-works.md#voices-you-named).

## Notes

The note input sits at the foot of the right column. Type a line and press Enter: the note is stamped with the time you wrote it. Four markers set its kind:

| Start with | It becomes |
|---|---|
| `- ` | a bullet |
| `[] ` | an action item, with a checkbox |
| `? ` | an open question |
| `# ` | a section heading |

The notes read as one document in time order. Point at a note, or move to it with Tab, to see who wrote it and its time, and to edit or delete it. A click on a time shows that moment in the transcript and plays it.

Tick an action's box when it is done. Your agent can do it too (`akou note --done n0003`, `akou_note_done`). Exports and shared calls show it as done, and the people you share a call with cannot change it.

**All**, **Actions** and **Questions** above the notes choose what the list shows. If a note is hidden, a line under the list says how many are, and shows them all again.

A note added by your agent (`akou note`, `akou_add_note`) lands in the same list, with a coloured line at its left. The names above the list say whose line is whose, and how many notes each wrote.

The two **A** buttons above the notes make the text of the whole right column smaller or larger, the answers and the note input too. Drag the column's left edge to make it wider or narrower, or focus the edge and use the arrow keys; a double click brings the default width back. akou remembers both. In a small window the column gives way to the transcript first. `+` and `-` change the transcript's text only.

## Ask

The box at the top of the right column answers questions about the open call, live or saved. Its menu holds ready questions: **Catch me up**, **Was my name mentioned?**, **Decisions so far**, **Action items**, and **What did Maya say?** for each named speaker. The answer shows as a card, with the times and speakers of the lines it cites (`[15:41 Maya]`), and the excerpts it was given under it.

![An answer to a question about the call, citing the time of the line it rests on, with the excerpts it was given](images/screenshots/ask.png)

akou builds a small context from the call on your Mac and sends only that to the assistant you picked in Settings: your Claude Code or Codex, a local model, or an API with your own key. With no assistant set up, the box becomes **Search this call** and finds the exact words, with their times. See [Providers](providers.md).

## The player

When the open call has a recording, a player bar sits under the transcript: play and pause, the position, the speed, and a balance between your mic and the call. **Play from here** on a line starts at that line.

## The menu bar

akou keeps an item in the macOS menu bar: the akou mark, which turns into a filled disc with the mark cut out while a call records, with the call's elapsed time beside it (`0:23`). While a call records its menu names the call, its workspace and how long it has run, warns when the microphone or the system audio is lost, and has Pause or Resume, Stop recording and **Ask about this call…**, which opens the window with the ask box ready. It also starts a dictation, brings the window back and quits akou. **Open akou at login** is in Settings, under General. The application menu, **akou** beside the Apple menu while the window is in front, has **Settings…** and **Install Command-Line Tool…**, which puts the `akou` command on your `PATH` ([The command line](getting-started.md#the-command-line)).

![The akou item in the menu bar with its red recording dot and its menu open: Stop recording, Start dictation, Show akou, Open at login, Quit akou](images/screenshots/menu-bar.png)

## Transcribing a file

A recording you already have, a voice note or a call from another app, is transcribed from the command line. The desktop app does it on this Mac with the same models, and there is nothing to turn on first:

```sh
akou transcribe "voice note.m4a" --preset best --language es --diarize
```

The command waits until the transcript is ready and prints it; `--json` prints the whole result with times and speakers. Long audio is cut at its pauses, so a long recording works, up to 240 minutes (`server.max_audio_minutes`). `akou jobs list` shows the files transcribed this way, and akou deletes them after `server.retain_days` (7 days). M4A, MP3, Ogg and the other formats need ffmpeg on the Mac (`brew install ffmpeg`); a 16 kHz WAV does not. See [Agents and the command line](agents.md).

## Models and Settings

The **Models** page lists the speech models on this Mac with their sizes, downloads the ones that are missing, and lets you cancel a download. The live models for the Record row's **Live:** menu, such as streaming Nemotron, are downloaded from here too.

The **Settings** page is plain rows grouped by topic, with a search box at the top. Every change saves on its own. There is no account to sign in to.

**Appearance** shows each theme as a small picture of akou. Click one, or move with the arrow keys, and every open akou window changes at once. **System** follows your desktop's light or dark. The others stay as they are: akou Light, akou Dark, Catppuccin Mocha, Catppuccin Latte, Dracula, Nord, Gruvbox Dark, Solarized Light, Tokyo Night, Rosé Pine, GitHub Light and High Contrast. From a terminal, use `akou config set app.theme nord`.

![The Appearance setting: a small picture of akou in each theme, with its name below, and Catppuccin Mocha picked and on the whole window](images/screenshots/themes.png)

The rows below it set the rest: where recordings go, what a call records, the languages, the live model, the floating bar and the shortcut.

![The Settings page: the recordings folder, the workspaces, the call audio, the microphone, the languages, the live model, the floating bar and the record shortcut](images/screenshots/settings.png)

Every setting, including the ones the page does not show, is listed with its default in [Configuration](configuration.md).
