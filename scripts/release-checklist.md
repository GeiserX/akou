# Release checklist

A release is a `v<version>` tag on `main`. The [release workflow](../.github/workflows/release.yml) does the build, the checks and the publishing; this list is what a person does around it. Nothing here opens the app on a build machine: the hardware steps run on a test Mac.

## Before the tag

1. `main` is green on `ci-ok`. The tag runs no tests of its own: it waits for `ci-ok` on the tagged commit and stops unless it passed ([CI-CD](../docs/CI-CD.md) CI-19). If a known flake turned it red, rerun the failed legs of that CI run, then rerun the release's failed jobs.
2. The `TAP_PUSH_TOKEN` secret exists (`gh secret list --repo GeiserX/akou`). The tag's `cask` job pushes the Homebrew cask bump with it and fails without it, because the workflow's own token cannot push to `GeiserX/homebrew-akou` ([CI-CD](../docs/CI-CD.md) CI-25). Make it a fine-grained token with Contents read and write on that repository only. A failed `cask` job leaves the release published: add the secret, then rerun the failed job.
   The `AUR_SSH_PRIVATE_KEY` secret exists in the `release` environment (`gh secret list --repo GeiserX/akou --env release`): the private half of a key made for this job only, whose public half is in the AUR account's profile. The tag's `aur` job pushes `akou-bin` with it and fails without it (CI-32). A failed `aur` job leaves the release published too.
3. `native/akou-capture` is on `main`. Without it the workflow stops: an app without its helper cannot record.
4. Set the version everywhere, from one place:

   ```sh
   bun scripts/stamp-version.ts --set 0.1.0
   bun scripts/stamp-version.ts --check
   bun run check
   ```

   [stamp-version.ts](stamp-version.ts) writes `package.json`, `src/main/app-info.ts`, `skills/akou/SKILL.md`, `skills/akou-vocab/SKILL.md`, the compose example's `AKOU_VERSION`, and the helper's `Cargo.toml` and `Cargo.lock`. Write the version's section in [CHANGELOG.md](../CHANGELOG.md), headed `## 0.1.0`; `--check` fails without it, and the release notes start with it (CI-20). Commit both (`chore(release): 0.1.0`) and merge it to `main`.
   For a stable version (1.0.0 or later, no prerelease part), `--check` also fails until the evidence is on record ([CI-CD](../docs/CI-CD.md) CI-28). Prereleases skip both lines:
   - The terms check in [docs/providers.md](../docs/providers.md): read the current Anthropic and OpenAI terms and add a row dated on or after the day of the previous stable release. A second release on the same day needs its own reading that day, made after the first was tagged: the check compares days, so it cannot tell.
   - The gates in [docs/gates/M0-results.md](../docs/gates/M0-results.md): every gate G1 to G8 has a plain Pass verdict in the summary table; a qualified one such as "Pass (M-series half)" does not count.
5. Dry run the workflow on `main` and read every check line:

   ```sh
   gh workflow run release.yml --ref main
   gh run watch "$(gh run list --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
   ```

   The `app` job prints one `ok` line per smoke check (both `Info.plist` files, both signatures, the files beside the main process, sherpa-onnx-node loaded from the bundle, the Workers, the helper's `--from-wav` run). The artifacts are on the run page.

5. Before a stable release (1.0.0 or later), on the reference Mac: the 8-hour soak, at real time, with a busy process on every core, through the Rust helper in file mode, which writes a real Opus file and opens no device (TS-24, [TRAPS](../docs/TRAPS.md) T3.8):

   ```sh
   helper=$(cargo build --release --manifest-path native/akou-capture/Cargo.toml --message-format=json \
     | jq -r 'select(.reason == "compiler-artifact" and .executable != null) | .executable' | grep akou-capture | tail -1)
   "$helper" --version   # must say the version step 3 stamped
   bun scripts/soak.ts --speed 1 --minutes 480 --burner \
     --helper "$helper" --out "docs/gates/soak-$(bun -p "require('./package.json').version").json"
   ```

   Take the helper's path from cargo, never from `native/akou-capture/target/release`: a box with `CARGO_TARGET_DIR` set (the reference Mac sends every build to `/Volumes/Data/cargo-targets`) leaves whatever was last copied under `target/`, and the 1.2.0 soak first started with a 1.0.0 helper that way. Every check prints `ok`. The JSON is named after the version step 3 stamped; commit it with the release. A runner job cannot do this: its limit is 6 hours.

## The tag

```sh
git tag -a v0.1.0 -m "akou 0.1.0"
git push origin v0.1.0
```

The workflow checks the tag equals every version string and that `ci-ok` passed on the tagged commit, builds and checks every artifact, attests each one, and publishes the release with `SHA256SUMS`. A 0.x version, or one with a prerelease part, is published as a prerelease, and 1.0.0 or later as a full release. It is never a draft.

## After the workflow

1. The release page lists the DMG, the zip, the Linux `.deb` and `.rpm`, four CLI archives, the update manifest and bundle (`stable-macos-arm64-*`) and `SHA256SUMS`, and its notes start with the version's changelog section, then the signed-and-notarized note. From a downloaded asset, `gh attestation verify <file> -R GeiserX/akou` passes (CI-21).
   `Casks/akou.rb` in https://github.com/GeiserX/homebrew-akou says this version (CI-25).
   https://aur.archlinux.org/packages/akou-bin says this version (CI-32). It stays as it is after a prerelease (a tag with a hyphen) and after a rerun of a release older than the one it has. In any other case, look at the run's `linux-arch` job: when it is red, `aur` was skipped and the release went out without it. Rerun the failed jobs if a mirror was at fault. For a packaging fix between releases, such as a dependency Arch renamed, change `scripts/bump-aur.ts`, write the files with `bun scripts/bump-aur.ts --sums SHA256SUMS --version <version> --pkgrel <n> --out <folder>`, where `<n>` is one more than the `pkgrel` on the AUR, and push them to the AUR by hand.
   The `update-feed` release holds the same manifest and bundle: the release job replaced them and fetched the manifest back as the app does (CI-23).
2. On a test Mac (never the build machine), from the downloaded DMG:
   - `shasum -a 256 -c SHA256SUMS --ignore-missing` passes.
   - The first open needs no extra step: macOS opens the notarized app after its usual downloaded-from-the-internet question, and never says the app is damaged.
   - The window shows the models card; the download completes and the card goes away.
   - The first recording asks for the microphone and for system audio, and the prompts name akou.
   - A 60-second call records both channels; the transcript appears live.
   - The real harnesses answer through the packaged app (TS-27). With Claude Code logged in, `akou config set provider.kind harness`, `akou config set provider.harness claude`, then `akou ask "What was said in this call?" --call last --json` about the 60-second call: it prints `"answered": true` and Claude Code's answer. Then the same with Codex logged in and `provider.harness codex`. Put both settings back as they were. CI never runs this: it needs a logged-in subscription.
   - Install the previous release, grant, then update to this one: record 10 s and note whether macOS asked again (it should not between two signed releases; from 0.6.0 or older it asks once) and whether both channels have sound after allowing.
   - The Bluetooth probe-click listening test ([TRAPS](../docs/TRAPS.md) "Probe click in Bluetooth headphones").
   - The idle tray item shows its icon in a dark and a light menu bar (System Settings > Appearance). Save both screenshots under `docs/gates/` with the date, the macOS version and the akou version ([DESKTOP](../docs/ux/DESKTOP.md) DK-T1, [TRAPS](../docs/TRAPS.md) "An invisible tray").
   - Record from the tray: the item becomes the mark with a red dot and no text, still in the dark and the light menu bar, and its menu still opens. Stop: the idle icon is back and follows the bar again (DK-T2; on macOS the shell swaps the status item, since ElectroBun's `setImage` drops the template flag).
   - `⌘C` and `⌘V` copy and paste in the notepad and in the ask box, `⌘Z` undoes a typed word and `⇧⌘Z` redoes it, `⌘,` opens Settings with the window closed, `⌘W` closes the window and `⌘Q` quits (DK-M1).
   - During a recording, `⌘Q` asks "A call is recording. Stop it and quit?"; Cancel keeps recording, Stop and quit quits. Close the window, click the Dock icon: the window comes back where it was (DK-M3, DK-M2, DK-M4).
   - The main window has no grey title bar: the traffic lights sit over the sidebar, dragging the empty strip above the rows moves the window, a double-click on it does what System Settings says for a title bar double-click (Desktop & Dock, "Double-click a window's title bar to"): with Zoom or Fill it zooms or fills once and a second double-click restores, with no flicker; with Minimize the window goes to the Dock; with Do Nothing nothing changes; and dragging on the title field, Template or Record does not move it (DK-M7).
   - On a Mac with no `akou` on PATH, akou menu > Install Command-Line Tool… installs it (a password is asked only if `/usr/local/bin` needs one); in a new terminal `akou --version` prints this release's version; a second run says it is already installed (DK-M6).
   - During a recording, minimize the akou window and switch to another app: within a second the floating indicator shows the time and both levels, stays above the other app, and never takes its focus; drag it, stop the call, start another with the window closed: it comes back where it was dragged. Restore the window from the Dock, and reopen it after a close: the indicator goes each time, and stays gone while another app is in front of the open window (DK-F1). With each System Settings title bar choice, a double-click on the indicator's grip, the dictation pill and the draft box's head neither zooms, fills nor minimizes the window, and a drag on each still moves it.
   - On a second Space, with a text editor in front and the cursor in it, run `akou start` from a terminal on that Space: the akou window comes to that Space on the new call, in front of the editor, the Space does not change, and typing goes on in the editor. Minimize the window, put the cursor back in the editor and start again: it comes back the same way, and typing still goes to the editor. Whether that restore activates akou is not yet verified anywhere else: the tests only read the order of the calls in the source. With **Show akou when an agent starts a call** off, the same start shows only the indicator (DK-M9).
   - With the meeting app in front and the akou window minimized, speak and play call audio: both of the indicator's bars move with the sound, several times a second, as the window's Mic and Call meters do (DK-F1, W3.18). They move in steps of a quarter second, one per level the capture sends; they must never stand still or jump only once a second.
   - In a dark and a light appearance, look at the indicator while recording, muted (Unmute), paused, and past 10:00: the window ends at the pill's rounded edge, with no darker rectangle or edge to its right or around its corners, Stop is never cut off, and Stop stays where it is when Mute becomes Unmute (DK-F1).
   - With the window closed, `akou start -t "Check title"` shows one "Recording started" notification, "Started from the command line", and the title appears nowhere in it (DK-N1, DK-N4).
3. `akou-cli-<version>-darwin-arm64`: `akou --version`, `akou doctor`, `akou start` against the installed app.
4. On a real Linux desktop (Ubuntu 24.04 or newer, GNOME on Wayland), which CI does not cover (CI-31): open the `.deb` from the file manager and install it; akou is in the applications menu with its icon; a call through a real microphone and speakers has both sides; the shortcut from Settings starts and stops a recording while another app is in front; the tray icon shows with the AppIndicator extension (DK-T1), and with it off **Quit akou** in Settings quits.
5. On Linux, and on Windows once its app ships, at 150 % display scaling (Windows 11; GNOME on Wayland, and X11 with scaling): during a recording the floating indicator ends at the pill's rounded edge, Stop is not cut off, and no dark rectangle shows around it (DK-F1). The window library sizes Windows windows in DIPs, which match the page's CSS pixels; on Linux the GTK path sizes in logical pixels, and whether WebKitGTK's CSS pixels match them under fractional scaling is not settled.

## Signing

A tag or a dispatch signs the app, the macOS CLI and the `akou-diarize` archive's helper with the Developer ID and notarizes all three; the `app` job fails when a secret below is missing, and checks the zip's and the DMG's app with `spctl` and `stapler`, and the CLI and `akou-diarize` with `codesign --check-notarization`, before it uploads them. A pull request's dry run never reads them and builds ad-hoc. The secrets:

| Secret | Value |
|---|---|
| `MACOS_CERTIFICATE_P12` | The Developer ID Application certificate and key, `.p12`, base64 |
| `MACOS_CERTIFICATE_PASSWORD` | Its password |
| `ELECTROBUN_DEVELOPER_ID` | The identity's SHA-1 hash, as `security find-identity -v -p codesigning` prints it (the full name works too, but a name with accents can fail to match) |
| `ELECTROBUN_TEAMID` | The team id |
| `ELECTROBUN_APPLEID`, `ELECTROBUN_APPLEIDPASS` | The Apple ID and an app-specific password, for notarization |

Still to check on hardware: the grants survive an update between two signed releases (TRAPS "Permission grant keyed by path").
