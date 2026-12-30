---
title: "Install on macOS or Linux and record your first call"
description: "Download the macOS or Linux app, get the speech models, allow the microphone and system audio, and record a first call. Also how to uninstall."
---

# Getting started

akou runs on Macs with Apple silicon and macOS 14.4 or later, and on [Linux](#linux) on 64-bit Intel, AMD and ARM computers. Every release on the [releases page](https://github.com/GeiserX/akou/releases) has these files:

| File | What it is |
|---|---|
| `akou-<version>-macos-arm64.dmg` | The app, to drag into Applications |
| `akou-<version>-macos-arm64.zip` | The same app, zipped |
| `akou-<version>-linux-x64.deb`, `akou-<version>-linux-arm64.deb` | The app for Ubuntu 24.04 or newer and Debian 13, from 1.9.0 |
| `akou-<version>-linux-x64.rpm`, `akou-<version>-linux-arm64.rpm` | The app for Fedora, from 1.9.0 |
| [`akou-bin`](https://aur.archlinux.org/packages/akou-bin) on the AUR | The app for Arch Linux on x64, from 1.9.0. Not a file of the release: the package downloads the `.deb` and repacks it |
| `akou-cli-<version>-darwin-arm64.tar.gz` | The `akou` command line for macOS |
| `akou-cli-<version>-linux-x64.tar.gz`, `akou-cli-<version>-linux-arm64.tar.gz`, `akou-cli-<version>-windows-x64.zip` | The command line alone, for Linux and Windows. It can manage models, the skill and the settings, but cannot record |
| `akou-diarize-<version>-darwin-arm64.tar.gz` | The speaker-label helper on its own, for a server run from a source checkout on a Mac ([server.md](server.md#a-mac-as-the-server)) |
| `SHA256SUMS` | A checksum for every file above |

To check a download, put it next to `SHA256SUMS` and run:

```sh
shasum -a 256 -c SHA256SUMS --ignore-missing
```

## The app

1. Open the DMG and drag akou into Applications. Or install it with Homebrew: `brew install --cask geiserx/akou/akou`, then go on from step 2.
2. Open akou. The first open takes a few seconds while the app unpacks itself in place.

### Signed and notarized

Since 0.6.1 the app and the `akou` command line are signed with a Developer ID and notarized by Apple, so macOS opens them like any other app. The `SHA256SUMS` check above confirms the file matches the published checksum; `gh attestation verify <file> -R GeiserX/akou` confirms this repository's release workflow built it.

0.6.0 and older carry an ad-hoc signature only, and macOS refuses their first open:

- On macOS 14, Control-click akou in Applications, choose Open, then Open again.
- On macOS 15 and later, open System Settings after the refusal, then Privacy & Security. Near the bottom it says akou was blocked. Click Open Anyway and confirm with your password.

## Linux

1. Download the `.deb` (Ubuntu, Debian) or the `.rpm` (Fedora) and open it with your software app. Take `x64` for an Intel or AMD computer and `arm64` for an ARM one. Or use a terminal, in the folder you downloaded it to:

    ```sh
    sudo apt install ./akou-*-linux-*.deb   # Ubuntu, Debian
    sudo dnf install ./akou-*-linux-*.rpm   # Fedora
    ```

    On Arch Linux, install [`akou-bin`](https://aur.archlinux.org/packages/akou-bin) from the AUR instead, with your AUR helper (`paru -S akou-bin`, `yay -S akou-bin`) or by hand:

    ```sh
    sudo pacman -S --needed base-devel git
    git clone https://aur.archlinux.org/akou-bin.git
    cd akou-bin
    makepkg -si
    ```

2. Open akou from the applications menu, or run `akou open`.

The package manager installs what the app needs, WebKitGTK and GTK among it. The `akou` command comes with the package. Linux asks for no microphone or system audio permission.

**Where it runs.** Ubuntu 24.04 or newer, Debian 13 and Fedora, on x64 and arm64, and Arch Linux on x64, with PipeWire or PulseAudio. Older systems, such as Debian 12 and Ubuntu 22.04, have an older C library, and their package manager refuses the package.

**Memory.** Use a computer with 6 GB or more. With less, akou may freeze during a call, or Linux may close it. The window then says **Low memory** at the bottom of the sidebar, and the step that downloads the speech models says so before you download them.

**What has been tested.** Every release is installed in clean containers: the `.deb` in Ubuntu 24.04, Ubuntu 26.04 and Debian 13, the `.rpm` in Fedora. The arm64 files are tried in Ubuntu 24.04 and Fedora. In each one the window opens, a call records the microphone and the call audio on their own sides, the live and the final transcript are right, and akou quits. The containers use a virtual display and virtual sound devices. The Arch package is built from the same `.deb` and goes through the same test in an Arch container. A release does not wait for that test. When it fails, the AUR keeps the version before until it is fixed. We also used the app on real Hyprland, sway, GNOME and Plasma sessions at 150%, in a virtual machine. akou has not been tested yet on a Linux computer with its own screen, graphics card and sound card. If something is wrong on yours, please [open an issue](https://github.com/GeiserX/akou/issues).

**No icon in the top bar.** GNOME shows no tray icons by default. You can do everything from the window, and **Settings** has **Quit akou** at the bottom. To see the tray icon, install the [AppIndicator extension](https://extensions.gnome.org/extension/615/appindicator-support/). Ubuntu includes it.

**The record shortcut on Wayland.** On X11, `Ctrl+Shift+F9` starts and stops a recording from any app. Most current desktops use Wayland, where akou cannot listen for a shortcut. Settings says so there. Add a shortcut in your desktop's keyboard settings that runs this command:

```sh
sh -c 'unset AKOU_URL; akou stop || { [ $? = 3 ] && akou start; }'
```

It starts a recording, or stops the one that is running.

**The window on Wayland.** On GNOME and KDE the akou window runs through XWayland, which both install by default. On other Wayland desktops, such as Hyprland and sway, it runs on Wayland itself, because those stretch an XWayland window at 125% or 150% and its text comes out ragged. To choose yourself, start akou with `GDK_BACKEND=x11` or `GDK_BACKEND=wayland` in its environment.

**Updates.** The Linux app does not update itself. **New versions** at the bottom of Settings opens the latest release. Quit akou, then install the new package over the old one. On Arch, update `akou-bin` with your AUR helper, or with `git pull` and `makepkg -si`: the files **New versions** shows are for the other systems. The AUR gets a new version a few minutes after the release.

**Dictation** is supported on macOS only. It has not been tested in the Linux app.

## The speech models

akou transcribes on your Mac, with speech models it does not ship. The first time the window opens it shows a card: **Download speech models**. It is one download into `~/Library/Application Support/akou/models` of the models your setup uses: the voice-activity model, the two speaker models (Nemotron 3 Diarization and TitaNet), and the speech models. On a Mac with a GPU and 16 GB of memory those are streaming Nemotron for the live transcript and Qwen3-ASR with its llama-server for the transcript after the call, about 3.7 GB in all. With less memory, Parakeet does both, about 3.0 GB. With `asr.diarizer` set to `embeddings`, pyannote takes Nemotron 3 Diarization's place. Parakeet stays one Download away on the Models page, and any model no setup uses can be removed there. Every file is checked against a SHA-256 written into akou's code, and a file that does not match is thrown away. Nothing else is sent anywhere.

From a terminal it is the same download, with progress per file:

```sh
akou models pull
```

On a machine without internet, copy the files from another machine and run `akou models import DIR`. `akou models list` shows what is there. The files and their checksums are listed in [src/main/asr/models.ts](https://github.com/GeiserX/akou/blob/main/src/main/asr/models.ts).

Until the models are there, akou does not start a recording: `akou start` answers `503 models_missing` and says to run `akou models pull`. If you need to record right away, `akou start --without-models` records the audio only, with no live transcript.

## Permissions

The first time you record, macOS asks two questions: may akou use the **microphone**, and may it record **system audio** (the other side of the call). Answer Allow to both. Both grants belong to the akou app, whichever way you started the recording.

**After an update, macOS should keep the grants.** macOS remembers a grant for an app by its signature, and every release since 0.6.1 carries the same Developer ID. That an update between two signed releases keeps them is still to be checked on hardware. Coming from 0.6.0 or older, which were ad-hoc signed, macOS treats the update as a different app and asks once more. If a recording after an update is silent on one side, open System Settings, then Privacy & Security, then Microphone or Screen & System Audio Recording, remove akou with the minus button, and record again so macOS asks.

## The command line

The app is all you need to record. The `akou` command lets you and your coding agent drive it from a terminal.

With the app installed, the quickest way is the akou menu: **Install Command-Line Tool…** links the app's own `akou` into `/usr/local/bin`. macOS asks for your password only when that folder needs it. Open a new terminal and run `akou --version`. The link follows the app, so an update updates the command too.

Without the app, use the release archive for your system. On a Mac:

```sh
tar -xzf akou-cli-<version>-darwin-arm64.tar.gz
mkdir -p ~/.local/bin
mv akou-cli-<version>-darwin-arm64/akou ~/.local/bin/
akou --version
```

On Linux the app's package already includes the command. For the command alone it is the same with `linux-x64` in place of `darwin-arm64`. On Windows, unzip `akou-cli-<version>-windows-x64.zip` and move `akou.exe` into a folder on your `PATH`.

`~/.local/bin` must be on your `PATH`. The macOS binary is signed and notarized, so it runs even when a browser downloaded it. For 0.6.0 and older, which macOS refuses to run after a browser download, clear the download mark once:

```sh
xattr -d com.apple.quarantine ~/.local/bin/akou
```

If the app is not running, a command that needs it opens `/Applications/akou.app` (or `~/Applications/akou.app`), or the installed Linux app, in the background, with no window. `akou doctor` checks the setup: settings, the token, the models, the capture helper and the local API. The capture helper ships inside the app, so doctor asks the running app about it; with the app closed that line is a warning, not a failure.

To let Claude Code or Codex start, follow and question your calls, install the akou skill or the Claude Code plugin: see [Agents and the command line](agents.md).

## The server

akou also runs as a self-hosted transcription server in Docker. See [Server mode](server.md).

## Uninstalling

1. If you turned on "Open at login", turn it off in akou's Settings first, or delete `~/Library/LaunchAgents/io.github.geiserx.akou.login.plist`.
2. Quit akou: `akou quit`, or "Quit akou" in the menu bar item.
3. Delete `/Applications/akou.app` and the `akou` command, if you installed it: `/usr/local/bin/akou` from the menu (`sudo rm /usr/local/bin/akou` if the folder is root's), or `~/.local/bin/akou` from the release archive.
4. Delete what akou keeps for itself:
   - `~/.config/akou`: settings, vocabulary and the API token;
   - `~/Library/Application Support/akou`: the speech models;
   - `~/Library/Application Support/io.github.geiserx.akou`, if it is there: the app's unpacking and update folder.
5. Your recordings are in `~/Recordings/akou` (or the folder you chose). Keep or delete them as you like.
6. To remove the grants, open System Settings, then Privacy & Security, and remove akou from Microphone and from Screen & System Audio Recording.

On Linux, turn off "Open at login", quit akou, and run `sudo apt remove akou` or `sudo dnf remove akou`. Your recordings are in `~/Recordings/akou`, or in the folder that `recordings.root` names in `~/.config/akou/config.json`. If you chose a folder inside one of the three below, move your recordings out first. Then delete `~/.config/akou`, `~/.local/share/akou` (the speech models) and `~/.local/share/io.github.geiserx.akou`.

## Your first call

1. Open akou.
2. On the first screen, pick **Calls** or **Both** (Both adds dictation), and continue.
3. At **Speech models**, click **Download speech models** and wait until it says the models are ready.
4. Finish the setup, then click **Record**.
5. Allow the microphone and system audio when macOS asks.
6. Speak for ten seconds, then click **Stop**.

It worked when the sidebar lists the call and the transcript shows your words with your name from Settings.
