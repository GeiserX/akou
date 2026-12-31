# akou design

akou (Greek: "listen!") is a desktop app that records your calls on your own computer, shows a live transcript, lets you take notes while the call runs, and answers questions about the call while it is still going. It is designed for macOS, Windows and Linux. The macOS and Linux apps ship; the Windows app is built and checked in CI but not released yet. Nothing leaves your machine unless you switch it on. It is GPL-3.0.

This document is the architecture. It starts with the simple version, then goes through each part. The predecessors are [hark](https://github.com/PhantomYdn/hark) (our fork: [GeiserX/hark](https://github.com/GeiserX/hark)), a macOS command-line recorder, and hark-viewer, a live transcript page that drove hark. akou replaces both and is written from scratch.

Terms used throughout:

- **Call**: one recording, from Start to Stop, stored in one folder.
- **Part**: one continuous stretch of audio inside a call. A restart begins a new part in the same call.
- **Mic channel**: what your microphone hears. **Call channel**: what the other people say (the audio your computer plays).
- **Event log**: the single file that holds everything about a call, written once, never rewritten.
- **Harness**: the coding-agent tool you already use, such as Claude Code or Codex. It is the default "brain" for questions and note enhancement.
- **Agent**: any program, usually a harness, that drives akou through its command line, its local API or MCP.

## 0. The simple version

akou is one desktop app plus one small helper program.

- **The app** is an [ElectroBun](https://github.com/blackboardsh/electrobun) application running the real Bun runtime. It owns the call: it writes the event log, runs speech recognition, builds the context for questions, serves the local API and the MCP server, drives the notes loop, and exports finished calls. It also draws the window. It can run with no window at all.
- **The capture helper** (`akou-capture`) is a small native program, one per recording part, started by the app. It opens the microphone and the call audio, keeps them on separate channels, writes the audio file, and streams 16 kHz audio to the app for transcription. If the operating system's audio layer ever hangs, the app kills the helper and starts a new one. The app, the transcript and the log are never blocked by it.
- **The CLI and MCP server** are thin clients of the app's local API. An agent can start, stop, follow and query a call without any window open.

The call is an append-only **event log**. Every transcript line, correction, speaker name, note, question, answer and health change is an event with a sequence number. Every view (the live page, the final transcript, the question engine, the export, the share link) reads that log. Nothing about a call lives only inside an agent's chat, so an agent that loses its memory loses nothing.

```mermaid
flowchart LR
  classDef app stroke:#2e7d32,stroke-width:2px
  classDef helper stroke:#e65100,stroke-width:2px
  classDef client stroke:#1565c0,stroke-width:2px
  classDef disk stroke:#37474f,stroke-width:2px
  classDef ext stroke:#6a1b9a,stroke-width:2px

  UI["Window (webview)"]:::client
  CLI["akou CLI"]:::client
  MCP["akou mcp"]:::client
  Agent["Harness: Claude Code / Codex"]:::ext
  App["akou app (Bun main process)<br/>event log writer, ASR workers,<br/>query engine, local API, notes, export"]:::app
  Cap["akou-capture (one per part)<br/>mic + call audio, Opus file,<br/>health monitors"]:::helper
  Log[("events.jsonl<br/>audio/part-N.opus")]:::disk
  Out[("export folder, hooks, webhook")]:::disk

  UI <-->|typed RPC| App
  CLI -->|HTTP + token| App
  Agent --> MCP
  Agent --> CLI
  MCP -->|HTTP + token| App
  App -->|spawn, stdin commands| Cap
  Cap -->|16 kHz packets on stdout| App
  Cap -->|writes| Log
  App -->|appends| Log
  App --> Out
  App -->|spawn per question| Agent
```

### Why this shape

We wrote up three architectures and judged them on shipping risk, robustness, and the quality of the live query loop. The one-process design won on shipping risk and on the query loop, because every runtime bet it makes was measured in spikes: a napi-rs addon loads under ElectroBun's Bun main process, sherpa-onnx-node loads and transcribes in a Bun Worker while the main thread stays responsive, two channels through the 20M-parameter English zipformer streaming model transcribe at 2.4 % of real time (Parakeet TDT v3 has one data point from the vocabulary spike, about 0.03 on short clips on 6 threads; gate G6 measures it on two live channels), and the bundling gap has a one-line fix. It lost on robustness for one reason: a hung operating-system audio call would freeze the whole app, and hark's history says this happens (a stale permission once blocked Core Audio teardown forever and lost a recording).

The design here keeps the winning shape and fixes that one weakness at the lowest possible cost. Capture runs in a child process from day one. The child speaks a tiny stdout protocol, has no HTTP, no lifecycle of its own, and is killed after a five-second stop budget. The same Rust crate compiles as that helper *and* as a napi addon loaded in-process. If the macOS permission gate in M0 shows that a child process cannot inherit the app's microphone and system-audio grants, the fallback is a build flag, not a redesign.

What we deliberately did not take:

- A separate always-on daemon (the Rust-core proposal). It adds a lifecycle (stale daemon after update, port and pid handshakes, version skew) and puts the fastest-changing code (prompts, providers, templates) in the slowest language to iterate. Its main advantage, headless use, is available here because the app runs without a window.
- Keeping hark as the macOS engine (the sidecar proposal). It would need a union of six unmerged branches, leaves the "silent tap blocks the microphone" trap open by design, and needs a second complete speech engine in Rust for Windows and Linux, conformance-locked to a Swift engine we intend to retire. hark's *capture design* is carried over in full (section 2); its code is the reference, not the dependency. hark stays usable as an alternative macOS helper behind the same protocol during M0 and M1 (section 2.4).

## 1. Processes

### 1.1 The processes

| Process | Language and runtime | Lifetime | Owns | Never does |
|---|---|---|---|---|
| `akou` app | TypeScript on Bun, inside ElectroBun 2.0.8 with `build.mainProcess: "bun"` (Bun 1.4.4) | From login (optional) or first use until quit. Runs with or without a window. | Call state machine, the event log (single writer), speech recognition workers, speaker clustering, query engine, LLM providers, notes and enhancement, local HTTP API, share server, export, hooks, webhook, tray, hotkey, window | Open an audio device |
| `akou-capture` helper | Rust, one binary per OS | One per recording part, child of the app | Mic and call streams, alignment, Opus file, health monitors, keep-awake | Write the event log, talk HTTP, load a model |
| `akou-diarize` helper | Rust, one binary per OS, ONNX Runtime linked statically | One per live transcriber and one per final pass, child of the Worker that uses it | Nemotron 3 Diarization: who speaks when on the call channel (section 3.4) | Touch audio devices, write the event log, talk HTTP |
| `akou` CLI and `akou mcp` | One compiled binary (`bun build --compile`): the release ships it on its own, and the macOS app carries a copy (section 6.1) | Per command, or per agent session for MCP | Nothing durable | Capture, or read call folders directly |

Inside the app, work is split across threads so the user interface and the API never wait on a model:

| Thread | Does | Must never |
|---|---|---|
| Main (Bun Worker that ElectroBun runs app code in) | State machine, log writes, RPC to the window, HTTP API, query engine | Run a model or any call longer than a few milliseconds |
| `live-asr` Worker | VAD, live recognition, provisional lines, speaker embeddings | Write the log (it posts results to main) |
| `finalize` Worker | Accurate pass after a call: diarization and re-transcription | Write the log |

Speech recognition and voice activity live in the app process through [sherpa-onnx-node](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0), which bundles one copy of ONNX Runtime. The capture helper links no machine-learning code. Speaker diarization runs in `akou-diarize` with its own statically linked ONNX Runtime, so no second `onnxruntime` library ever shares a process with sherpa-onnx's (section 3.4).

**The engines in processes of their own, off by default.** `AKOU_ENGINE_HOST=child` runs file jobs and final passes in a child process instead of the `finalize` Worker, and live words and dictation in a second one instead of the `live-asr` Worker ([`engine-process.ts`](../src/main/asr/engine-process.ts)). It is an internal switch, not a setting. There are two because a job is cancelled by killing its process, which must not touch a call. Each child runs its Worker's module on the same Bun, with the Worker's messages. A native crash then costs one job, and a cancel is a kill, which always gives the memory back. A child must never outlive the app: a thread of it waits on a pipe only the app holds, because the child's own event loop does not turn while a model loads or decodes. A killed child cleans up nothing, so the app removes its temporary folder. The live child starts with the app, with no model loaded. If it dies in a call, the recording does not notice, and a new child writes the lines that were missing: for each channel the app keeps the last seconds of audio whose words it has not received ([`rejoin.ts`](../src/main/asr/rejoin.ts)). After repeated crashes the live text can keep a gap, because the last new child leaves out audio that crashed the ones before it. The final pass can fill the gap from the recording. A dictation whose child dies is decoded again from its whole recording, or fails with the reason. The server's dictation lane stays in a Worker. Gate G2 runs the child inside the packaged app.

### 1.2 Why ElectroBun with the Bun main process

ElectroBun v2 defaults to Cottontail, a JavaScript runtime on JavaScriptCore. We opt into the real Bun main process because we measured it. sherpa-onnx-node and a napi-rs addon load in the Bun Worker that app code runs in, and `Bun.serve` and `Bun.spawn` work there. A streaming decode soak once looked about 30 % faster with half the memory of Cottontail, but that run was observed once and not recorded, so it is not evidence yet; M0 re-runs the soak ([TESTING.md](TESTING.md) TS-24, not built yet) on both runtimes and keeps the output. Under Cottontail, sherpa-onnx-node could not resolve its `.node` file inside a Worker, which is exactly where our recognizer runs; a direct absolute-path load of the addon in a Cottontail Worker was not recorded, so whether Cottontail can load it at all is untested.

Costs we accept: the app is about 6 MB larger, and the ElectroBun docs say the two runtimes may diverge. We pin ElectroBun 2.0.8 and pin Hutch to the exact version its npm bootstrap pairs with it, 0.31.0 (the M0 spike built with `@blackboard/hutch` 0.27.0-canary.10 from source), and re-verify the pair on every upgrade.

### 1.3 Why capture is a child process

- **A hung OS call must not freeze the product.** Core Audio teardown can block forever when a permission grant has gone stale. The app gives the helper 5 s to stop, then kills it. Private aggregate devices and taps belong to the helper's process and vanish with it. The Opus file is playable up to its last flushed page (about one second).
- **Restarts overlap.** To restart a call the app starts the new helper, waits for its `capturing` message, then stops the old one. Both can hold a tap at the same time. No audio gap.
- **The helper is small.** Capture, alignment, Opus, health. No models, so no model reload on restart. The recognizer stays warm in the app across parts.
- **Fallback is cheap.** `native/akou-capture` is one crate with two entry points: `main.rs` (the helper) and `lib.rs` (a napi-rs addon with the same API). The app's `CaptureEngine` interface is the same for both.

### 1.4 Headless operation

The app runs without a window when started with the environment variable `AKOU_HEADLESS=1`. It does not use command-line arguments for this, because ElectroBun drops them on Linux and on the first macOS launch after install. `akou start` from the CLI launches the app this way if it is not running. On macOS the app is what spawns the helper, so permission prompts name akou and the grants belong to the app bundle.

On Linux, a CLI-only tarball (M4) packages the same app code with `bun build --compile` (Bun 1.4.2 or newer, see section 9) plus the helper and the sherpa libraries, so a server with no WebKitGTK can record and answer questions. Its user interface is any browser through the share link.

### 1.5 Fast start

The slow starts of the past (minutes, while people waited) came from the first agent request after a context compaction: the prompt cache was cold, so the harness reprocessed its whole context (instruction files, memory, the skill, re-injected skills) before it did anything. A skill that starts first still pays that cost on the first turn after a compaction. akou answers it three ways:

- **Paths with no model turn.** The tray item, the global hotkey (default `Ctrl+Shift+F9`, `Option+Cmd+R` on macOS; never `Ctrl+Alt`, which is AltGr on many layouts, DK-K4), the Record button and `! akou start` typed into a harness all start a call directly.
- **Start first in the skill.** The skill makes `akou start` its first tool call, with no status check first, so the one unavoidable model turn is the start itself.
- **A short turn.** `akou start --json` returns the `201` within 1 s, so that turn ends quickly.

Behind all three, `POST /v1/calls` creates the folder and the log, spawns the helper, and answers `201` as soon as the helper reports `capturing`, which happens before any model loads. Speech models load in parallel (or are already warm), and the recognizer replays audio from a bounded queue, so the first seconds are transcribed too. Opening the window is never on the start path.

Targets: `201` within 1 s (app running), within 3 s (app cold). The first committed transcript line is model-bound.

## 2. Capture per OS

Output on every OS: one Ogg Opus file per part, 48 kHz stereo, **mic folded to mono on the left, call folded to mono on the right**, 48 kbps, 20 ms packets, Ogg pages flushed every second. About 22 MB per hour. We chose Opus because a file being written is playable up to its last page, so a crash costs almost nothing. The two channels stay separate through recording, transcription, the query engine and export.

### 2.1 One pipeline, three front ends

Each source (mic, call) is its own stream. Every buffer carries a host timestamp from a clock that keeps running during sleep (`mach_continuous_time`, `QueryInterruptTime`, `CLOCK_BOOTTIME`). Where the OS gives a buffer no capture time (the PulseAudio protocol on Linux), the helper derives one from arrivals: a buffer can arrive late but never early, so the earliest arrival less the audio received so far marks when the stream started, and every buffer is placed from there with no delivery jitter. The helper converts every buffer to 32-bit float at the device's native rate at the edge, so the rest of the pipeline sees one format.

An **aligner** owns a 48 kHz stereo timeline driven by that clock. Every 20 ms it takes what each source delivered for that slot, resampled by one continuous resampler per stream ([rubato](https://github.com/HEnquist/rubato), MIT). A source that delivered nothing for the slot is written as zeros. No source ever waits for the other, so there is no queue that can grow. Clock skew between the two devices is measured from timestamps and corrected by nudging the resampler ratio by at most 0.1 %. A jump of more than 50 ms is a discontinuity and re-anchors the stream on its own timestamps. A source is placed right from its first audio: a rebuilt stream is a new stream on its own clock, so the helper restarts it on the timeline and its first buffer anchors it; and in the first second after any anchor, a step beyond 5 ms re-anchors once rather than being slewed away at 0.1 %, which took about 40 s for a 33 ms step in the M0 quiet-tap run. Past that first second a step is skew or jitter, and is slewed.

This is a deliberate change from hark, which mixed the mic into the tap's aggregate device with the mic as clock master. That coupling caused hark's remaining open capture traps: a tap silent from the start blocked the mic too, and a dead tap hid behind mic-driven zero buffers. The capture spike proved the placement approach on files: with call packets removed for 1.5 s, the call track came out the same length as the mic track with exactly the expected zeros and bit-identical audio on both sides of each gap. The 60-minute live drift test in M0 decides whether it holds on real devices. The target is under 200 ms per hour. It holds against the host clock: 0.01 ms per hour through the signed app, with the microphone on a virtual device. Drift between two independent device clocks is not measured, and is a known limitation ([M0 results](gates/M0-results.md#g4-the-criterion-as-of-2026-10-10)). Our own earlier measurement of hark's aggregate gave 46 ms per hour, but that result is not recorded in the hark repository, so M0 re-runs the drift test and commits the output.

### 2.2 Per operating system

| | macOS 14.4+ (Apple Silicon) | Windows 10 21H2+ and 11 (x64) | Linux (x64, arm64) with PipeWire or PulseAudio |
|---|---|---|---|
| Call channel, default | Core Audio **process tap**: global, stereo, private, unmuted, excluding akou's own audio processes, read through a tap-only private aggregate device with `tap_auto_start` on. A port of hark's `ProcessTap` design to Rust through [objc2-core-audio](https://crates.io/crates/objc2-core-audio) (Zlib, Apache-2.0 or MIT), the bindings cpal is built on, so the helper carries one binding stack | WASAPI **process loopback** in exclude mode on akou's own process tree (build 20348+). Endpoint loopback on the default communications render device, the one call apps play to, on older builds. Follows default-device changes through `IMMNotificationClient` | The default sink's monitor, recorded over the PulseAudio native protocol, which PipeWire (`pipewire-pulse`) and PulseAudio both serve, with the pure-Rust `pulseaudio` crate. One client for both servers and no C audio library linked, so the helper starts on any Linux and `--from-wav` works where there is no sound server. A changed default sink is followed by the device watch |
| Call channel, one app only | Tap over that app's processes (stereo mixdown), bundle id matched case-insensitively including helper processes | Process loopback in include mode on that app's tree | Not in v1 |
| Mic | Default input or a chosen device, through [cpal](https://github.com/RustAudio/cpal) 0.18 (Apache-2.0). Follows a changed default; a vanished pinned device falls back to the default and emits `health` | The default **communications** capture device (the one call apps use) or a chosen one, through `wasapi`; a vanished pinned device falls back to the default and emits `health` | The default source or a chosen one. A monitor is never the mic: a default input that is an output's monitor is refused |
| Silence behaviour | The tap delivers nothing while nothing plays. The aligner writes zeros | Loopback delivers no packets, or packets flagged silent. Silent packets are zeroed, gaps are zeros | A monitor on real hardware delivers continuous zeros; a PulseAudio null sink with nothing playing delivers nothing. Gaps are zeros |
| Output-running signal (for dead-call detection) | `kAudioDevicePropertyDeviceIsRunningSomewhere` on the default output | `IAudioMeterInformation` peak on the render endpoint | The default sink's state `running`. On PipeWire it reads running while the helper records its monitor, so the probe runs after every 10 s of silence |
| Real-time priority | Core Audio IO thread | `AvSetMmThreadCharacteristics("Pro Audio")` | The server's own data loop; the helper reads a socket, with the server buffering |
| Keep-awake while recording | `IOPMAssertionCreateWithName` (no idle sleep) | `SetThreadExecutionState` | logind `idle:sleep` inhibitor, held by `systemd-inhibit` through a pipe, so it ends with the helper however the helper ends |
| App Nap while a call works | An `NSProcessInfo` activity in the app's own process, from the start of a call to the end of its final pass ([`app-nap.ts`](../src/main/app-nap.ts)): with the screen locked or dark macOS naps the app, and the recognizer with it. It leaves idle sleep to the row above | None: no app is napped | None: no app is napped |
| Permissions | Microphone and System Audio Recording, both prompted because the app bundle declares `NSMicrophoneUsageDescription` and `NSAudioCaptureUsageDescription` | "Let desktop apps access your microphone" | None. Without PipeWire or PulseAudio the helper reports that no sound server answered |
| Libraries (licence) | objc2-core-audio (Zlib/Apache-2.0/MIT), cpal (Apache-2.0), objc2 (MIT) | [wasapi](https://github.com/HEnquist/wasapi-rs) 0.24 (MIT), windows crate | [pulseaudio](https://crates.io/crates/pulseaudio) 0.3 (MIT) |

Common to all: the [opus](https://crates.io/crates/opus) crate (MIT/Apache-2.0) over libopus (BSD-3), and the [ogg](https://crates.io/crates/ogg) crate (BSD-3-Clause) for the file. Devices always open at their own native rate; akou never forces a rate on a device (a device that only runs at 48 kHz once recorded garbage at 44.1 kHz). One cpal host stays alive for the helper's lifetime on macOS.

akou does not use ScreenCaptureKit. It needs a screen-recording grant and a logged-in display, stops on screen lock, and its automatic selection once failed with no fallback.

### 2.3 Excluding akou's own audio

The capture spike found that excluding the app's own process id excludes nothing on macOS: an app built on WebKit plays audio from a separate helper process named "<App> Graphics and Media" (bundle `com.apple.WebKit.GPU`), and a process that is not producing audio has no Core Audio process object at all. So:

- **macOS**: the helper owns the exclusion. The app passes only its own bundle id (`--exclude-responsible`); the helper resolves every Core Audio process whose responsible process is that bundle (the GPU helper and any future helper) at start, excludes them, re-resolves on every rebuild, and reports the resolved names in `capturing` and in each rebuild's `health` line so `part.started` can record them.
- **Windows**: process loopback in exclude mode covers the whole process tree the app names with its own process id. The `capture-windows` CI job checks the exclusion itself on a virtual cable: a player inside the excluded tree is not heard. Whether the app's tree really holds the processes that play the window's audio (ElectroBun's launcher and the WebView2 processes may sit outside Bun's process) is not verified yet: the M3 real-call exit criterion records the actual process tree once and pins the root to it.
- **Linux**: PipeWire sink capture cannot exclude a process. The window does not play audio while a recording is live.

### 2.4 The helper protocol, `akou-capture/1`

Launch:

```
akou-capture run --out <call>/audio/part-002.opus \
  --mic default|<device-id>|none \
  --call system|none|app:<id>[,<id>] \
  --exclude-responsible <bundle-id|pid> # the helper resolves and re-resolves own-audio exclusion
```

**stdout** carries binary packets, both channels already resampled to 16 kHz mono float for the recognizer:

```
magic "AKP1" | u8 channel (0 mic, 1 call) | u8 flags (1 = zero-filled) | u16 reserved
u64 capture_ns (host clock) | f64 file_seconds (position in this part's Opus file)
u32 frames | f32 samples[frames]
```

**stderr** carries one JSON object per line: `hello {protocol, version, caps}`, `capturing {mic:{id,name,rate}, call:{mode, rate}, exclude:[names], capture_ns}` (devices opened and the Opus file created; no sample needed; `capture_ns` is the host clock of file position 0, the anchor `part.started` records), `first_audio {ch, capture_ns}` once per channel, `level {mic_dbfs, call_dbfs}` four times a second, `health {ch, state, silent_for, rebuilds, detail}`, `device {ch, event, name}`, `warn {code, msg}`, `stopped {file_seconds, reason}`. A `capture_ns` on stderr is a decimal string, because u64 nanoseconds exceed what a JSON number holds exactly. One line of each, exactly as the app parses them (a test reads this block):

```jsonl
{"type":"hello","protocol":"akou-capture/1","version":"0.1.0","caps":["tap"]}
{"type":"capturing","mic":{"id":"default","name":"MacBook Pro Microphone","rate":48000},"call":{"mode":"system","rate":48000},"exclude":["akou Graphics and Media"],"capture_ns":"123456789012345678"}
{"type":"first_audio","ch":"mic","capture_ns":"123456789032345678"}
{"type":"level","mic_dbfs":-20.5,"call_dbfs":-31}
{"type":"health","ch":"call","state":"dead","silent_for":12,"rebuilds":1,"detail":"output running, tap delivers zeros"}
{"type":"device","ch":"mic","event":"changed","name":"USB Microphone"}
{"type":"warn","code":"permission-suspect","msg":"open System Settings > Privacy & Security > Screen & System Audio Recording"}
{"type":"stopped","file_seconds":12.5,"reason":"stop"}
```

**stdin** takes one command per line: `probe_call`, `rebuild_call`, `rebuild_mic`, `stop`, `pause`, `resume`, `mute`, `unmute`. Closing stdin means stop. Mute and pause are app concerns: the app zeroes mic packets (mute) or tells the helper to drop (pause) and records the anchors. The helper drops audio while paused, so the file does not grow; `mute` also zeroes the mic in the file.

**Device list.** `akou-capture devices` prints one JSON line on stdout, `{"type":"devices","backend","inputs":[{"id","name","default"}],"outputs":[…],"apps":[{"id","name","pid"}]}`, read without opening a stream or asking for a permission; the input ids are what `--mic <id>` takes, and the app ids (the processes with audio: a bundle id on macOS, an executable name without `.exe` on Windows) what `--call app:<id>` takes. Where one app cannot be captured (Linux, a Windows build before process loopback), `apps` is replaced by `"apps_unavailable": "<why>"`. `AKOU_CAPTURE_FILE_ONLY=1` refuses it too. The API serves it as `GET /devices` and `GET /apps`.

**File mode.** `--from-wav <stereo.wav>` replaces both devices with a WAV (left mic, right call) on any OS and runs the same aligner, Opus writer and protocol; `--speed` paces it and `--loop` repeats it. `AKOU_CAPTURE_FILE_ONLY=1` refuses device capture, so a test environment can never open a device or ask for a permission. A build with the `simulate` feature also takes `--simulate <fault>`, the fault list of the fake helper, which the trap tests run against the real helper.

**Decode.** `akou-capture decode --in <part.opus> [--from F] [--frames N]` writes a part back as stereo little-endian f32 at 16 kHz on stdout (mic, call per frame), from 16 kHz frame `F`, and `--info` prints `{"type":"decoded","rate":16000,"channels":2,"frames":N,"ended":bool}`. The length is the last complete page's granule minus pre-skip, so a part cut off by a crash decodes to its last page. A range skips the packets before it undecoded and starts decoding 200 ms early. It opens no device. The final pass (3.3) reads parts through it.

Exit codes follow sysexits, as hark did: 0 ok, 64 usage, 66 device not found, 69 unavailable, 70 software, 74 I/O, 77 permission.

**Start budget.** No timeout starts before the helper is spawned. The app waits up to 3 s for `capturing` when the helper is warm and up to 10 s on the first tap creation after boot (a cold Core Audio open has taken over 12 s in the past; M0 measures the real figure and sets these two numbers). Past the budget the app kills the helper and answers `503 capture_failed {stage: "open"}`. A stop received before `capturing` cancels the part with `part.ended {reason: cancelled}` and never marks anything failed.

**hark as an alternative helper.** During M0 and M1, `hark --system --mix --tracks stereo --capture-backend coreaudio -a - --raw -r 16000 -b 16` produces interleaved 16-bit stereo (mic left, call right) on stdout, byte-identical to its file output, with pipe latency under a millisecond. The app accepts this second dialect (`stereo-s16le`), deriving time from the byte count because hark's channels share one clock. It is a fallback for the Rust tap, not the plan: it needs a build from a branch that includes hark's queue cap, and its "silent tap blocks the mic" trap stays open there.

### 2.5 Health monitors (in the helper)

Every verdict is a `health` line on stderr, which the app turns into a `health` event and a banner.

- **Dead call side.** Two silences, told apart. *Buffers of zeros*: the stream runs and carries silence, so the condition is 10 s of it while the OS says output is running. *No buffers at all* from a stream that has delivered before: its IO callback stopped, which while output runs is a dead tap almost every time, so the condition is 1 s of it (the M0 hour run lost 10.5 s of call audio to the 10 s wait). Both count only time with output running, from the moment output is seen running, so a tap that was quiet while nothing played is not "silent for 35 s" when the call starts. Action, for both: open a throwaway probe (a second tap on the same processes on macOS, a meter read of the whole output on Windows and Linux) for up to 3 s. If the probe hears audio, rebuild the call stream. If the stream delivers audio (or, for the 1 s case, any buffer) before the verdict, the probe is dropped: the tap works. Backoff 10, 30, 60 s, then every minute, at most 5 rebuilds per part, shared by both. Silence alone never triggers a rebuild (real calls have legitimate zero runs of minutes). The 1 s case is probed rather than rebuilt at once because a tap on one quiet app delivers nothing while other apps play; the macOS probe hears nothing then. Where the probe reads the whole output (Windows and Linux) it would hear the other apps, so with per-app capture there the 1 s case is off and no buffers waits the 10 s. This is hark's monitor, with the output-running signal added because a tap-only aggregate delivers nothing rather than zeros when it dies.
- **Stall.** A microphone that has delivered audio and then delivers nothing for 3 s *while the OS reports the device present and running* is rebuilt, retrying every 3 s. The call side has no stall rule: "nothing while output runs" is the dead-call rule's, end to end, because a dead tap delivers nothing and so does a quiet tapped app while other apps play. A 3 s rebuild there would pre-empt the probe, skip the backoff and never stop.
- **Late audio.** A slot goes out a fixed latency after its time (100 ms with devices). A source whose buffers arrive later than that, such as a Bluetooth or virtual input, raises the latency to fit, up to 400 ms. Audio that still misses its slot is dropped and the slot zero-filled, so the helper reports it as `warn {code: late-audio}` when it starts, at most once a minute after that, and in total at stop; otherwise it would pass for a silent device.
- **Device watch.** A changed default input or output rebuilds that source onto the new default.
- **Silent-from-start.** If neither stream has sent `first_audio` 2 s after `capturing`, the helper reports `no-buffers`; the app shows a banner and tries one rebuild.
- **Tapped apps exited.** With per-app capture, when every tapped process has exited (the app quit, crashed or relaunched for an update) the helper reports `health {ch: call, state: tapped-apps-exited}`. The app never stops the call for this. It restarts the part as whole-computer capture, make before break, so the mic never stops, and the new `part.started` records `call.mode: system`. The window shows an amber banner naming the app and the time the whole-computer part began, for five minutes, and a notification says the same when the window is not in front. The fallback is one automatic restart against the limit below; a whole-computer part has no tapped apps, so it cannot loop. If a restart is already opening when the event arrives and it fails, the retry records the whole computer (M1 on macOS, M3 on Windows).
- **Permission suspect.** On macOS, a tap that opens but delivers only zeros for 20 s while output is running is reported as `permission-suspect` with the exact settings pane to open. A missing System Audio Recording grant yields silent zeros and no error, so the helper must infer it.

The app adds one rule on top: a `dead` state that lasts more than 60 s triggers an automatic restart (new part, make before break). If five automatic restarts happen within ten minutes, the call goes to `interrupted` with a red banner and a one-click resume.

Debug switches that inject faults (kill the tap after N seconds, hang teardown) compile only in test builds, and a test proves they are absent from release binaries.

## 3. Speech recognition, speaker labels and the final pass

The recognition design that replaces this section (streaming live engines, an in-call upgrade, several engines in the final pass fused by confidence ROVER) is in [research/asr-architecture.md](research/asr-architecture.md); this section describes what ships today until step ASR-10 rewrites it.

Recognition, voice activity and embeddings run through sherpa-onnx-node in Bun Workers; speaker diarization runs in the `akou-diarize` helper those Workers start (section 3.4). Everything runs on the CPU in v1.

| Job | Model | Weights licence | Notes |
|---|---|---|---|
| Voice activity | Silero VAD v5 | MIT | Chooses cut points only. Never decides what is recorded or what the final pass transcribes |
| Live and final recognition, 25 European languages | Parakeet TDT 0.6B v3, full precision (fp32) | CC-BY-4.0 (attributed in NOTICE) | Transcribes 25 languages with no language switch. fp32 makes a third fewer word errors in English and a fifth fewer in Spanish than the int8 build, and finds more names under decode biasing, so akou ships it ([research/asr-benchmark.md](research/asr-benchmark.md)). sherpa-onnx does not report which language it heard for this model, so `lang` stays empty on Parakeet segments |
| Live recognition, streaming | Nemotron streaming (`nemotron-3.5-560` and its other chunk sizes; `nemotron-en-560` for English only) | OpenMDW-1.1 (3.5), NVIDIA Open Model License (English) | The live model where one is downloaded, and the default download on a Mac with room for Qwen. A word it shows is never taken back (3.1) |
| Live recognition on the GPU, experimental | Nemotron 3.5 (GGUF, Q8_0) through NVIDIA's NeMo-Speech.cpp | OpenMDW-1.1 (weights), Apache-2.0 (program) | Apple silicon only, off by default. Both files are fetched only when named; no other model needs them |
| Other languages, final pass | Whisper large-v3 (GGUF, Q8_0) through transcribe-cpp | MIT | 99 languages. Fetched only when named, as a final-pass engine; takes the vocabulary as its initial prompt. There is no per-workspace recognizer, and no Moonshine or Whisper tiny/base build ([research/model-catalog-2026-10.md](research/model-catalog-2026-10.md)) |
| Speaker labels, live and final (the default, `asr.diarizer` `nemotron`) | NVIDIA Nemotron 3 Diarization (Streaming Sortformer v3, about 100M parameters), ONNX | OpenMDW-1.1 | Up to 8 speakers, overlap-aware, one checkpoint at any latency: 2.0 s live, 30.4 s in the final pass. Runs in `akou-diarize`. **Two voices of the same range can come back as one speaker.** Measured (akou-5an.101) on four sentences taken in turn by two macOS `say` voices, 0.8 s apart, never played (female pairs Samantha+Karen, Samantha+Moira, Samantha+Kathy, Samantha+Tessa, Karen+Moira, Karen+Tessa, Moira+Tessa, Kathy+Flo, Kathy+Grandma, Flo+Grandma; male pairs Daniel+Fred, Daniel+Eddy, Daniel+Arthur, Daniel+Rishi, Fred+Arthur, Fred+Grandpa, Eddy+Aman, Arthur+Eddy, Aman+Rishi, Grandpa+Aman; mixed Samantha+Daniel, Karen+Fred, Moira+Aman, Kathy+Arthur, Tessa+Eddy; alone Samantha, Daniel, Karen, Fred), and on telephone speech from the public PolyAI/minds14 en-US set joined with 0.8 s gaps; DER at 10 ms with the best one-to-one speaker map: 8 of 10 female pairs came back as one speaker (DER 0.49 to 0.55), 1 of 10 male pairs and 0 of 5 mixed pairs; every pair the model split scored a DER of 0.05 to 0.09, and one voice alone was always one speaker. The onset and offset thresholds change nothing (0.3/0.2, 0.4/0.3, 0.5/0.5 and 0.7/0.6 give the same speakers and the same DER on every pair), because the model gives the second voice no activity in a second speaker slot (mean under 0.06 where the pair merged): it is the model's decision, not the binarisation's, and Sortformer takes no speaker count. Two real telephone voices 34 Hz apart in pitch merged too; of ten pitch-matched pairs (within 10 Hz) from the same corpus one merged, and ten pairs 70 Hz or more apart all split, every split pair with the right speaker on every labelled frame. A client that needs two such voices apart needs a different model, or a re-clustering of one slot's turns by embedding that the design does not have |
| Speaker embeddings | NeMo TitaNet-small | CC-BY-4.0 | With `embeddings`: live clustering and the final diarization. With Nemotron: the centroids that carry names across a stream that starts over (3.2). With either: the voiceprints that name a known voice in a later call (3.5). Trained mostly on English speech |
| Speaker segmentation, final pass (`asr.diarizer` `embeddings`) | pyannote segmentation-3.0 (ONNX) | MIT | Final pass only |

akou never bundles models. First run offers one explicit download of what the machine's chosen setups need: the VAD, TitaNet and Nemotron or pyannote (`asr.diarizer`) always, then the speech models the live model, the second pass, the final pass and dictation use (`src/main/asr/model-set.ts`). A Mac with room for Qwen gets streaming Nemotron for the live lines and Qwen with its llama-server for the final pass, and no Parakeet; a machine without room gets Parakeet for both. `auto` keeps what is already on disk, so an upgrade asks for no new download. Each file is checked against a pinned SHA-256. `akou models import <dir>` covers air-gapped machines. After that, nothing touches the network unless the user configures sharing, a webhook or a remote provider.

**Custom vocabulary.** Rare names and product terms are the words every recognizer gets wrong, so akou carries one user-owned word list through three layers: the Parakeet recognizer can be told a short per-call list to prefer while decoding (sherpa-onnx hotwords, boost 1.5, at most 24 entries, live and final, only with beam decoding), every view replaces known mishearings when it reads the log, and a post-call pass on the provider corrects the rest and proposes new entries. The Parakeet download includes the model's `tokenizer.json`, from which akou builds the `bpe.vocab` that biasing needs; a non-transducer model gets no hotwords, because sherpa-onnx exits the process when one receives them.

**Parakeet decodes greedy by default** (`asr.parakeet.decoding`, `greedy` or `beam`, live and final alike). We measured beam search, the only mode that takes hotwords, on public meeting audio: it dropped whole spans that greedy decodes (14 of 200 AMI chunks lost more than 5 s of their decoded text, 651 words; greedy lost none), and hotwords at boost 3 raised WER by 1.96 points [+0.93, +3.12] on an earnings-call set, with 25 false name insertions, 8 of them distractor names that nobody said. At boost 1.5 the same set gave 44 hits and no false insertions. Pooled, greedy Parakeet scored 9.50 WER against 11.23 for beam with hotwords at 3. So greedy sends no decode list, and the vocabulary reaches the transcript through the other two layers. A user who sets `beam` gets the list back at the constant boost of 1.5.

### 3.1 The live path, per channel

A call runs one of two recognition paths, chosen when its audio first reaches the recognizer. The user picks the live model with `asr.live` (the Record row's Live panel, the Models page's Live section, `akou config set asr.live`), or for one call with `akou start --live` or `POST /calls {live}`: a model's id, a streaming Nemotron (below) or Parakeet (the VAD windows below), or the older `nemotron` (the Nemotron `asr.live.engine` and the languages pick) and `parakeet`. `auto`, the default, picks `nemotron` when its model is downloaded, else `parakeet`. A model that is not downloaded never runs, and a named one that cannot run falls back the same way and logs why. `asr.live.engine` picks which Nemotron by the call's languages (`asr.languages`).

A second pass may review Nemotron's lines during the call, and only when the user chose it: `asr.review.model` (`none`, the default, or a model's id, `qwen3-asr-1.7b` or `parakeet-tdt-0.6b-v3-fp32`; `qwen` and `parakeet` name the same) and `asr.review.everySeconds` (60 by default, 30 to 600), or for one call `akou start --review --review-every` or `POST /calls {review, reviewEvery}`. Every interval, the utterances closed since the last review are decoded again, whole, and the new words become the next revision of their lines' `seg`s: Qwen in requests of up to an interval and a half of audio (at most 180 s), Parakeet each utterance alone on the recognizer the live Worker already holds, with the call's word list as hotwords when the decoding takes them (`asr.parakeet.decoding` `beam`; the default greedy takes none). Parakeet's pass runs only when Parakeet hears every one of the call's languages (`asr.languages`, 25 European languages); with no languages set it does not run, since the streaming Nemotron gives no language per utterance, unless the live model hears English only (`nemotron-en-560`). A line a person edited or fixed a word on keeps their text, nothing is written after `call.ended`, and a reviewer two reviews in a row behind is off for the rest of the call. It also runs before a read: when an agent or a person reads the live call's lines (`akou_read`, `akou_context`, every page of `akou_get_call`, `akou tail` without `-f`, `akou show --format json`, `GET /calls/{id}/transcript` as JSON, `POST /calls/{id}/context`), the utterances closed and not reviewed yet are reviewed first, the newest cap's worth, waiting at most 30 s (`REVIEW_READ_WAIT_MS`); the answer's `unreviewed` counts the closed lines it had not reached. A line whose review failed keeps the streaming text and is not counted, and a read the call ends under, or the pass goes off under, answers at once with no count. A reviewer that falls behind goes off even while reads keep a pass running: a timer whose request has still not started at the next one counts as behind. Reads share one pass and the timer's queue, so a read right after a review costs nothing; a read does not wait on Qwen while a final pass holds its GPU, and `review=skip` answers at once for a follower that reads on every event. It never runs on a call whose live model is Parakeet. Qwen's review holds the GPU until `call.ended`, so dictation's `best` runs as `fast` during that call unless it was warm before the call started, in which case the call shares it and a dictation can wait behind a review. The old value `asr.live` `upgrade` (and `live: "upgrade"` on a call) is read as `nemotron` with `qwen`'s review, and saved that way.

A call's streaming model loads in the live Worker when the call starts, and its first lines wait for it; with `asr.warmAtStart` `auto` (which needs 4 GB of memory available) or `on`, the app loads it once at start instead, for a machine where that load is slow, and lets it go when available memory drops under 1.5 GB while no call or dictation uses it. The default, `off`, loads nothing at start, since the load ended before the first sentence on a busy M-series Mac. A call loads Parakeet only to decode on it: as its live model, as its second pass, or in place of a streaming model that is missing or did not load. Any other streaming call never loads it, under beam search too, and its `vocab.used` is empty, since the streaming model takes no hotwords. The live diarizer's helper process ends with its call, once its last answer is in; a part change keeps it, and its speakers. When a call's final pass starts, the live Worker lets go of its models if the machine has 16 GB of memory or less, or if both would hold Parakeet, and dictation's models load again after the last waiting pass, however it ends. Nothing is let go while another call records or a dictation runs. A running call keeps its setup; a changed setting applies from the next call. `GET /status` (`live.setup`, `live.engine`, `live.review`), `akou status`, the MCP `akou_status` and the window's chip name the live call's model and second pass. The design and its measurements are in [asr-architecture.md sections 3.1 and 3.2](research/asr-architecture.md#31-what-replaces-the-12-s-windows).

- **Streaming (Nemotron).** Each channel is one stream for the whole call, behind a causal gain (toward -3 dBFS, instant attack, 5 s release, at most +20 dB). The engine appends tokens and never takes one back, so a word on screen stays there; the provisional line is the open line's words so far. A line closes at a 0.7 s gap between tokens (`segmentPause`), when that gap plus the model's chunk passes with no token, or before a word that would take it past 12 s (`segmentWindow`). A part end, skipped audio or Stop flushes the stream and closes the line. Speaker labels are as in 3.2.
- **Streaming on the GPU (experimental, `asr.live.gpu`, off by default).** On an Apple silicon Mac the multilingual Nemotron can run on the GPU, for live words and dictation. The live Worker starts NeMo-Speech.cpp's own server (`nemo-speech serve`) on a loopback port with a key made for that run. One loaded model serves every stream, each on its own WebSocket, and a first decode of silence runs before the first audio, since that one compiles the GPU's shaders. No audio goes out on a socket until akou has checked that the server it started still holds the port, and a closed socket is never opened again. The server gives a word without its time, so a word's time is that of its chunk. A small shell holds a pipe from akou and ends the server when akou goes, a hard kill included. When the server does not start, exits, or answers more than 2 s late, the same Nemotron on sherpa-onnx takes over for the rest of the time the models are loaded: it decodes the audio since the last closed line again, and that replaces the open line, so no audio is lost and no closed line changes. The CPU model is not loaded in advance, since that would hold its memory for a case that is rare: live words stop while it loads, 6 to 17 s on a busy M-series Mac, and then catch up. It must therefore stay downloaded. Without it, a call whose GPU server never started runs on Parakeet, a call that loses the server keeps recording with no more live words and the app log says so, and a dictation is decoded by the `fast` engine. English Nemotron, Parakeet, final passes, file jobs and server mode never use it. Switched off, nothing of it is downloaded, started or loaded.
- **Parakeet (no streaming model on disk).** Steps 2 to 6 below. Steps 1 and 7 apply to both paths.

1. **Pull** 16 kHz packets from the helper. A bounded queue (`capture.queueSeconds`, 10 minutes by default) buffers while a model loads or the machine is busy. Beyond that the oldest audio is dropped from the live layer: the Worker sees the jump, writes a warning to the app log, and that span gets no live lines. Nothing reads it back from the Opus file during the call; the recording keeps it and the final pass decodes it with the rest of the file, unless that pass fails or skips the piece (3.3).
2. **Segment** with Silero VAD: a segment closes after 0.7 s of silence (`segmentPause`, 0.2 to 5) or at 12 s of unbroken speech (`segmentWindow`, 2 to 30, must exceed the pause). Speech the VAD misses is still caught by the forced cut. There is no amplitude-based segmenter, so a noisy room cannot hide silence.
3. **Gain** the copy sent to the model toward -3 dBFS, at most +20 dB, never attenuate. The recording is untouched.
4. **Pad** every span to at least 0.5 s before decoding, with the zeros added **after** the speech, in one function shared by every path (live, final, single file). Short words vanished under a 0.3 s engine floor in hark; that floor has not been measured on sherpa-onnx with Parakeet yet. The padding evidence from the streaming zipformer is mixed and does not transfer: a fresh stream of that model dropped the first words *until* it had 2 to 8 s of leading audio, so on that model leading audio restores words rather than losing them. The 0.2 s "Yes." fixture in [TRAPS.md](TRAPS.md) runs against Parakeet, with leading and trailing padding as separate conditions, before this rule counts as measured.
5. **Decode** with the offline recognizer, greedy by default. With `asr.parakeet.decoding` `beam`, decoding uses `modified_beam_search` and the call's current decode list is passed to `createStream(list)` when the model is a transducer. A word added mid-call is in the list from the next segment. Emit a `seg` to main, which assigns `seq`, computes wall time and appends.
6. **Provisional line.** While a segment is open, re-decode it every second (bounded by the 12 s window). It is published with a 3 s expiry and is never written to the log. On x64 the re-decode waits for new speech (`provisionalInPause` is off there): one that falls in the pause that closes the segment would hold the decoder while the committed line waits for it, and on four cores that cost 0.4 s a line.
7. **Echo.** Without headphones the mic hears the call. A mic segment whose text overlaps the call segments within ±1.5 s, taken together, by at least 70 % of tokens is marked `echo: true` (kept in the log, hidden from views and packs). So that a read-back of a number or a name stays the user's, the mic segment needs at least 3 tokens and the call segment must start first; the rule is one function (`src/core/log/echo.ts`) used live, whichever channel commits a line, and by the final pass. Real echo cancellation on the recognizer's copy of the mic (`webrtc-audio-processing`, BSD-3) is an M2 option.

Targets, measured in M0: committed line within 1.5 s of the end of an utterance on Apple silicon and within 2.5 s on 4-core x64, for lines after the first 10 s of a cold call (ROADMAP G6); first provisional words within 1.5 s of speech; both channels together under 25 % of real time on Apple Silicon and under 50 % on a 4-core x64 laptop.

A lagging recognizer (more than 10 s or 30 s behind) emits `asr.lag` and an amber banner. Audio is never affected.

### 3.2 Live speaker labels

- The mic channel is always `you`, rendered with the user's configured name.
- **Nemotron (the default).** The call channel's audio also goes to Nemotron 3 Diarization at 2.0 s latency, as **one stream for the whole call**: a part end does not reset it, so a speaker keeps its index, and its label, across parts. A call segment is written as `c?` when it closes, so call lines commit as fast as mic lines (ROADMAP G6). Once the model has decided all of its audio, about 2 s later, the speaker active longest inside it (overlapping speakers each count their own time) is written as the line's next `seg` revision, carrying `spk` alone; a segment nobody is active in takes a speaker within 1 s, else it stays `c?`. A line whose speaker a person set first keeps theirs. The model's speaker `k` gets a label `c<N>` the first time one of its segments is labelled, and keeps it for the stream.
- **A stream that starts over** (the app restarted mid-call, a new Worker, a helper restarted after a crash) has lost the model's speaker state. Segments of at least 1 s still get a TitaNet embedding that feeds their label's centroid, written to the log as below; the new stream's speaker takes the label of the nearest centroid it has not given out yet, at a cosine similarity of 0.60 or more, else the next free number. A line too short to embed cannot be matched, so while centroids are left to match against it is `c?` and binds nothing; the voice takes its label on its first line that can be matched. A label is never reused for a voice that does not match it, and the final pass joins what the live layer could not.
- **A diarizer that fails costs labels, never lines.** A helper that dies is restarted at most three times per call; while it is down, and for a line it has not decided 30 s later, the line is written with `c?`. A part end, a Stop or a new call waits at most 3 s for the last decisions.
- **Embeddings** (`asr.diarizer` `embeddings`). Each call segment of at least 1 s gets an embedding (about 30 ms on the CPU). It joins the nearest call-scoped cluster if the cosine similarity is at least 0.60, otherwise a new cluster `c<N>`. Shorter segments inherit the previous call speaker if the gap is under 1 s, else `c?`. When two clusters converge (centroid similarity over 0.8) the app writes `speaker.merge`. Segments are not rewritten; readers apply merges. `speaker.unmerge` reverses one, and the UI offers it on every merged chip, because a wrong merge that carries a name is worse than a duplicate.
- Centroids are written to the log every five minutes, at each part end, and once as soon as a cluster holds 20 s of speech (`speaker.centroid`), with either engine. Labels therefore continue across parts and restarts: `c2` in part 3 is the same voice as `c2` in part 1.
- Names are `speaker.name` events from the window, the CLI, the ask box (a plain "Speaker 2 is Ben" is recognised by a regex and written with no model) or MCP.

### 3.3 The accurate final pass

Runs after every ending: at once after Stop, after 60 s without a restart when a call ended any other way, and at app start for any call that ended while akou was not running or that was quit before the pass finished, one call at a time. `akou finalize` re-runs it. A Resume after `final.done` adds a part: that part shows the live layer until the pass re-runs, which reuses the cached per-part decode and re-runs diarization over all parts.

1. **Per part, per channel:** decode the Opus channel by index (left, right; explicit, never "channel 0"), in 10-minute chunks, no temporary WAV. The capture helper decodes its own files (`akou-capture decode`, 2.4), so the app links no Opus decoder; a part with a 16-bit WAV beside it (hark's calls) is read from the WAV. Check for energy before loading any model.
2. **Mic:** whole-timeline transcription with VAD cut points, speaker `you`.
3. **Call:** whole-timeline transcription. Then speaker diarization over the call channel of **all parts concatenated**, so one person has one label for the whole call: Nemotron at its 30.4 s latency through `akou-diarize` (the default), or sherpa-onnx's `OfflineSpeakerDiarization` (pyannote segmentation plus embeddings) with `embeddings`. Nemotron's frame-level turns are smoothed the way pyannote's are before the pass cuts at them: one speaker's turns under 0.5 s apart join, then turns under 0.2 s drop. The pieces are cut where the turns change, and a piece is labelled with the speaker whose turns cover most of it. A turn edge is not a cut point as it stands: the model places it a frame or two off the pause, and a cut there leaves the tail of a word, or a sliver of the pause, as a piece of its own, which an engine decodes into a filler ("Yeah.") or a fragment the plain pass never had. So each edge moves to the quietest window of the nearest pause within 0.5 s, the window the VAD's own cut in that pause takes, and where no pause is in reach it cuts at the quietest window within reach. An edge reaches at most under half its own turn, so a short reply's two edges never meet on one cut and the reply keeps its own line and label. The same audio then gives the same words with speaker labels on and off. Where two people talk at once, that is one line with the speaker who covers more of it: one channel carries one transcript, so overlapping voices never become two lines. Each span is transcribed with padding. A span the engine refuses is halved down to 20 s, and only the smallest failing piece is skipped and listed. Both channels decode the way the live recognizer did (`asr.parakeet.decoding` takes effect at the next start). With `beam`, they decode with the call's decode list as it stands when the pass starts (call-scoped adds plus the workspace files); with `greedy`, the default, no list is sent. Either way `vocab.used` records the list in force, empty under greedy. The final lines are read through the call's vocabulary like every line, so a word fixed during the call (section 5.4, "A fix on a line") reads corrected in the final transcript whichever way it was decoded. **Which model writes the words** is `asr.final.model`: `auto` (the default) runs Qwen3-ASR on its llama-server whenever Qwen and its llama-server are downloaded, on any machine, else Parakeet; `qwen` or `parakeet` names one. On Qwen the pass needs Qwen, its llama-server, the VAD and the speaker-label models, never Parakeet: a Mac with Nemotron live and Qwen final needs no Parakeet for the final pass. Qwen holds about 3 GB of memory while the pass runs. Without a GPU it decodes on the processor, much slower, and a long call can then outrun the pass's budget and fail, so a CPU-only machine should set `parakeet`. A model that is not downloaded never runs: the setting falls back to the other model and logs why, with neither downloaded no pass runs, and `akou finalize --model qwen|parakeet` (`POST /calls/{id}/finalize {model}`), which overrides the setting for one run, is refused (501) when that model is missing, never replaced. Qwen decodes each piece with the call's language forced when `asr.languages` names one, chosen among them (lidc) when it names several, and auto when it names none, with the decode list as its glossary; everything before the words (energy, VAD cut points, speaker labels, the pieces) is the same as Parakeet's. Qwen gives no word times, so each line keeps its piece's times, as a server file job's does. Its llama-server starts with the pass, takes the GPU from dictation's warm Qwen, and stops when the pass ends; a Qwen that cannot start or fails twice in a row fails the pass (`final.failed`) rather than falling back to Parakeet halfway, and `final.started` and `final.done` name the model that ran. A pass on Qwen gets 300 s more than its budget, for llama-server's start. One Qwen pass runs at a time app-wide, since a second Metal llama-server stops the first: a pass that would start beside one records `final.started` and waits its turn. A quit that outlasts its 5 s grace stops the running passes, Worker and llama-server both, and leaves `final.started` for the next start's catch-up, which runs the setting's model. **`fusion`** runs several engines instead: the `fusion` preset's list (`asr.final.engines`, by default Qwen3-ASR, Whisper large-v3 and Parakeet) joined by `asr.fusion` (confidence ROVER by default), through the same `runEngines` a file job on that preset runs. The pass first cuts every part and channel into its pieces, keeping a 16-bit copy of each piece's audio (about 0.25 GB per hour of a two-channel call, on top of the engines and not counted by `asr.memoryBudgetMb`), then each engine in turn decodes all of them with one GPU model loaded at a time, and the lines come from the fused words, named `rover-conf(<ids>)`. Of the list, only the engines that are downloaded run; with none downloaded the pass runs what `auto` runs, and `akou finalize --model fusion` is refused. An engine over the memory budget (`asr.memoryBudgetMb`) never loads, one that will not load or goes down during the pass is dropped and the rest finish, and only the last engine going down fails the pass. The pass gets its budget once per engine, plus 300 s when Qwen is in the list, and waits its turn on the one Qwen line like a Qwen pass. `akou start --final` (`POST /calls {final}`, `akou_start {final}`) sets the model for one call, recorded in `call.created`, so the catch-up after a restart runs it too.
4. **Names carry over.** Each final cluster maps to the live cluster with the largest time overlap, jointly across the call (Hungarian assignment), written as `speaker.map`. A live name applies to the final layer automatically. Below 60 % overlap the mapping is a `speaker.suggest` for the user to confirm.
5. **Whole-timeline rule.** VAD only proposes cut points. Nothing above silence is skipped. The spike showed Silero dropping a short "Thanks." after 0.8 s of silence at every setting tried, so a VAD-gated final pass would lose words.
6. **Output:** `seg` events with `layer: final`, a `final.part.done {part}` as each part's segments are written, then one per-call `final.done` with `parts[]`, skipped spans and stats (and the languages, when a model reported them), and the `model` it decoded with; on `fusion` also `engines[]`, the engines that decoded, and `dropped[]`, each one left out with its reason. If the call channel had energy but produced no text, `final.done` carries a warning.
7. **Progress.** Before its figures move, the pass names its step: `starting` (its model loading, Qwen's llama-server or Parakeet), `speakers` (the whole-call speaker labels), then `decoding`; a Qwen pass behind another says which call it waits for. While the pass decodes, the app keeps in memory how much of the call it has covered: each channel with sound counts by the audio decoded on it, scaled to the call's length, so the figure moves evenly through a one-part call. It is never written to the log. `GET /calls/{id}` has it as `final.progress {done_s, total_s, model, step, waiting}`, `GET /status` as `finals[]` and, for the last call, `last.final {state, model, done_s, total_s, step, waiting, endedAt, skipped, warning, error}`; the app pushes its status to the window on each new step and at most every 2 s while a pass decodes, so the note reads `final transcript: starting Qwen`, `labelling speakers (Qwen)`, then `running, 37 of 152 min (Qwen)` with the bar at that fraction, and `akou status` prints the same after `Final:` (also `ready (Parakeet), 1 span skipped` or `failed (…)` for a pass that ended in the last hour).

The final pass runs at below-normal priority, in its own Worker, and never competes with a live recording. Target: at most 10 % of call length on Apple Silicon, 25 % on a 4-core x64.

### 3.4 The diarization helper, `akou-diarize/1`

Nemotron 3 Diarization runs in a Rust child process, `akou-diarize` (`native/akou-diarize`), built on [parakeet-rs](https://github.com/altunenes/parakeet-rs) and [ort](https://github.com/pykeio/ort) with ONNX Runtime 1.28 linked statically. Why a process of its own:

- sherpa-onnx has no Sortformer model, so the model cannot run through the recognizer's runtime.
- ONNX Runtime's Node addon works inside Bun, but on Windows its `onnxruntime.dll` and sherpa-onnx's have the same name, and Windows gives both addons whichever loaded first. It also needs the MSVC runtime DLLs sherpa-onnx links statically, and it opens a connection to Microsoft's telemetry service on load unless `ORT_DISABLE_TELEMETRY` is set before the process starts. The helper has none of these: one static ONNX Runtime, telemetry switched off before the first session (`ort::init().with_telemetry(false)`).
- A model that crashes or hangs takes the helper with it, never the recording, the live transcript or the app.

```
akou-diarize run --model <nemotron3_diar_v3.onnx> --mode final|live [--threads N]
stdin   frames: 1 byte kind, u32 little-endian length, payload
          a  f32 little-endian samples, 16 kHz mono, appended to the stream
          f  decide everything appended so far
          r  forget the stream; the next audio starts a new one at sample 0
stdout  one JSON object per line
          {"type":"ready","protocol":"akou-diarize/1","version":"…","mode":"live","latency":2}
          {"type":"turn","spk":0,"start":1600,"end":32000}   samples, end exclusive
          {"type":"decided","at":26880}   every sample before `at` is decided (live)
          {"type":"flushed","at":40000}
          {"type":"reset"}                every later line belongs to the new stream
          {"type":"error","message":"…"}  then a non-zero exit
```

- **Final mode** holds the audio and decides the whole stream at once with NVIDIA's 30.4 s preset, the path measured to give NeMo's own decisions (99.98 to 100 % of 10 ms frames on real calls, DER within 0.01).
- **Live mode** decides each 1.68 s step once its 0.32 s of look-ahead has arrived: 2.0 s latency (chunk 21, right context 4, FIFO 264, cache 264, update 222 model frames). A flush decides the remainder with zero padding and the stream goes on.
- What was measured, and on which path. The real-call numbers (this geometry as accurate as NVIDIA's 1.04 s preset at half the compute, and as accurate as the final pass on the first 20 minutes of real calls) came from a benchmark harness that computed features over the whole stream and sliced them per step, and they score the model's raw output at a 0.5 threshold. The shipped live mode computes each step's features from that step's audio alone (parakeet-rs's `feed`), and the final pass smooths the turns (3.3) before it cuts at them. No real-call number exists for the shipped live path. It was checked against NeMo itself on synthetic speech only: on 62 s of three generated voices, the helper's final mode matches NeMo's offline preset on 100 % of 10 ms frames, and its live mode, fed 0.1 s at a time, matches NeMo at the same geometry on 99.98 % (DER 0.02 %); on 250 s of four generated voices, live mode matches the whole-stream-feature path on 97.5 % of frames and on the speaker of every sentence. Carrying the step's left context into its features belongs upstream in parakeet-rs.
- parakeet-rs 0.3.8 fails ("Array has a non-contiguous layout") when a whole stream, or a live remainder, is decided as one chunk of a multiple of 8 feature frames. The helper pads such audio with up to 10 ms of silence and clips every turn back to the real audio, so no caller ever sees the padding (TRAPS). 0.4.0 fixes the layout upstream; the padding stays until a run against the real model shows every length decides without it.
- The client (`src/main/asr/nemotron.ts`) starts one helper per final pass and one per live transcriber, with `asr.threads` threads each. The final pass waits up to 300 s for the ready line, which comes once the model is loaded, then a quarter of the audio's length, at least 30 s, for the answer. A call's final pass caps the whole wait at half its budget, so decoding keeps the rest. On a busy machine the model load is the slow part, so the answer's wait never counts it (TRAPS). Measured on an Apple M4 at 2 threads: live at 5.6 times real time and about 1 GB resident, the final pass at over 40 times real time. The CoreML provider cannot take the graph (dynamic cache shapes), so v1 runs on the CPU.
- The model is the ONNX export published with parakeet-rs, pinned to a revision and a SHA-256 in `models.ts`; the weights are NVIDIA's under OpenMDW-1.1. The `diarize` CI job runs the real model through the helper on macOS, Linux and Windows, in both modes, over a generated conversation of two synthetic voices (`tests/fixtures/two-voices.wav`, made by `scripts/two-voices.sh`), and fails unless each mode tells the two voices apart.

### 3.5 Voices across calls

A voice a person named in one call is named again in later calls. This runs on the Host, in app mode only; server mode never learns or names a voice [VO-8]. `voices.enabled` (on by default) turns it off: nothing learns or matches, and `voices.yaml` stays. The numbers it decides by come from [gates/voices.json](gates/voices.json), per speaker embedder; the live one is TitaNet-small. While its entry has no numbers, nothing learns and nothing is named: naming a speaker saves no voice.

- **The file.** `<config>/voices.yaml` keeps, per person, up to 8 voiceprints (exemplars), each the centroid of one live label of one call (`src/main/voices/store.ts`). It stays on this computer.
- **Learning** (`src/main/voices/learn.ts`), on each `speaker.name` and `speaker.centroid`. A label teaches when it is a `c<N>` label that is its merge group's root, its name is a `speaker.name` by `user` or `agent:cli`, and its centroid has `secs` and `cons` with at least MIN_LEARN_SEC of speech. `user` is the window and its ask box. `agent:cli` is the CLI: only the app's own token may claim `X-Akou-Client: cli`, so an `ak_` key that sends it writes as `agent:api`, and an MCP client named `cli` writes as `agent:mcp`. The exemplar is kept under that name, one per (call, label): a later centroid replaces it, and a new name moves it. A label merged into another loses its exemplar, since its voice is now the group's, and the group's root teaches the name the group now shows from its latest centroid. An unmerge teaches each label its own name again, and a label left with no name that teaches loses its exemplar. A name given to a merged member teaches the group's root at once. A cleared name (`speaker.unname`) takes the label's exemplar with it, whatever the switch says. The exemplar goes first, and when it cannot be removed the name is not cleared [VO-13]. Merges and unmerges teach only with `voices.enabled` on; the removal on a merge runs always. An `app` name, an MCP agent's name, a name found by voice and an offer never teach [VO-5]. The consistency score is kept and gates nothing.
- **Matching** (`src/main/voices/match.ts`), on each `speaker.centroid` only. Each centroid write of a label is one decision for that label, made in the order the writes land, the same way the voices evaluation (`scripts/eval/voices.ts`) drives the same function, so its numbers describe the app. People shown on other labels of the call, by a typed name, a voice name or an offer, are left out. So are people refused on this label or withdrawn from it, and the exemplars this call taught. A decision writes `speaker.voice` by `app`: `named` or `offered`, with the score to 2 places. A label whose voice moves away from its name gets `refused` for it first, then a new decision without that person [VO-10] [VO-11]. A label with a typed name is left alone, and a name typed after a voice name wins and teaches [VO-1]. A typed name also takes its person from any other label that shows the name by voice: that label gets `refused` by `app` at once. The evaluation has no typed names, so this changes none of its decisions. A label's centroid is written when it first holds 20 s of speech, at the call's five-minute writes, which run on one timer for every label, and at each part end (3.2), so a label can first be compared at a five-minute write before it reaches 20 s.
- **One queue.** Learning and matching run one event at a time. A decision reads the fold and writes its events in the same turn, so it never acts on a fold a later event changed. The file is read again only when it changes on disk.
- **Purge.** A call deleted for good (Empty trash, or the purge at start after 30 days) loses its exemplars, in every mode; a trash and a restore keep them [VO-4]. When the file cannot be read at that moment, the call's id waits in `voices.yaml.forget` and leaves the file at the next read that works, after a restart too.
- **The log** gets counts only, never a name or a vector.
- **What the user is told.** The user pages say plainly what akou keeps and how to remove it ([how-it-works.md](how-it-works.md#voices-you-named), [faq.md](faq.md)): a voiceprint for each speaker the user named in a call, from MIN_LEARN_SEC of speech, at most 8 per person and 150 people, in `voices.yaml` in the config folder at mode 0600; computed and kept on this computer only and never sent (no voices door returns a vector; the call's own `events.jsonl` holds a centroid per speaker, named or not, which keeps labels steady (3.2), goes when the call is deleted for good, and reaches only the app's own token through `akou events` and the events routes, never an `ak_` key or the export [VO-6]); nothing trains a model, since learning keeps centroids and matching compares them; the 3-year expiry and the purge; the window, CLI, API and MCP doors below; `voices.enabled` on by default, and off stops learning and matching and keeps the file; no voice recognition in server mode.
- **Doors** (6.1, 6.2, 6.4). The user lists, renames and forgets voices, forgets what one call taught, and refuses a name found by voice on a speaker; confirming one is naming the speaker with it, one `speaker.name`. Only the user on this computer reaches them: the window and the app's own token, never an `ak_` key [VO-8]. With `voices.enabled` off, list and forget still work, so the user can always see and remove what akou kept; rename and refuse answer 409 `voices_off`. Forget and rename run on the Host's queue, and each leaves a tombstone in `voices.yaml.tombstones` (mode 0600, written to a temporary file and renamed): `{kind: "forget", all | name? | call?, at}` or `{kind: "rename", from, to, at}`, names and call ids only. `at` is the wall time when the user asked, taken before the request waits in the queue, and never at or before the newest stamp in the file, so stamps only grow, across restarts too. A name reaches the Host only as it is written, so it is newer than every stamp so far: when the clock reads at or before the newest stamp (it went back, or a stamp came from a clock that ran ahead), the name gets a `{kind: "lift", call, seq, at}` stamp of its own, used instead of its `t`. A forget keeps its tombstone even when the file held nothing yet (a name with too little speech to learn from, or a call not loaded): a call akou keeps or a name on a speaker of a loaded call answers 200. The tombstone is saved before the file is edited; when it cannot be saved, the forget or the rename answers 500 `voices_not_saved` and changes nothing. A teaching `speaker.name` whose event time `t` is at or before a forget that covers it (all, its call, its name, or its name in its call) teaches nothing; one before a rename teaches under the new name. The rule keys on the name event itself, so it holds in every call, loaded or not, after a merge, an unmerge or a restart. Wall time and not the log position decides, since a forget spans calls and each call counts its own positions. Any newer name lifts the tombstones before it, but only a teaching name teaches. The tombstones are read at start; one leaves only when every call akou keeps, the trash included, was created after it, and none leaves while a call is being restored from the trash [VO-12]. Every voices answer carries names and statuses only: the call roster's `voice` is `{name, status}`, and no voices door returns a voiceprint or a score. Text a person reads marks a name found by voice as `Ben (voice)` and an offer as `Speaker 2 (Ben?)`; the pack says `(recognised by voice, unconfirmed)`.

### 3.6 The cloud engine (opt-in)

akou transcribes on the user's own machine, and that stays the default. The `cloud` preset is the one exception the owner can switch on: a file job sends its audio to a large language model that understands audio natively, and the model writes the transcript. Such a model can follow a noisy, code-switched or domain-heavy recording better than a local recognizer, and it can say how things were said. It costs the owner per request or from their Codex allowance, and the audio leaves the machine, so it is never the default and never a fallback for anything else.

**What a person or an agent types.** Nothing new to learn: `cloud` is one more preset, beside `fast`, `best` and `fusion`.

- CLI: `akou transcribe note.m4a --preset cloud --language es`, with `--annotate` or `--plain` to override `asr.cloud.annotate` for this job.
- MCP: `akou_transcribe {path, preset: "cloud", annotate?}`.
- API: `POST /v1/jobs` with `preset=cloud` and an optional `annotate` (`true` or `false`), the same multipart request as every job. `annotate` with any other preset is 422 `bad_field`: no other engine writes the cues.

The desktop app takes the job itself and a server takes it the same way, so one setting serves both. The result has the usual shape (SV-J4): `engine.preset` is `cloud`, `text` and `segments` hold the model's words, and `warnings` says when the job fell back to a local model.

**The settings.** Read at each job:

| Setting | What it is |
|---|---|
| `asr.cloud.route` | How the model is reached. `codex` (the default): the user's own Codex sign-in, through the Codex CLI on this computer (see "The Codex route"), with no key in akou. `api`: the three values below. Set in the config file or the window, never over the API. |
| `asr.cloud.effort` | The reasoning effort the Codex route asks for: `low` (the default), `medium` or `high`. On Spanish dictations `low` wrote the same words as `medium` and `high`, with fewer tokens and less wait; `medium` marks pauses a little more finely when annotating. The `api` route sends none. |
| `asr.cloud.url` | The `api` route: the base of an OpenAI-style API whose chat route takes audio: OpenAI's own, Gemini's OpenAI-compatible route, or a local model server. `https`, or `http` to this machine only. Empty, the default: the preset is off. Set in the config file or the window, never over the API, because it decides where audio goes. |
| `asr.cloud.model` | The model the route asks, by its own name. On the Codex route, empty asks `gpt-6.3-astra`, which takes audio; on the `api` route it must be set. |
| `asr.cloud.apiKey` | The bearer. On macOS the desktop app keeps it in the login Keychain, as `provider.apiKey` (5.3); on Windows, on Linux and in server mode it stays in the config file, which only its owner can read. Never shown back, never logged, never part of an error. |
| `asr.cloud.annotate` | Off by default, and a job's own `annotate` wins over it. On: the model also marks how things were said, as short cues in square brackets where they happen (`[laughs]`, `[hesitant]`, `[pause]`, `[emphasis]` before a stressed word). The cues are part of the text. |
| `asr.cloud.fallback` | `local` (the default) or `error`, as `dictation.remote.fallback` is. |

The preset is available in the desktop app on the Codex route with no setting at all: naming `cloud` on a job is the opt-in, and a Codex that is missing or signed out is a failure of that job (below), not a refusal. On the `api` route it is available once the URL, the model and the key are set and the URL passes its check. A server takes the `api` route only. Until then a job naming it is refused 409 `preset_unavailable` before the upload is kept, with the settings to set in the message, and `GET /v1/server` lists it as unavailable.

**How a job runs.** The cloud engine is one more `FinalEngine` (`src/main/asr/cloud.ts`), next to Qwen on llama-server and Parakeet on sherpa-onnx, so a cloud job goes through the job pass every other job takes (3.3, SV-J7): the upload is decoded to 16 kHz mono, the VAD trims and cuts it, the speaker model labels it when asked, and the engine decodes the pieces.

- **Long units.** A local engine decodes one piece per pause. A cloud model is priced and paced per request and hears a sentence better with the ones around it, so the pass joins the pieces in order into units of up to 120 s (`FinalEngine.unitSeconds`). A diarized job joins only pieces of one speaker, so each unit keeps one label. A ten-minute file is about five requests, and each unit is one segment.
- **One request per unit.** On the `api` route, `POST <url>/chat/completions` with the model, a system turn of instructions, and the unit as a 16 kHz 16-bit WAV `input_audio` part, base64, about 5 MB at 120 s. No temperature and no token limit are sent: reasoning models refuse both.
- **The instructions.** Write what is said, word for word, in the language each word is spoken in; never translate, summarise or complete; keep fillers and false starts; answer with the transcript only, or exactly `[no speech]`, which becomes empty text. A language the job names is stated, not forced: Qwen showed that forcing a language on a mixed recording turns the other language into a translation with no sign of it. The job's keywords are listed as spellings. `asr.cloud.annotate` adds the cues.
- **No word times.** The model gives text only. A unit's words keep the unit's times, as Qwen's words do without the aligner.

**The Codex route.** The user's ChatGPT plan, or Codex's own API key, already pays for an audio-capable model, so akou reaches it the way an app built on Codex does, with no key of its own (`src/main/asr/codex-app-server.ts`):

- **One program, many units.** The engine starts `codex app-server` (the Codex CLI's JSON-RPC program, found on `PATH` or through the login shell, as the ask box finds it in 5.3) at a job's first unit, sends `initialize` as `akou`, and reads `account/read`: no account is "Codex is not signed in". It keeps the program between units and jobs, and stops it after two idle minutes or when the Worker lets the engine go.
- **One ephemeral thread per unit.** `thread/start` with the model, `ephemeral: true` (nothing goes into the user's Codex history), a read-only sandbox, no approvals, akou's instructions as `baseInstructions` in place of Codex's own system prompt, and a config that switches off web search, the user's MCP servers, skills, apps and plugins. Then one `turn/start` with the effort and two inputs: the unit as a `localAudio` WAV, written to a private folder (mode 700) and deleted after the turn, and the line "Transcribe this audio.". The answer is the last `agentMessage`; `thread/tokenUsage/updated` goes to the log.
- **What it costs.** Codex's default prompt and tools were about 13.1k input tokens per turn on one account. akou's instructions and the lean config bring that to about 6.6k, plus about 20 tokens per second of audio; the model's own tool list is the rest, and no setting removes it. A two-minute unit is about 9k input tokens, of which Codex often serves part from its cache. That is spent from the user's Codex allowance, not billed per request.
- **Where it runs.** OpenAI allows Codex's sign-in in local and open-source apps and not in hosted or commercial services, so the route runs only in the desktop app, for the person signed in on that computer. A server refuses it and names the `api` route instead.
- **Failures** are told apart and each falls back as any cloud failure does: no `codex` program ("Codex is not installed"), not signed in ("run codex login"), a refused model, a usage limit or a failed turn (Codex's own words), no answer within the unit's budget. A program that died or did not answer is replaced and the unit tried once more; the others end the pass at once.

**Dictation and the Settings card.** A dictation can use the cloud too, and the window shows where the audio goes:

- `akou dictate note.wav --engine cloud`, and `engine=cloud` on `POST /v1/dictations` or on a retry, send one clip. `dictation.engine` `cloud`, set in the window or the config file (never over the API, and never by a per-app rule), makes it the engine of every dictation. Either way the recording stays on this machine until the release, and the finished recording goes as one request per two minutes of it, as `remote` sends it (DC-R1): the cloud never receives a live stream, so the pill's live words, when shown, come from this machine. A failure decodes the same recording with `fast` and the pill says "cloud failed, used fast", or, with `asr.cloud.fallback` `error`, ends the dictation in its error state.
- The Settings page's Cloud transcription group opens with a row that says who gets the audio ("OpenAI" on the Codex route, the URL's host on the `api` route), whether Codex is installed and signed in on this computer (`GET /v1/cloud`: Codex is started and asked for its account, with no audio sent), and a Test button (`POST /v1/cloud/test`: one second of quiet sent as a real request, its round trip or its refusal shown as it came).

**Failures never lose audio.** An answer with no text, a malformed one, or only blanks is a failure like any other; only `[no speech]` is an empty transcript. An error keeps at most 200 characters of a refusal's body, with the key and any bearer cut out. The upload stays on disk until the job ends, as for every job. No answer within 60 s plus 1 s per second of audio, a 429 or a 5xx is tried once more after 2 s. A second failure, or a refusal a retry cannot change (a wrong key, an unknown model, a model that takes no audio), ends the cloud pass at once instead of halving every unit (3.3 step 4). Then `asr.cloud.fallback` decides: `local` runs the same samples through this machine's own recognizer (so a cloud job's admission counts Parakeet's files as it counts any job's) and the result's `warnings` names the failure; `error` fails the job `cloud_unavailable` with the reason. Only a 413 refuses one unit, which the pass halves as it halves any refused span. A client always still has its own file.

**Privacy, stated once.** Audio goes to the cloud only for a job, a clip or a Test that names `cloud`, or a dictation once the owner made `cloud` dictation's engine in the window: in the desktop app over the user's own Codex sign-in, or over the `api` route once the owner set its three values. `auto` never resolves to it, `server.default_model` and `server.dictation_engine` refuse it (it is never a default), a server sends a `cloud` job to another akou (`server.remotes`) only when that akou offers the preset, which its own owner switched on, the Wyoming door neither lists nor takes it (a voice satellite's audio is not sent out by its name), and neither the route nor the URL is writable over the API, so a leaked token cannot point the audio elsewhere. Audio that leaves the machine goes over TLS.

**What comes next, in this order.**

1. **The Dictation page's engine selector**, so `cloud` is chosen there as `remote` is, instead of in the config file or by the engine key alone.
2. **A call's final pass.** `asr.final.model` `cloud`, so the accurate pass after Stop can run on the cloud. Live lines stay local.


## 4. The event log

### 4.1 On disk

```
~/Recordings/akou/                       # root, configurable per workspace
  <workspace>/                           # e.g. work, personal
    2026-09-23_153612_weekly-sync/       # LOCAL start time + title slug, created with exclusive mkdir
      events.jsonl                       # the source of truth, one writer
      audio/part-001.opus                # stereo: left = mic, right = call
      audio/part-002.opus
      notes.enhanced.md                  # body of the latest enhanced notes
      logs/capture-part-001.log          # helper stderr
      .akou.lock                         # writer pid; a second writer refuses
```

Windows uses `%USERPROFILE%\Recordings\akou`. Config, the API token, templates and `runtime.json` live in `~/.config/akou/` (macOS and Linux) or `%APPDATA%\akou\` (Windows).

Folder names are unique by construction. akou never writes into an existing call folder except through `restart`, so there is no overwrite policy to get wrong. There is no `current` symlink; "which call is live" is answered by the API.

### 4.2 Rules

- **One writer.** Only the app's main thread appends, with one `write()` per line, `fsync` every second and at every lifecycle event. Workers, the window, agents and the final pass all send events through it.
- **Every event** has `seq` (gap-free integer per call), `t` (epoch ms at write) and `type`.
- **Nothing is rewritten.** A correction is a new event with the same `id` and a higher `rev`. Readers keep the highest `rev` per id. A live reader holding a cursor receives revisions as ordinary new events, so corrections never break it.
- **Torn last line** (power loss) is ignored by readers and truncated by the app at the next open.
- **Layers.** Live segments have ids `l000031`, final segments `f000031`. The `best` view shows the final layer for every part that has `final.part.done`, else live. The live layer is never removed, so an agent holding `#l000031` can always resolve it.
- Size: about 1 MB per hour.

### 4.3 Schema (version 1)

```json
{"seq":1,"t":1790170572000,"type":"call.created","id":"01J8Z6Q4M2VX0K7B3D4E5F6G7H","schema":1,"workspace":"work","title":"Weekly sync","tz":"America/Chicago","user":"Ana","akou":"0.1.0","template":"standup"}
{"seq":2,"t":1790170572410,"type":"part.started","part":1,"file":"audio/part-001.opus","wallStart":1790170572392,"monoStart":123456789,"mic":"MacBook Pro Microphone","call":{"mode":"system","exclude":["akou Graphics and Media"]},"capture":"akou-capture 0.1.0"}
{"seq":57,"t":1790170710100,"type":"seg","id":"l000031","rev":1,"layer":"live","part":1,"ch":"call","spk":"c2","a0":131.2,"a1":136.9,"w0":1790170703592,"w1":1790170709292,"text":"we should move the build to the new box","lang":"en","model":"parakeet-tdt-0.6b-v3-fp32"}
{"seq":58,"t":1790170711000,"type":"speaker.name","spk":"c2","name":"Ben","by":"agent:claude-code"}
{"seq":64,"t":1790170741000,"type":"note","id":"n0004","rev":1,"text":"build -> new box?","w":1790170740800,"afterSeq":63,"by":"user"}
{"seq":90,"t":1790170900000,"type":"health","part":1,"ch":"call","state":"dead","silentFor":12,"rebuilds":1,"detail":"output running, probe heard audio, rebuilding"}
```

| Type | Fields beyond the envelope | Purpose |
|---|---|---|
| `call.created` | `id`, `schema`, `workspace`, `title`, `tz`, `user`, `akou`, `template?`, `final?` | Always `seq` 1. `final` is the call's own final-pass model (`akou start --final`) |
| `call.renamed` | `rev`, `title`, `by` | The call's title from now on; the highest `rev` wins over `call.created`'s. The folder keeps its first name |
| `call.moved` | `rev`, `workspace`, `by` | The call's workspace from now on, written after its folder moved into that workspace's folder; the highest `rev` wins over `call.created`'s |
| `call.ended` | `reason: stop \| interrupted \| abandoned` | `abandoned`: an `interrupted` call with no resume for 24 h, closed at the next app start |
| `call.failed` | `stage`, `error` | A start that never captured; this is the only event for that outcome. The folder and any audio are kept and listed as failed |
| `part.started` | `part`, `file`, `wallStart`, `monoStart`, `mic`, `call`, `capture` | The (wall, monotonic) anchor pair |
| `part.ended` | `part`, `reason: stop \| restart \| helper-exit \| killed \| crashed \| cancelled \| low-disk`, `fileSeconds` | `low-disk` is designed, not built: the protective stop below a free-space floor ([COMPETITOR-MATRIX.md](ux/COMPETITOR-MATRIX.md) REC-02) |
| `pause` / `resume` | `part`, `a`, `wall`, `mono` | Time with no audio. Resume re-anchors |
| `mute` / `unmute` | `part`, `a` | The timeline continues; mic is zeros |
| `gap` | `part`, `a`, `wallFrom`, `wallTo`, `reason: sleep` | Detected from a monotonic jump |
| `seg` | `id`, `rev`, `layer`, `part`, `ch`, `spk`, `a0`, `a1`, `w0`, `w1`, `text`, `lang?`, `model`, `echo?`, `by?` | A revision may carry only changed fields. `text: null` retracts |
| `speaker.centroid` | `spk`, `vec` (base64 float32), optional `secs` (seconds of speech, 1 decimal) and `cons` (0 to 1, how well the cluster's lines agree with their own direction, 3 decimals; a cluster holding two voices scores lower) | Live clustering state, and the speech and consistency of each cluster, restored with it; a cluster restored without `cons` scores only the lines heard after the restore |
| `speaker.merge` / `speaker.unmerge` | `from`, `into` | Applied at read time |
| `speaker.name` | `spk`, `name`, `by` | Latest wins |
| `speaker.unname` | `spk`, `by` | Takes every typed name before it off the speaker's merge group, and counts each, and a voice match it had replaced, as refused for every member, so none comes back. A reader older than the event skips it and shows the old name |
| `speaker.voice` | `spk`, `name`, `status: named \| offered \| refused`, `score?`, `by` | A name akou found by voice (`named`, `offered`), or the user's refusal of one (`refused`). The latest per (`spk`, `name`) wins, and a `refused` cancels that name. Any `speaker.name` beats it, written before or after. Never in the decode list |
| `speaker.map` / `speaker.suggest` | `final`, `live`, `overlap` | Final-to-live identity |
| `note` / `note.del` | `id`, `rev`, `text`, `w`, `afterSeq`, `by: user \| agent:<client>` | Notepad lines |
| `note.done` | `id`, `done`, `by: user \| agent:<client>` | Ticks an action or unticks it. The latest per note wins; the note keeps its text, its `rev` and its author. It does nothing to a note that is not an action. A reworded action keeps its tick, and a note that stops being an action loses it. A reader older than the event skips it and shows the action open |
| `remember` | `id`, `rev`, `text`, `by` | Agent memory, included in every pack. Same id with a higher `rev` corrects it; `text: null` retracts it |
| `memo` | `rev`, `body`, `coversSeq`, `by`, `model` | Rolling memo (covers `seq` 1 to `coversSeq`) |
| `chunk.summary` | `from`, `to`, `body`, `model` | Cached map-step summary of one enhancement chunk. Never read as the memo |
| `ask` / `answer` | `id`, `q`, `by` / `ask`, `text`, `cites[]`, `model`, `pack{mode,tokens}` | Q&A history |
| `enhanced` | `rev`, `template`, `file`, `coversSeq`, `by`, `model`, `cites[]` | Enhanced notes |
| `vocab.used` | `entries[]`, `files[]`, `sha256[]`, `model` | The decode list and vocabulary files in force; written at call start and on every change |
| `vocab.add` | `id`, `rev`, `term`, `heard[]`, `by`, `segs[]?`, `decode?` | Call-scoped vocabulary entry: a read-time pair for this call (all segments, or only `segs`) and a decode entry unless `decode: false`. `term: null` on a revision retracts it. Layered over the workspace files |
| `vocab.learned` | `id`, `rev`, `term`, `heard[]?`, `by`, `lines?`, `kept?`, `vocab[]?`, `was?`, `created?` | A term a fix learned, for the agents following the call (section 5.4): `kept` is `workspace`, `global` or `call`, `vocab` the call's `vocab.add` ids it came with, `lines` the lines this fix changed, `created` whether this fix wrote the term's file entry. `term: null` on a revision takes it back; a new `term` with `was` renames it. Changes no rendering |
| `vocab.propose` | `id`, `rev`, `term`, `heard[]`, `by`, `evidence`, `status` | A proposal from the post-call pass or an agent; inert until `accepted` |
| `health` / `asr.lag` | `part`, `ch`, `state`, `silentFor`, `rebuilds`, `detail` / `part`, `seconds` | Written on state change only |
| `final.started` / `final.part.done` / `final.done` / `final.failed` | `pid`, `model?` / `part` / `parts[]`, `languages[]?`, `skipped[]`, `warning?`, `model?`, `engines[]?`, `dropped[]?` / `step`, `error` | `final.part.done` is per part and drives the `best` view; `final.done` is per call |
| `share.started` / `share.stopped` | `bind`, `expires`, `include` | Audit trail |
| `export.done` / `hook.done` / `webhook.done` | `path`, `sha256` / `name`, `exit`, `ms` / `url`, `status`, `attempts` | Hand-off |

Provisional lines are never in the log.

### 4.4 Clocks

Two times per segment, both stored:

- `a0`, `a1`: seconds into that part's audio file. Used only to seek playback.
- `w0`, `w1`: UTC epoch milliseconds, computed at write time from the helper's `capture_ns` through the part's anchor pair and every `resume` and `gap` anchor after it. Paused time and sleep are therefore reflected correctly, and a system-clock change mid-call cannot bend earlier timestamps.

Rendering rules, enforced in code:

- Every surface a person or a model reads shows **local wall-clock time**, `15:41:07`, with the zone stated once. Offsets into the call are never rendered as bare `mm:ss`. The old agent once reported "00:20" as twenty past midnight; a model cannot make that mistake if it never sees an offset.
- Elapsed time appears only with a label ("12:30 into the call") as a secondary field.
- Sort order for simultaneous lines is `(w0, mic before call, seq)`, defined once in the reader.
- Export file names come from the local start time, with the zone in the frontmatter, so a late-night call is filed under the right day.

### 4.5 Restarts, failures, crashes

- **Restart** (user, agent, or automatic): `part.ended {reason: restart}` then `part.started {part: n+1}` in the same folder on the same clock. The app starts the new helper before stopping the old one. Restarting a call whose last audio is over an hour old asks for confirmation in the window and needs `--force` on the CLI.
- **Helper exit**: automatic restart, up to five in ten minutes, then `interrupted`.
- **App crash**: at the next start, a part with no `part.ended` gets `part.ended {reason: crashed}` with the duration read from the Opus file's last granule. The call shows "ended unexpectedly" with Restart offered. The final pass runs.
- **Failed start**: `call.created` is written before capture opens; a failure writes `call.failed` and keeps the folder. `akou calls --failed` lists them; nothing ever points at one as live.
- **Quit**: ElectroBun's main script swallows SIGINT and SIGTERM, so the app flushes and finalizes from its own before-quit path: stop the helper (5 s budget), `fsync` the log, then exit. `akou quit` uses that path over the API.

### 4.6 The fold

`fold(events) -> CallView` is a pure TypeScript function in `src/core/log/`: current segments of the chosen layer, speaker map, names, notes, memo, remembered lines, the per-call vocabulary (`vocab.add` layered over the workspace files) and the corrected text it yields per segment beside the raw text, open proposals, parts, health and live state. It is incremental, so each new event updates the view in constant time (a `vocab.add` re-renders only the segments its heard forms occur in), and it is the only reader of raw events. Every surface uses it. It has its own test suite from M1, including a reader that holds live ids across the switch to the final layer and one that checks a mid-call `vocab.add` changes the rendering of an earlier segment without touching its raw `text`.

## 5. The notes loop and the live query engine

### 5.1 Notepad

A plain-text pane beside the transcript. What the user types becomes a `note` event when they press Enter, and not before; Shift+Enter starts a new line in the same note. `w` is the wall time of the first keystroke and `afterSeq` the last segment visible then, so the model can tie "build -> new box?" to the transcript around that moment. A note left untouched for more than a minute is timed again at the next keystroke or at the Enter that sends it, so a note begun, left and sent minutes later sits where it was sent. Edits are `rev+1`. Markdown-lite markers on a note's first line: `- `, `[] ` (action), `? ` (open question), `# ` (section). An action can be ticked: a `note.done`, never a new revision, written out as `[x] ` in exports and in what a model reads. Clicking a note's time gutter scrolls the transcript there and plays audio from it.

Agents add notes too (`akou note`, MCP `akou_add_note`). Those carry `by: agent:<client>` and render with a line of that agent's own at the left, so the human and the agent are two visible authors of the same notepad.

### 5.2 Templates and enhanced notes

Templates are Markdown files with frontmatter in `~/.config/akou/templates/`. Five ship: General, One-on-one, Standup, Customer call, Interview. Frontmatter holds `name`, `match` (title keywords for automatic choice) and the sections, and each section body is an instruction:

```markdown
---
name: standup
match: ["standup", "daily"]
---
## Updates per person
One bullet per speaker: done, next, blockers.
## Decisions
## Action items
Owner, task, due date if said. Format "- [ ] owner: task".
```

The window does not show enhanced notes or Enhance. Enhance stays in the CLI (`akou enhance`), the API and the MCP tools, and notes already written stay in the export's Notes section and `GET /calls/{id}/enhanced`.

**Enhance** runs after `final.done`, and on demand during the call ("Enhance so far"). The input is built by the same context builder as questions: the template, every user note verbatim with the transcript from 90 s before to 30 s after it, the memo, agent `remember` lines, and the whole transcript if it fits 20k tokens. Past that, a map step summarises 15-minute chunks (cached as `chunk.summary` events so a re-run does not pay twice; the pack and `akou_memo_get` never read them) and one reduce step follows.

Output rules: the user's own lines are kept word for word and marked as theirs; every added bullet cites at least one segment id. A deterministic check drops any bullet whose cited ids do not exist or share no content word with the cited lines, and it applies to every provider including the harness. The result is stored as `enhanced {rev}`, so re-enhancing with another template keeps both. If the enhancement came from the live layer and the final layer lands later, akou re-enhances automatically, except with the harness provider ([providers.md](providers.md)) or when the user edited the enhanced notes; then `akou enhance` runs it again on request, since the window does not offer Enhance.

### 5.3 The provider: the user's own harness by default

akou has no cloud and needs no API key. The default intelligence is the coding-agent subscription the user already pays for. It works in both directions, and both are fully supported:

1. **From the harness.** Inside Claude Code or Codex, the user or the agent starts and stops recordings, asks about the live call, names speakers and adds notes, through the MCP server and the skill (section 6).
2. **From the window.** The ask box and Enhance drive the locally installed harness as a provider. akou brokers the small context; the harness does the thinking. When an agent is already following the call (section 5.5), a question typed in the ask box goes to that agent first, and the provider is the fallback.

The `Provider` interface in `src/main/llm/provider.ts`:

```ts
interface Provider {
  readonly id: "harness" | "openai-compatible" | "anthropic" | "command" | "none";
  available(): Promise<{ ok: true; detail: string } | { ok: false; reason: string }>;
  complete(req: { system: string; prompt: string; maxTokens: number },
           onToken: (t: string) => void, signal: AbortSignal): Promise<{ text: string; model: string }>;
}
```

**HarnessProvider**, how it works:

- **Discovery.** At start, akou resolves `claude` and `codex` through the user's login shell (`$SHELL -lc 'command -v claude codex'` on Unix, `where` on Windows), because an app bundle gets a minimal environment. Results and versions are cached in `runtime.json` and shown in `akou status` and Settings. The user can pin a path.
- **Invocation.** Claude Code: `claude -p --output-format stream-json --verbose --include-partial-messages --input-format stream-json --tools "" --strict-mcp-config --no-session-persistence --system-prompt …` with the prompt on stdin as one stream-json user message (stdin closes after the `result`), run in an empty scratch directory so no project instructions load, with no tools. `--include-partial-messages` is what makes the answer stream token by token; `--strict-mcp-config` with no MCP config keeps the user's MCP servers out, which cut the context of a one-word prompt from about 17k tokens to about 3k. Codex: `codex exec --json --sandbox read-only -` (the trailing `-` makes Codex read the prompt from stdin), same scratch directory. It also needs `--skip-git-repo-check` (the scratch directory is not a repository) and runs `--ephemeral`. `--json` is flagged experimental in the Codex CLI reference, so the parser checks the Codex version first. Tokens are parsed from the streamed JSON and forwarded over RPC to the ask box as they arrive.
- **Session reuse.** For repeated questions on one call, Claude Code's `--resume` keeps the transcript prefix in the harness's own context so the stable pack prefix is not re-sent. Measured in M2; off if it costs more than it saves.
- **Latency and cost.** We estimated 2 to 5 s to first token (harness start-up plus model) and 6 to 15 s for a full answer. Gate G7 measured 2.7 to 10.4 s to first token through Claude Code and 5.3 s through Codex, and 4.1 to 13.2 s for a full answer; most of the wait was the harness starting ([#383](https://github.com/GeiserX/akou/issues/383)). Each spawn loads the harness's own user-level context (skills, commands, hooks, plugins, and the user-level instruction file where one exists), even in a scratch directory; project memory does not load there. To take the start out of the wait, the ask box starts the harness when it gets focus (`POST /provider/warm`): both harnesses do their start-up while they wait for stdin, so a question takes the waiting harness and only pays for the model. The waiting harness is sent nothing until a question, is stopped after 60 s without one, at quit, and exits on its own when akou dies because its stdin closes. A question from `akou ask` or an agent still starts the harness when it arrives. `--resume` (M2) exists to amortise the rest. Each question spends roughly the pack size (4 to 8k tokens) plus the answer from the user's subscription window. The rolling memo through the harness is **off by default**, because it would run unattended every few minutes; ask and enhance run only on an explicit request.
- **When it cannot run.** No harness found, a non-zero exit, a rate-limit or "usage limit" message, or no answer within 60 s: the ask box shows the retrieved excerpts (already visible after 300 ms) and a "Copy context for my agent" button, with one line naming the route that did not answer and why ("The coding agent akou runs did not answer. Claude Code reported its usage limit is reached until 18:00."). The button copies a hand-off, not the pack: the question word for word as the first line, then the call's id, the span of the call the question is about and the exact `akou context '…' -c ID` command and `akou_context` call that fetch the pack, then at most 8 matching lines as quoted call text for an agent that cannot reach akou. akou's notes to an agent (a stale memo to write) stay in the pack, so nothing in the hand-off reads as the user asking for them. One function builds it (`src/main/query/handoff.ts`) for the ask reply and for `POST /calls/{id}/context`. `akou status` shows `provider: unavailable (reason)`. Nothing is queued or retried silently.
- **Provenance.** Every `answer`, `memo` and `enhanced` event carries `model: claude-code/<version>` or `codex/<version>` and `by`. Agent-authored notes and names carry `by: agent:<client>`.
- **Terms of service.** A third-party app driving a user's own locally installed harness on their own machine, on their explicit request, is not obviously covered or forbidden by the consumer terms of either vendor. We state this in `docs/providers.md` as a risk to verify before release, not as settled. akou never automates login, never touches credentials, never runs the harness unattended by default, and always leaves the raw-API and local-model providers available under the same interface.

A user's own command (`provider.kind` `command`): `provider.command` is an argv set in the config file only, never over the API, run with the pack on stdin, the system prompt at its top unless an argument holds `{system}`, and `{system}`, `{question}`, `{call}`, `{ask}`, `{task}` filled in its arguments (and `AKOU_QUESTION`, `AKOU_CALL_ID`, `AKOU_ASK_ID`, `AKOU_TASK` in its environment). Its stdout is the answer; a non-zero exit reads its stderr the way a harness failure is read. `provider.commandLabel` names it in the window. It lets a user send the box's questions to an agent session they already run, or to `claude -p` or `codex exec` with their own flags.

Other providers: `openai-compatible` (Ollama, LM Studio, llama.cpp server, vLLM, OpenAI) and `anthropic` (the user's own key, with prompt caching). Keys go in the OS keychain: on macOS `provider.apiKey` is in the login Keychain and never in the config file (a key found in the file moves there at start; the start does not wait for the Keychain to be read, only what needs a key or saves a setting does); on Windows and Linux, until their stores are wired, and in server mode, it lives in the config file, which is the owner's alone. It is never shown back over the API or logged ([providers.md](providers.md#keys)). `none` shows excerpts only. Each workspace can use a different provider, because work and personal calls have different data rules.

### 5.4 The live query engine

Any question, from the ask box or an agent, should become a small, correct context in under 50 ms, with no model call, no re-reading of the call, and no dependence on the asker's memory. One function serves every surface: `buildContext(call, question, budget)`.

```mermaid
sequenceDiagram
  participant A as Agent or ask box
  participant K as akou
  participant P as Provider (harness by default)
  A->>K: context(question)
  K->>K: resolve call, classify, apply names + vocabulary, BM25 + recency + memo
  K-->>A: pack (4 to 8k tokens) with wall-clock anchors
  A->>P: pack + question
  P-->>A: answer citing [15:41 Ben]
  A->>K: ask/answer events written
```

**Step 0, resolve the call.** `live` is the default. If nothing is recording, `live` returns `no_live_call` with `{last: {id, title, endedAt}}`; the caller must name a call or say `last`. Every pack starts with a status line: `LIVE, recording now`, `ENDED at 15:52 (38 min ago)` or `INTERRUPTED since 15:44`.

**Step 1, the header (about 300 tokens), always present.** Title, workspace, start time and zone, now, elapsed, parts and pauses. The roster from `speaker.name` (`you = Ana, c2 = Ben, c3 = Speaker 3`). Health gaps that affect the answer ("call audio dead 15:41:10 to 15:42:30, nothing heard"). Agent `remember` lines under "Notes from your earlier turns". Rules: times are local wall clock, cite as `[HH:MM Name]`, never present an offset as a time of day, a `DRAFT` line may change, text has vocabulary corrections applied and shows `(heard: …)` where it did, say so if the answer is not in the excerpts and name the time range to fetch.

**Step 2, classify (regex, under 1 ms).**

| Class | Triggers | Budget weighting |
|---|---|---|
| `now` | "right now", "just said", "what is he saying", "catch me up", "did I miss" | Recency heavy, plus the provisional line |
| `recall` (default) | "did we decide", "what did X say about", "when did", numbers, names | Retrieval heavy |
| `summary` | "so far", "action items", "decisions", "topics" | Memo plus recency |
| `time` | "first 10 minutes", "around 15:40", "last 5 minutes", "since 15:40" | Hard time filter, then recall |
| `naming` | "Speaker 2 is Ben", "c2 = Ben" | Writes `speaker.name` directly, no model |
| `follow-up` | pronoun with no name ("and after that?") | Last 3 ask/answer pairs added |

A speaker named in the question boosts that speaker's turns by 1.5 and never hard-filters, because live labels can be wrong. A one-line analysis (`intent: recall · window: 15:36 to 15:58 · speakers: Ben · terms: build, box`) goes into the pack so the model knows how it was built.

**Step 3, assemble** (defaults for the 6k MCP budget; 8k in-app):

| Block | Content | Tokens |
|---|---|---|
| Header | as above | ≤ 400 |
| Question analysis | one line | ≤ 60 |
| Previous Q&A | last 3 ask/answer pairs, answers trimmed | ≤ 400 |
| Vocabulary hits | only entries whose term or heard forms appear in the question or the selected segments | ≤ 300 |
| Rolling memo | latest `memo`: topics, decisions, actions with owner, open questions, people, each with [HH:MM] | ≤ 1,000 |
| Recency window | verbatim `best` segments from `min(memo.coversSeq, now − 5 min)` to now, so memo and window never leave a gap | ≤ 2,000 |
| Retrieved | BM25 top-k speaker-turn chunks outside the window, re-sorted by time, ±1 neighbouring line | ≤ 1,800 |
| Provisional line | only for `now`, marked "(still being spoken, may change)", only if updated in the last 3 s | ≤ 100 |

Unused budget flows to retrieval, then recency. Echo lines are excluded.

**Whole-call mode.** If the whole rendered transcript fits 12k tokens (roughly the first 45 to 60 minutes), the in-app pack overrides the 8k budget with its own cap of 14k tokens in total. The pack is then the header plus the whole transcript. Speaker **ids** go in a stable prefix, and the roster, vocabulary hits, memo and "now" go in a dynamic tail, so naming a speaker does not invalidate a provider's prompt cache. MCP callers always get retrieval mode: `akou_context` takes a budget of at most 7,000 tokens, so its answer stays under the 8,000-token ceiling on every MCP answer (PG-M5). An agent's context is the scarce resource.

**BM25.** An in-memory index per call, about 200 lines of TypeScript, no dependency. Documents are speaker turns (consecutive segments of one speaker, 60 to 200 words, one segment of overlap). Tokens are Unicode words, lowercase, accent-folded, no stemming, with small stopword lists per configured language. Corrected and raw tokens are both indexed. Query expansion adds the vocabulary's heard forms and speaker names. k = 6, minimum score, de-duplicated by time proximity. Updated on every `seg`, revision, retraction and merge. A committed line is searchable within 200 ms.

Embeddings are off in v1. The only published measurement in this space (Parrot PR #57) found cosine search alone weak and hybrid BM25 plus embeddings strong, without measuring BM25 alone. The replay evaluation (`tests/eval/`) decides: if BM25 plus recency plus memo puts the answering segment in the pack for fewer than 85 % of questions, embeddings are added through the configured provider's `/embeddings` endpoint on a 30 s background job with reciprocal-rank fusion.

**Rolling memo.** Refreshed by the configured provider after at least 3 minutes and 1,500 tokens of new committed speech, incrementally (previous memo plus new segments), capped at 1,000 tokens, stored as a `memo` event. Items whose anchors do not exist are dropped. With the harness provider it is opt-in. In agent mode the pack reports `memoStale: true` with the uncovered span, and the skill has the agent write one with `akou_memo_put`, so the memo survives the agent's own compaction.

**Vocabulary, applied when reading.** The fold applies the user's vocabulary files (global, workspace, extra paths) and the call's `vocab.add` events to every segment it renders: a `heard` form matches as a whole word, case-insensitive and accent-folded; forms that are dictionary words or 3 characters or shorter are skipped unless the pair is call-scoped; a form that differs from its term only in case or accents corrects that exact spelling only; terms without heard forms and speaker names are fuzzy-matched (Jaro-Winkler ≥ 0.92 on tokens of 4+ characters), and neither a dictionary word nor the term with a regular English ending (`sandboxing`, `sandboxed` for `sandbox`) is ever fuzzy-corrected. The dictionary is the bundled word lists, one per language (English and Spanish today, the 50,000 most frequent words of each, from FrequencyWords, CC BY-SA 4.0): a call reads the lists of the `vocab.languages` setting (every bundled list when empty) plus any language the recognizer detected in it, each loaded on first use. The app sets every call view's files and lists when it opens the call and again when the files, the setting or the call's languages change, and sends the window the lines they correct on the call's stream (section 7), so the API, the window, the pack, the export and the CLI all read the same corrected text. A list that cannot be read is reported and skipped; with none, only call-scoped pairs apply. Frequency lists from film subtitles also hold common first names, so a file pair or a fuzzy match on a common name (`annika`) is skipped as a real word; a call-scoped pair still applies. The rendering is `Anika (heard: "annika")` in packs and exports, and the term with the raw text on hover in the window, so both the model and the user see the correction. The log keeps the raw text. Confirmed entries also feed the recognizer's decode list (section 3). akou never grows the files on its own: a fix on a line (below) is the user's own word and goes in at once, while the post-call pass and the skill write `vocab.propose`, and the user's yes is what appends to a file.

**A fix on a line.** A person corrects a word once, on the line where it is wrong, and every other place it went wrong reads right. Fix on a line opens the line's text in one field; the person writes what was said and presses Enter (`POST /calls/{id}/fix {line, text, rev}`; a line the in-call rewrite changed since it was shown answers 409 and the window shows it again). akou aligns the words of the line's raw text with the words written (`core/vocab/fix.ts`) and takes each change as a pair, heard to term:

- Punctuation is not a word. A change of case alone is a pair only when it adds a capital a sentence does not explain: never the capital at the start of a line or after `.`, `?` or `!`, unless the word has a capital inside it (`iPhone`).
- A word glued to the next by punctuation with no space is one word (`next js` to `Next.js` is one pair), and neighbouring words that each only change case join (`tech lead` to `Tech Lead`).
- A word added or removed pairs with the word before it (`on` to `on Vercel`); a repeated word dropped (`the the`) is its own pair.

Each pair is one of two kinds:

- **A term**, a word a recognizer can be taught: a name, product, project or jargon word, four words or fewer. With the dictionary, that is a word the dictionary does not know (`Vercel`), a capital inside a word (`iPhone`), or a changed spelling with a capital a sentence does not explain (`mark` to `Marc`). A change of case alone on a dictionary word (`go` to `Go`, `will` to `Will`), a common word in capitals (`okay` to `OK`) and digits alone (`three` to `3`) are rewordings: the dictionary holds common first names too, so `anika` to `Anika` is one as well. akou learns a term with no review step: a call-scoped `vocab.add`, so the live engines that take a word list (Parakeet's hotwords under beam decoding, Qwen's glossary in the in-call rewrite) take it from now on, and a confirmed entry with `source: correction` in the workspace's vocabulary file, so later calls know it. When the heard form is no common word (a single word of 4 or more characters the dictionary does not know, a run of words, or the term's own spelling in another case), every line of the call with it reads corrected at once, live and saved, and the file keeps the heard form, so later calls read it corrected too; a heard form differing from its term only in case or accents corrects that exact spelling only. A common heard form (`mark`) stays on its word of the line: the other lines that say `mark` most likely mean it. A word added (`on` to `on Vercel`) teaches only the word added, with no heard form.
- **A rewording** of common words, or a word added or removed. It stays on the one word of its line (a `vocab.add` with `segs`, `nth`, the occurrence of the heard form on the line, and `decode: false`), and the fold also reads it on the final lines that cover the same audio where that word occurs once, including the final lines a new final pass writes, so the fix outlives the final pass.

A rewording, and a term while the engine transcribing the call takes no word list (streaming Nemotron, or Parakeet decoding greedy, the default), also goes into the call's Notes as one line, `Fixed: versal -> Vercel`, marked `from: fix`, for the people and agents reading the call; no transcript pass reads notes, and enhanced notes leave these lines out of the user's own. The final pass decodes with the call's decode list, the learned terms included, and its lines are read through the same pairs, so the same mishearing elsewhere in the final transcript comes out corrected (section 3.3). A quiet toast says what was learned, with Undo (`POST /calls/{id}/fix/undo`): the call's entries are retracted, the note deleted, and the word, or only the heard form the fix added, leaves the file again. After the toast has gone, writing the heard word back on a line where a correction of the call shows takes that correction off the call and its heard form out of the word a fix learned. Corrections are events and the log keeps the raw text.

In the window a double-click on a word of a committed line, live or final, opens the fix next to that word with the word selected; a single click and a drag do what they always did, and the grey line still being spoken opens nothing. The Fix button and the line menu stay for the keyboard. When the word reads corrected by a term a fix learned, the fix says so above the field (`Vercel, heard "versal", learned from a fix`). Another spelling typed there renames the term instead of adding a second one: the call's entry gets a revision with the new term. In the file, an entry this fix wrote takes the new term and keeps its heard forms; an entry a person or another call shares keeps its term, and only this term's heard forms move to a new entry under the new spelling. Forget, beside that line, takes the term out of the call and out of the file it was learned into, whenever it is pressed (`POST /calls/{id}/fix/forget {learned}`): only this term's heard forms leave the file, and the entry goes only when this fix wrote it and nothing is left, so what another call or a person put there stays.

**Telling the agent.** A fix changes how lines render, not when they last changed, so an agent following from a cursor would keep the old spelling of the lines it read before. Every term a fix learns writes a `vocab.learned` event once: the term, its heard forms, `by` (the user, or the agent whose `akou_vocab_add` it was), the lines this fix changed to read it, where it is `kept` and the call entries it came with. The same word fixed on one more line is no news and writes none. Undo, Forget and the heard word written back each write a revision with `term: null`; a rename writes one with the new `term` and `was`. The event reaches every follower as other log events do, the stream and `/events` included. Only a read whose cursor is before the event is told: a read from a cursor (`GET /calls/{id}/transcript?since=`, which `akou_read` and `akou tail` use) carries `learned`, the revisions after that cursor and up to the answer's own `cursor`, newest last, as `{term, was?, heard, by, time, lines?, kept?}`, left out when there are none. A read paged with `offset` or `afterLine` carries it on its first page only. `akou_read` and `akou tail` print a line for each, `The user taught akou "Vercel" (heard "versal") at 15:41:07: 4 lines now read Vercel, including any you read before. Spell it that way.`, or `The user took back "Hetzner" at 15:43:10: those lines read "hetzna" again.` `akou_context` lists the terms fixes taught in this call, newest first and at most five, among akou's notes to the agent outside the call text. An agent passing on a spelling the user states ("it's Vercel, not versal") uses `akou_vocab_add` with `scope: "call"` (`POST /calls/{id}/fix {term, heard}`): the person said it, so it applies to every line of the call even when the heard form is a common word, and a rewording is kept to this call and noted.

**Latency targets** (measured in M1): pack build p95 ≤ 50 ms on a 3-hour call; excerpts visible ≤ 300 ms after Enter; first answer token provider-bound (≤ 1.5 s hosted API with cached prefix, 2 to 5 s harness as estimated and 2.7 to 10.4 s as measured in G7, ≤ 4 s local 8B model); tokens per question flat at 4 to 8k regardless of call length in retrieval mode (whole-call mode caps at 14k).

### 5.5 How an agent follows a call

1. `akou_context({question})` once per question: the pack plus `cursor` (highest `seq` covered), `state`, `memoStale`.
2. `akou_read({since: cursor})` for new committed lines only, plus the provisional line and the next cursor.
3. `akou_search({query})` for exact hits with times.
4. `akou_name_speaker` when the user names a voice; `akou_remember` for anything else the agent will need. After a compaction, one `akou_context` call brings back the roster, memo, earlier Q&A and its own notes from the log.

5. Questions typed in the ask box: the agent watches `akou events -f --type ask --client NAME` (an open long poll whose `types` include `ask` counts as listening, and for 35 s after it ends, until the call ends, which ends every presence on it at once; `listening` in `GET /calls/{id}` and `akou_status`). The watch reads the answers too, without printing them, and skips a question already answered when it reads it, so a watch started again hands over only open and new questions. A user's question is sent there first: the window says so ("Sent to claude-code, waiting up to 30 s"), and waits `ask.agentWaitSeconds` (0 to 300, default 30; 0 never waits) for `akou_answer {call, ask, text}` (`akou answer ASK TEXT`, `POST /calls/{id}/asks/{ask}/answer`). That answer is an `answer` event with `by: agent:<client>` and `pack.mode` `agent`; its citations are matched to the call's lines and one naming no line is dropped. The box labels it "answered by <client> (the agent following the call)". With no agent listening, or none answering in time, the provider runs as before, and a failure line names both routes. An agent's answer that lands while the provider runs stops the run; one that lands after the provider answered is added under it. A question an agent asks itself never waits for an agent. A harness with no way to be woken reads `live.unanswered` in `akou_status`: the user's questions of the last 10 minutes that no agent answered.

The agent never reads call folders from disk. There is no per-part transcript file to read by mistake.

## 6. Agent surfaces

### 6.1 CLI

`akou` is one compiled binary: the release ships it on its own, and the macOS app carries a copy beside its main process that the akou menu's "Install Command-Line Tool…" links into `/usr/local/bin`, asking for a password only when that folder needs one ([DESKTOP.md](ux/DESKTOP.md) DK-M6). It reads `runtime.json` (port, pid, version) and the token file. If nothing answers, it launches the app headless and waits up to 3 s.

The table below is the design sketch and may lag behind the code. For what the binary accepts today, trust the generated [cli.md](cli.md) (CLI-31): every command's help page, which CI keeps in step with the command registry.

| Command | Does |
|---|---|
| `akou start [-w WORKSPACE] [-t TITLE…] [--template T] [--call system\|app:ID\|none] [--mic ID\|none] [--vocab TERM,…] [--live MODEL] [--review MODEL] [--review-every S] [--final MODEL] [--without-models] [--attach] [--json]` | Starts a call. Prints `{call, folder, url}` once audio is being written. `--vocab` writes call-scoped `vocab.add` events right after `call.created` (attendees, title terms). `--live` sets this call's live model (`auto`, `parakeet`, `nemotron`) instead of `asr.live`, and `--review` and `--review-every` its second pass (`none`, `qwen`, `parakeet`; 30 to 600 s) instead of `asr.review.*` (section 3.1), and `--final` its final pass (`auto`, `qwen`, `parakeet`, `fusion`) instead of `asr.final.model` (section 3.3); `--live upgrade`, the old spelling, is `nemotron` with `--review qwen`. Exit 75 if a call is already recording; its `--json` names that call under `already_recording` (`id`, `title`, `workspace`, `startedAt`, `state`, and `callMode`, what it records as its call side). `--attach` answers with that call instead, exit 0 and `attached: true`, and starts one only when none records. Exit 69 (`models_missing`) until the speech models are downloaded; `--without-models` records audio only |
| `akou stop` · `pause` · `resume` · `mute` · `unmute` | Controls the live call. Exit 3 if nothing is live |
| `akou restart [--force] [--call ID]` | New part in the same call, make before break |
| `akou status [--json]` | App, live call, health, recognizer lag, models in use, provider state, share state |
| `akou open [CALL]` | Shows the window on a call |
| `akou tail [--call ID] [--since SEQ] [--last 5m] [-f] [--format json\|md\|txt]` | Committed lines with wall times |
| `akou context "Q" [--call ID] [--budget N]` | Prints the pack |
| `akou ask "Q" [--call ID]` | Answers with the configured provider |
| `akou answer ASK "TEXT" [--call ID] [--client NAME]` | The agent following the call answers a question typed in the ask box (section 5.5); `-` reads the text from stdin |
| `akou search "Q" [--call ID] [-k N]` | BM25 hits |
| `akou name <spk> <Name>` · `akou name --clear <spk>` · `akou name --merge <a> <b>` · `akou name --unmerge <spk>` | Speakers |
| `akou voices` · `akou voices rename OLD NEW` · `akou voices forget NAME [--call ID] \| --call ID \| --all` · `akou voices refuse SPK [-c CALL]` | Voices across calls (3.5). `--call` is a call id, `live` or `last`; an unknown call exits 3 |
| `akou note "text"` · `akou note --done ID` · `akou note --undone ID` · `akou remember "text"` · `akou remember --del ID` | Notepad line, tick or untick an action, agent memory, retract a remembered line |
| `akou vocab list\|add\|fix\|remove\|approve\|reject\|suggest\|check\|import\|pass` | The custom vocabulary: entries in force, add a word (mid-call with `--call`), a stated fix applied to the whole call (`fix`), proposals, ranked candidates from a call or text, decode safety of a word, import of older list formats, the post-call pass. |
| `akou enhance [--template T] [--call ID]` · `akou finalize [CALL] [--force] [--model qwen\|parakeet\|fusion]` | Post-call |
| `akou wait [CALL] --for final.done\|enhanced\|exported [--timeout 30m]` | Blocks until the call reaches the stage: exit 0, 69 when the final pass cannot run (`final.failed {step: unavailable}`), 70 when it failed, 124 at the timeout. A stage reached before a new part, or notes and an export made before a new final layer, do not count |
| `akou calls [-w WS] [--limit N] [--failed]` | Lists calls by date, title, duration, participants. No content search |
| `akou calls rename CALL TITLE…` | Renames a call, live or saved (`last` works); every list and search shows the new title |
| `akou calls move CALL -w WS` | Moves a finished call into another workspace (`last` and `-c` work); a call that is recording cannot move until it ends and akou has finished its final work on it |
| `akou show CALL [--layer best\|live\|final] [--format md\|json\|txt]` | One call's transcript or notes |
| `akou export [CALL] [--to DIR]` · `akou hooks run CALL [--stage S]` | Hand-off, re-run |
| `akou share on\|off\|status [--bind tailnet\|lan\|IP] [--notes] [--expires 3h]` | Read-only live link |
| `akou doctor [--grant]` | Permissions, models, the capture helper, API security self-test, harness discovery. Planned: a 3 s capture test per channel, `--capture-test` ([DESKTOP.md](ux/DESKTOP.md) DK-O1) |
| `akou models list\|pull\|import` · `akou config show\|set\|unset` · `akou token path\|rotate` | Setup |
| `akou devices` · `akou apps` | Planned ([CLI.md](ux/CLI.md) CLI-07): both exit 69 until the capture helper's device and app query exists |
| `akou import hark-viewer DIR… [-w WORKSPACE]` | Converts predecessor call folders (all parts) into event logs |
| `akou skill install [--harness claude\|codex] [--dir DIR]` | Installs `SKILL.md` into the harness's skills folder; refuses a skill whose version differs from the app's |
| `akou quit` · `akou mcp` | Stops the app cleanly; stdio MCP server |
| `akou self-update` | Planned, CLI tarball only (M4): replaces the binary after verifying the tarball's build attestation (CI-21); how it checks the attestation is designed with self-update. Exits 69 until then |

Exit codes: 0 ok, 3 nothing live, 64 usage, 65 a vocabulary term fails validation, 69 unavailable (app, model, provider), 70 software, 75 already recording, 77 permission, 124 `akou wait` timed out.

### 6.2 HTTP API

`http://127.0.0.1:<port>/v1`, default port 8476, written to `runtime.json`.

`{id}` on every route accepts a call ULID or `live`. `last` is accepted only on GET routes, on the questions `context` and `ask` (they read the call, they do not change it) and on the post-call actions `restart`, `finalize`, `export` and `enhance`; on `stop`, `pause`, `resume`, `mute` and `unmute` it is refused with 400, so a control can never land on a finished call.

| Method and path | Purpose |
|---|---|
| `GET /status` | As `akou status`. Always 200 |
| `POST /calls` `{workspace, title, template, call, mic, withoutModels, attach}` | `201 {call, folder, firstAudioMs}` · `409 already_recording {call, already_recording}` · with `attach`, `200 {call, attached: true, title, workspace, startedAt, state, callMode, part, folder}` for the call already recording, `callMode` saying what it records (`system`, `none`, `app:<id>`) whatever this start asked for · `422 bad_field {field: call}` for a `call` the helper would refuse (anything but `system`, `none` or `app:<id>[,<id>]`), checked by the same rule as `capture.call` · `403 permission` · `503 capture_failed {stage, error}`; when a per-app start finds no running app, `error` says to start the app and let it play first, or to record the whole computer · `503 models_missing` until the speech models are there, unless `withoutModels` |
| `GET /models` · `POST /models/pull` | The speech models on disk (`missing`, `downloading` with bytes, `ready`, `failed`); the first-run download, answered at once (`202`) and followed with `GET /models` |
| `GET /calls?workspace&limit&failed&updatedAfter&cursor` | Metadata list, each row with `updatedAt` (the last change to its transcript, notes, names, title, workspace or vocabulary corrections). With `updatedAfter` (milliseconds or ISO 8601) or `cursor`, only the calls changed after it, oldest change first, with the `cursor` to keep and `more` |
| `GET /calls/{id\|live\|last}` | Header, parts, roster, health, final state. `live` gives 404 `no_live_call {last}` when nothing is recording |
| `PATCH /calls/{id\|live\|last}` `{title?, workspace?}` | Renames the call at any time with a `call.renamed` event, and an export akou wrote takes the new name; 422 on an empty title, and the old name stays. `workspace` moves a finished call's folder into that workspace and writes `call.moved`; 409 `live_call` while it records |
| `DELETE /calls/{id}` · `POST /calls/{id}/restore` | Moves a finished call to `.trash/<workspace>/` under the recordings folder, out of every list, deleted for good at the first start after 30 days; 409 `live_call` while it records. Restore brings it back to its workspace unchanged |
| `GET /trash` · `DELETE /trash` | The calls in the trash, newest first; Empty trash deletes every one for good at once, through the same purge as the start, and touches nothing outside `.trash/` |
| `PATCH /calls/{id}/segments/{sid}` `{spk}` | Who spoke one line: `seg rev+1` with the new `spk` and `by`; the text, its raw form and every earlier revision stay. 422 for a microphone line. The words of a line are fixed with `POST /calls/{id}/fix` |
| `POST /calls/{id}/{stop,pause,resume,mute,unmute,restart}` | Controls. `restart` takes `{force}` |
| `GET /calls/{id}/events?after=SEQ&wait=25` | Raw log, long-poll |
| `GET /calls/{id}/stream?after=SEQ` | SSE: events plus ephemeral `partial`, `level` and `read` (the app's text and `heard` for every line its vocabulary corrects, after the backlog and again whenever that changes) |
| `GET /calls/{id}/transcript?layer=best&since&from&to&speaker&format=json\|md\|txt\|export&limitTokens&offset&afterLine` | Rendered, names and vocabulary applied; JSON rows carry `text` (corrected) and `heard` (raw, only when different); `export` is the export file's `## Transcript` section, what the window's Copy transcript copies. `limitTokens` keeps the newest lines that fit; with `since`, the earliest changed after it and a `cursor` covering exactly them (`more` counts the rest); with `offset` or `afterLine` (the line a page ends on), one page oldest first, and `409 cursor_stale` when that line is gone |
| `POST /calls/{id}/context` `{question, budget}` | The pack, `cursor`, `state`, `memoStale`, `provisional` |
| `POST /calls/{id}/ask` `{question, stream}` | Needs a provider. Streams tokens when `stream` |
| `POST /provider/warm` | `200 {warming, reason?}`. The ask box has focus: the harness provider starts its program now and sends it nothing until a question; other providers do nothing |
| `GET /calls/{id}/search?q=&k=` | Hits |
| `POST /calls/{id}/speakers` `{spk, name}` · `POST …/speakers/unname` · `POST …/speakers/merge` · `POST …/speakers/unmerge` | Speakers |
| `GET /voices` · `POST /voices/rename` `{from, to}` · `POST /voices/forget` `{name?, call?, all?}` · `POST /calls/{id}/speakers/refuse` `{spk}` | Voices across calls (3.5): the user on this computer only, 403 `local_only` for a key; rename and refuse answer 409 `voices_off` when off, list and forget work always; app mode only |
| `POST /calls/{id}/notes` · `PATCH /calls/{id}/notes/{nid}` · `DELETE /calls/{id}/notes/{nid}` · `PUT /calls/{id}/notes/{nid}/done` `{done}` · `POST /calls/{id}/remember` · `DELETE /calls/{id}/remember/{rid}` | Notes, memory |
| `GET /calls/{id}/memo` · `PUT /calls/{id}/memo` `{text, coversSeq}` | Memo |
| `GET /calls/{id}/vocab` · `POST /calls/{id}/vocab` `{term, heard[], segs?, decode?}` · `DELETE /calls/{id}/vocab/{vid}` · `POST /calls/{id}/vocab/pass` · `POST /calls/{id}/fix` `{line, text}` or `{term, heard[]}` · `POST /calls/{id}/fix/undo` · `POST /calls/{id}/fix/forget` `{learned}` | The list in force for the call, a call-scoped add (`vocab.add`), its retraction, the post-call pass, a fix applied to the whole call (section 5.4), its undo, and forgetting a term a fix learned |
| `GET /vocab` · `POST /vocab` · `DELETE /vocab/{term}` · `POST /vocab/{approve,reject,suggest,check,import}` | The vocabulary files |
| `POST /calls/{id}/enhance` `{template}` · `GET …/enhance/context?template=` · `PUT …/enhanced` `{markdown, coversSeq}` | Enhancement, with or without a provider |
| `GET /calls/{id}/audio/{part}` | Range requests |
| `POST /calls/{id}/export` `{to?}` · `POST /calls/{id}/hooks` `{stage?}` · `POST /calls/{id}/finalize` | Hand-off, re-run. `to` is an absolute folder in place of `export.dir`, taken like `export.dir` only from akou on this computer (the app's token on loopback, or the window), never from an `ak_` key or in server mode; `409 export_not_configured` when neither is set, `409 not_ended` on a live call. `hooks` waits for the hooks and answers each run |
| `POST /import/hark-viewer` `{dirs[], workspace?}` | Imports predecessor call folders (absolute paths); `422 not_imported` with the reasons when none could be |
| `POST /share` · `DELETE /share` · `GET /share` | Sharing |
| `GET /templates` · `GET /templates/{name}` · `GET /config` · `PATCH /config` | Settings |
| `POST /window` `{call?}` | Shows the window on a call (`akou open`). With no window (headless), answers `{url}`: the window in a browser, with a one-time code (section 6.3 rule 8) |
| `POST /quit` `{live?}` | Clean shutdown. With `live`, the call that may be stopped (empty for none), another live call answers `409 live_call`, and a start under way is waited for first, up to a limit: then `409 call_starting` |

`POST /calls` answers `201` only after `capturing`. A failed start never leaves a call that looks live.

### 6.3 Security of the local API

hark's remote-control agent accepted a cross-origin `POST /stop` from any web page. akou's guard, enforced in one middleware before routing, with a test for each rule:

1. Bind `127.0.0.1` only, IPv4, no reverse DNS on bind. The share server is a separate listener.
2. `Authorization: Bearer <token>` on every request, GETs included, because transcripts are sensitive. The one exception is a route the route table marks `access: "open"`: `GET /v1/openapi.json`, the generated API description, which holds no secrets and which Executor fetches with no credentials ([service-interface.md](research/service-interface.md) SI-2). The token is 32 random bytes in `~/.config/akou/token`, mode 0600 (on Windows an ACL for the current user only), created atomically, rotated by `akou token rotate`.
3. `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>`, or 403. This blocks DNS rebinding.
4. Any request carrying `Origin`, `Sec-Fetch-Site` or `Sec-Fetch-Mode` is refused with 403. Our clients never send them; browsers always do cross-origin.
5. No CORS headers, ever. Mutations require `Content-Type: application/json`. Bodies are capped at 64 KB. Unknown fields are refused with 400.
6. Loopback clients (CLI, MCP, the app's own main process) disable any HTTP proxy for `127.0.0.1`. Bun's `fetch` honours `HTTP_PROXY`, and a proxy on loopback traffic broke both predecessors.
7. The window does not use HTTP at all. It talks to the main process over ElectroBun's typed RPC. That RPC runs over a WebSocket on `127.0.0.1` whose upgrade ElectroBun does not authenticate (ElectroBun #518): any local process that guesses the webview's number can take the socket over. Every frame is encrypted with a per-webview AES-GCM key, so the taker cannot read the window's traffic or send it requests; what it can do is detach the window, after which the page's requests and pushes go nowhere. The recording is not affected. The page treats that like any lost connection: its follower reconnects after 35 s of silence, and when it has been reconnecting past a follow request's timeout the window says to close it and open it again, which gets a new socket and key. The window's `index.html` carries its own Content Security Policy as a meta tag, because `views://` has no server to add the header: the page server's policy, plus the RPC socket's `ws://127.0.0.1:*` and the `views:` scheme. When ElectroBun ships an authenticated upgrade, pin that release and check the client code (`/socket?webviewId=`), not the changelog.
8. A headless app shows the same page in a browser through a second loopback listener, the page server, which runs the page's requests through the same routes in process, as the user. The browser never gets the API token: `POST /window` puts a one-time code in the URL fragment (never sent to a server, never in a `Referer`), valid once for one minute; the page trades it for a session it keeps in memory and sends as `Authorization`, so there is no cookie for another site to ride on. The same `Host` rule applies, a request the browser marks cross-site is refused, no CORS header is sent, and every page carries a strict Content Security Policy (scripts from its own origin only) and `Referrer-Policy: no-referrer`.

These rules are the app's. In both modes two routes need no token (rule 2): `GET /healthz` and `GET /v1/server`, which say whether akou is up and what it can do, and nothing about any call. Server mode ([ux/SERVER.md](ux/SERVER.md) SV-D2, SV-D3) changes more of them on purpose: it binds `api.bind` (`127.0.0.1`, `0.0.0.0` or `::`), and an address that is not loopback only with `server.behind_proxy` (rule 1); it takes per-client `ak_` keys with a scope beside the token (rule 2); `Host` must be `server.public_host` when set, anything behind a proxy, or loopback (rule 3); and a browser is a client like any other, so rule 4 does not apply. In both modes an upload route takes `multipart/form-data` up to `server.max_upload_mb` instead of 64 KB of JSON (rule 5).

The CI security job starts the app headless with a fake helper, loads a page on another origin in a headless browser, fires `fetch('http://127.0.0.1:PORT/v1/calls/live/stop', {method: 'POST'})`, a form POST, a `no-cors` fetch and a request with a foreign `Host`, and asserts 403 for each with the fake call still recording. A positive control runs the same requests against a build with the guards compiled out and must see them succeed, which proves the test can fail.

### 6.4 MCP server

`akou mcp` is a stdio server and a thin HTTP client. Tools:

| Tool | Purpose |
|---|---|
| `akou_start {workspace?, title?, template?, call?, mic?, vocab?, withoutModels?}` | Start; returns `{call, folder}` once audio is being written (`url` is always null: `akou_open_window` shows the call). `vocab` is a list of call-scoped words (attendees, title terms). A call already recording is returned instead, with `attached: true` and a sentence naming what it records (the whole computer, only `app:<id>`, or no call audio), so an agent that asked for one app learns it got another: the agent follows it, never a dead end |
| `akou_stop`, `akou_pause`, `akou_resume`, `akou_mute`, `akou_unmute`, `akou_restart {force?}` | Controls |
| `akou_status` | Live or not, health, lag, models, provider, share |
| `akou_context {question, call = "live", budget = 6000}` | The pack. The main tool for answering |
| `akou_read {call = "live", since?, lastSeconds?}` | New committed lines plus the provisional line and a cursor |
| `akou_search {query, call = "live", k = 6}` | BM25 hits with wall-time citations |
| `akou_ask {question, call = "live"}` | Answer with akou's configured provider. Listed only when one is configured, and hidden when the provider is `harness` and the MCP client is that same harness. Its description says: prefer `akou_context`; `akou_ask` spawns another agent run on your subscription |
| `akou_answer {ask, text, call = "live", model?}` | Answer a question the user typed in the ask box, as the agent following the call (section 5.5). Returns the ask id, the line ids it cites and `others`: what else answered it. 409 `already_answered` when this agent already did |
| `akou_name_speaker {speaker, name}` · `akou_merge_speakers {a, b}` · `akou_unmerge_speaker {speaker}` | Speakers. A name given here does not teach akou the voice (3.5) |
| `akou_voices_list` · `akou_voice_refuse {speaker}` · `akou_voice_forget {name?, call?, all?}` | Voices across calls (3.5). No rename tool: who akou names by voice in later calls is the user's to change |
| `akou_add_note {text}` · `akou_get_notes` · `akou_edit_note {id, text, call = "live"}` · `akou_note_done {id, done = true, call = "live"}` · `akou_delete_note {id, call = "live"}` · `akou_remember {text}` · `akou_forget {id}` | Notepad, memory, retract a remembered line |
| `akou_memo_get` · `akou_memo_put {text, coversSeq}` | The agent writes the memo when no provider does |
| `akou_vocab_add {term, heard?, scope = "call", workspace?, decode?, note?}` · `akou_vocab_propose {entries[], call?}` · `akou_vocab_approve {terms[], call?}` · `akou_vocab_reject {terms[], call?}` · `akou_vocab_list {workspace?, call?, unconfirmed?}` · `akou_vocab_suggest {text?, call?, k = 20}` · `akou_vocab_check {term}` | The custom vocabulary: a word the user just stated goes in mid-call with `scope: call`; anything the agent inferred is a proposal until the user says yes |
| `akou_enhance_context {template?}` · `akou_enhanced_put {markdown, coversSeq}` · `akou_enhance {template?}` | The agent writes the enhancement, or asks akou's provider to |
| `akou_template_list` · `akou_template_get {name}` | The note templates, and one as the notes would use it, the user's own file included |
| `akou_finalize {call = "last", force?, model?}` | Start the final pass on an ended call |
| `akou_list_calls {workspace?, limit = 20, failed?}` · `akou_get_call {call, layer = "best", cursor?}` (a page at a time, with `nextCursor`) · `akou_export {call}` | Past calls by name only |
| `akou_rename_call {call = "live", title}` | Rename a call when the user names it |
| `akou_share_status` · `akou_share_on {call?, notes?, expires?}` · `akou_share_off {call?}` | The read-only live link. No `bind`: where it listens is the `share.bind` setting |
| `akou_open_window {call?}` · `akou_config_get {key?}` | Show the window; read the settings. No tool writes a setting |

Tool descriptions carry the rules: cite wall time, never quote a draft line as fact, answer only from the live call unless a call is named, say when a call has ended.

### 6.5 The skill

`skills/akou/SKILL.md` triggers on "record this call/meeting", starting a call, or questions about what is being said. Its rules, in order:

1. **Start first.** The first tool call is `akou start --attach -w <workspace> -t "<title>"` (or `akou_start`). No status probe, no planning turn. A call already recording comes back with `attached: true`, and the agent follows it (answers, reads, notes) as if it had started it. Tell the user they can also press the hotkey or type `! akou start`.
2. **To answer**, call `akou_context` with the user's question verbatim. Never read files under the recordings root. Answer from the pack, cite `[15:41 Ben]`, never present an offset as a time of day, never quote a `DRAFT` line as fact. If the pack says `ENDED`, say the call ended and when.
3. When the user names someone, name the speaker at once: `akou name c2 Ben` with a shell, which teaches akou the voice, or `akou_name_speaker` with MCP only, which does not, so the agent tells the user to name the speaker in the window to teach it. A name found by voice is unconfirmed; never confirm it unless the user says so. When the user states how a word is spelled ("it's Vercel, not versal"), call `akou_vocab_add` with `scope: call` at once; if the user wants it kept, add it to the workspace. When you learn something you will need later, call `akou_remember`.
3a. Before a call, if the user shares the invite, pass attendee names and title terms as `vocab` to `akou_start`. Never add an inferred word as confirmed; use `akou_vocab_propose`. The `akou-vocab` skill does the wider learning from documents, exports and the web, always ending in a proposal the user approves.
4. If `memoStale` is set and no provider is configured, write the memo with `akou_memo_put`.
5. On `health: dead`, tell the user at once; akou is already rebuilding and restarts automatically after 60 s. On `asr.lag` over 30 s, hold heavy work in this session until the call ends.
6. History beyond this call lives in the user's own knowledge system. Do not ask akou about other calls unless the user names one.
7. Read the models and provider in use from `akou status`, never from this text.

## 7. The window

One webview (WKWebView, WebView2, WebKitGTK), plain TypeScript with CSS variables, no framework. Updates arrive as RPC pushes from the main process. A few pages also poll the API, where the push does not carry what they show yet: the Models page asks `GET /models` once a second while a model downloads, and the live models menu and the setup's models step do the same while one downloads or is copied in ([DESKTOP.md](ux/DESKTOP.md) DK-E2 moves the Models page onto the push); the welcome's download polls only after the status push has been quiet for 3 s (WINDOW W10.6); the setup and the Dictation setup read the grants once a second, so a grant given in System Settings shows without a click; and server mode's Jobs page reads `GET /v1/jobs` twice a second while it shows, because the event feed carries outcomes only. A read-only share viewer is built from the same bundle.

The page keeps its own fold of the call it shows. It reads the log once, as the backlog of its stream, applies each event after that once and in `seq` order, and redraws only the lines the fold's change feed names. The backlog comes in batches. The line being spoken is pushed when it changes, at most about every 32 ms; the page answers each push, and until it has, or a second has passed, the next one waits and only the newest is sent, so a slow page never has old ones queued. The levels come four times a second. The page has no vocabulary files and no word lists, so its fold applies call-scoped pairs only; for the lines the app's vocabulary corrects it shows the text the stream's `read` event carries, for as long as that text belongs to the line's current revision. It recovers from a dropped stream, sleep or a frozen webview by following again from the last `seq` it applied, never by trusting the old connection. Every text from a transcript, note, name or answer is drawn as text, never as markup. The same page runs in a browser over the page server (section 6.3 rule 8), which is how the headless app and the UI tests show it.

Everything hark-viewer did is kept:

| hark-viewer | akou |
|---|---|
| Header: status dot, state label, title, meta, controls | Same, split in two: a composer row (status word, the workspace chip inside the title field, template, Mic and Call meters, a round red Record) and a call header over the transcript (title; day, length, workspace and template; speakers with their talk time; the review, language and share pills). The provider, the speech engine and the version are read-only rows in Settings |
| States: recording, paused, offline, not capturing, failed, ready, saved, another call recording | Same set; "offline" becomes "ended unexpectedly" or "interrupted". While the welcome shows (speech models missing, no call recording or picked) the word is "setup", never "ready" |
| Banners: red dead, amber guess, grey quiet, green recovered, "check permission" | Same wording model on all OSes, from `health`, plus amber "transcript N s behind", amber "records the whole computer since HH:MM" after a per-app fallback, and a permission banner with a button that opens the right settings pane |
| Record, Mute, Pause, Stop, Restart; "Stop the other call"; toasts | Same. Restart stays visible when a call ended, failed or crashed. While the speech models are missing, Record is disabled with its reason, the composer row keeps only its state word, and a welcome with the one download replaces the transcript, the side pane and the player |
| Workspace picker, title field | The workspace is a menu that lists every workspace, empty ones included, and adds one (`POST /workspaces`, `akou workspace add`), plus the live model menu (WINDOW W3.19); no template picker, notes use the automatic choice, and a script picks one with `akou enhance --template T` or the API. The title in the call header renames the call at any time, live or saved; the header, the sidebar row, its search and the window title follow, whichever door renamed it (`PATCH /calls/{id}`, `akou calls rename`, `akou_rename_call`) |
| Append-only rows: time column, speaker label on change, last 3 bright, older dim, rise animation, pinned auto-scroll, "Back to live" after 80 px, font 14 to 44 px | Same. The time column is wall clock. Speaker chips, on the lines and under the title, are clickable to name, clear, merge, unmerge. A live call speaker is a guess until someone names it or the final pass lands, so its chip is dashed and reads `c3?` (built, [WINDOW W4.2](ux/WINDOW.md#41-reading)). Live clustering is a setting, `asr.liveLabels`: `clusters` by default, or `channels`, where live lines read only You and Them (designed, not built: [WINDOW W4.3](ux/WINDOW.md#41-reading), [DESKTOP section 14.2](ux/DESKTOP.md#142-the-speech-engine-keys)) |
| Stable speaker hues: you = 214, others from `[36,145,285,5,178,58,325,100]` in order of first appearance | Same, and none within 30° of the accent; you are drawn in a neutral grey, not your hue; a renamed speaker keeps its hue |
| Grey provisional row, dashed border | Same, with the 3 s expiry |
| Dark and light from `prefers-color-scheme`, 22 px base | Same. One accent fill per screen, the welcome's (Download, or the setup's Continue); other primary buttons are a neutral fill in the text colour, info glyphs and citation chips are teal, and every rule has its light counterpart |
| Follow the live or last call; `?call=` pin; switch without reload | Sidebar list of calls by workspace, each row with its day; one open at a time; switch without reload; search by title and workspace, never by what was said |
| Final transcript note: running, failed, done, skipped spans, warning | Same, with a progress bar |
| Language verdict | A languages chip after the final pass, shown only when a model reported the language (Whisper). Parakeet does not report it, so there is no chip until a language-id step exists |
| Empty state | Same text, "Press Record to start a call."; a live call with no lines says "Listening. A line appears each time someone pauses.", a saved one "No transcript lines in this call." |
| Relabel command | Replaced by whole-call diarization plus click-to-rename |
| Third-party comparison transcript lane | Dropped; nothing read it |

Built beyond hark-viewer: the notepad pane with time gutter; the ask box at the top of the right column with presets in a menu ("Catch me up", "Was my name mentioned?", "Decisions so far", "Action items", "What did <speaker> say?", each a file the user can add to, PROGRAMMABILITY PG-F2), evidence cards within 300 ms, a streamed answer, clickable citations that scroll and play; the Notes pane under the ask box, with no Enhanced tab (Enhance is hidden, section 5.2); playback from any line of a saved call with mic/call balance, from a player bar that exists only when the call has a recording (a call that is recording cannot be played until it is saved); level meters for both channels; Fix on a line (the line's text in one field; the words it changes apply to the whole call, a term is learned into the call's and the workspace's vocabulary, a rewording is noted, with Undo; section 5.4), which a double-click on a word also opens (WINDOW W4.9); a "Words to review" badge for proposals; the decode list in force as the tooltip of the call header's line; a red **Shared live · N viewers** pill with Stop; hand-off status (export path, hook results, webhook); Settings (root folder, export folder, hooks, webhook, the provider, harness path, models, your name, hotkey) with the vocabulary as the Words page (WINDOW W9.2, W11.14); and onboarding with the model download (WINDOW W10.1, W10.2).

Designed, not built yet: inline edit of a line's text that writes `seg rev+1 by:user` (a double-click opens the Fix instead, WINDOW W4.9); the provider per workspace, a default template and share defaults in Settings ([DESKTOP.md](ux/DESKTOP.md) DK-S6; the window has no template picker, WINDOW W3.21); the vocabulary's sources, check verdicts and file paths in that panel (WINDOW W9.2); a 3 s capture test per channel in onboarding (DESKTOP DK-O1, DK-O2); and, on Stop while the meeting app still holds the microphone, an inline "Call audio was active 12 s ago. Stop anyway?" with a 10 s undo (M2, WINDOW W2.4).

## 8. Sharing and the knowledge hand-off

### 8.1 No built-in knowledge base

akou keeps no cross-meeting library, no search across meetings, no knowledge graph, no people or topic database, no idea lists, no weekly rollups. It keeps the call folders, a metadata list (date, title, workspace, duration, names as typed) so a user can name one past call, templates, settings, the vocabulary files and the voices file. Two things carry what one call taught into the next, and neither is a knowledge base. The vocabulary is a setting: plain YAML the user can read line by line, grown only by the user's own adds and by proposals the user approved. The learning that feeds those proposals runs in the user's harness over the user's own sources, never in akou. The voices file (3.5) holds voiceprints of the people the user named and no call content; akou learns it itself, from names the user gave, and it only names the same voice in a later call. Nothing searches it, and the user lists and forgets what it holds. Questions about a named past call use the same tools, scoped to that call. The user's existing system (Obsidian, Logseq, a Git archive, a RAG indexer, a wiki) is where knowledge accumulates. akou's job is to feed it clean material fast, in open formats.

### 8.2 Hand-off

When a call ends, again after `final.done` and after every enhancement, and again whenever the notes, names or vocabulary corrections of an exported call change (after a 1.5 s pause, so a burst of renames is one re-export). Each stage runs in the background, one at a time per call: the export, then the hooks, then the webhook. An enhancement made during the call ("enhance so far") waits for the end, which carries it.

1. **Export folder** per workspace (`export.dir`, off until set; onboarding asks). `<export.dir>/<workspace>/2026-09-23 1536 Weekly sync.md`:

```markdown
---
akou_id: 01J8Z6Q4M2VX0K7B3D4E5F6G7H
title: Weekly sync
start: 2026-09-23T15:36:12-05:00
end: 2026-09-23T16:03:40-05:00
duration_min: 27
workspace: work
participants: [Ana (you), Ben, Speaker 3]
languages: [en]          # only when a model reported them
template: standup
transcript_layer: final
audio: [attachments/2026-09-23 1536 Weekly sync/part-001.opus]
source: akou 0.1.0
shared: false
akou_rev: 3
---
## Notes            (enhanced; your own lines kept verbatim)
## Your raw notes
## Transcript
**Ben** · 15:41:07
we should move the build to the new box
```

   The three sections are `## Notes` (the latest enhanced notes, their headings one level down, each segment citation shown as `[15:41:07 Ben]`, since a bare `#l000031` would be a tag in Obsidian), `## Your raw notes` (every notepad line with its wall time, an agent's marked as such) and `## Transcript` (a speaker and wall time at every change of speaker and at least once a minute; vocabulary-corrected text with what was heard kept, as in `Kubernetes (heard: "kubernetis")`). A sibling `attachments/<name>/` holds `events.jsonl`, without its `speaker.centroid` lines (voice embeddings stay on this computer, [VO-6]), and the audio (`export.audio`: `copy | link | none`, default `link`; a link that the system refuses becomes a copy). Writes are atomic. A re-export renders with the revision last written and writes nothing, and records no `export.done`, when that is already the file; otherwise `akou_rev` goes up by one. Re-export finds the file by `akou_id` in the frontmatter, so a renamed file is still found. If the user edited the body (sha256 recorded in `export.done` differs), akou writes `… (akou update).md` beside it instead of overwriting; a file of the same name that is not this call's is never touched (the export becomes `… (2).md`). File names drop `<>:"/\|?*` and control characters, never end in a dot or space, and cap the title at 80 characters, so they are valid on Windows. This works unchanged with Obsidian, Logseq and any folder-watching indexer.

2. **Hooks** per workspace: `hooks: [{stage: call.ended | final.done | enhanced, command, timeoutSec: 600}]`. Each command receives one JSON document on stdin: `{version: 1, stage, call: {…frontmatter, dir}, paths: {events, audio[], exportMd, exportAttachments}, transcript: [{id, w0, w1, clock, speaker, name, ch, text, heard?}], notes: [{id, text, w, clock, by, from?, done?}], remember: [], enhancedMd}` (`text` is corrected, `heard` is the raw text when it differs), plus `AKOU_CALL_ID`, `AKOU_CALL_DIR`, `AKOU_STAGE` in the environment. A `command` string runs through the shell; a list is the program and its arguments. A hook may name a `workspace` and then runs for that workspace only. Hooks live in `config.json` only, never set over the API, because they are programs akou runs. Each runs in the call folder, in its own process group; stdout and stderr go to `logs/hooks.log`, and past `timeoutSec` the group is killed. Exit code and duration become `hook.done` (124 for a timeout, 127 when the command could not start); failures toast. `akou hooks run CALL [--stage S]` re-runs the hooks of every stage the call has reached, or of one. Two examples ship in `examples/hooks/`: commit the export into a Git repository; post the enhanced notes to a chat webhook.

3. **Webhook**, off by default: `POST` of the same JSON, `X-Akou-Event` (the same stage names as hooks, which are the event type names), `X-Akou-Signature: sha256=<HMAC-SHA256>` of the exact body with `webhook.secret` (in the keychain once that store exists; until then in the config file, never shown back), and `X-Akou-Delivery`, one id kept across retries. The body-only signature does not stop a replay: someone who captured a delivery can send it again later, and it still verifies. So each delivery also carries `X-Akou-Timestamp`, whole seconds since the epoch, and `X-Akou-Signature-V2: sha256=<HMAC-SHA256>` of `<delivery>.<timestamp>.<body>` with the same secret, where `<delivery>` is `X-Akou-Delivery`. All three stay the same on every retry. A receiver checks v2, refuses a timestamp more than 5 minutes from its own clock and drops a delivery id it already has; the retries end well inside that window. Because v2 signs the delivery id, a replay inside the window cannot pass the dedupe with a fresh id. The old header stays, byte for byte, so a receiver that checks it keeps working. It stays off until both `webhook.url` and the secret are set, so no unsigned delivery is ever sent. Three retries with backoff (2, 10 and 30 s) on no answer, 408, 429 or 5xx, recorded as `webhook.done` with the address cut to its origin, because chat services keep their secret in the path.

4. **Pull**: `GET /v1/calls`, `GET /v1/calls/{id}/transcript`, MCP `akou_list_calls` and `akou_get_call`.

Adapters beyond these are the user's scripts, not akou code.

### 8.3 Sharing a live call

Off by default. Behind one interface:

```ts
interface ShareTransport {
  readonly kind: "local-link" | "hub";
  start(call: CallId, opts: ShareOptions): Promise<ShareHandle>;   // {id, url, expiresAt}
  stop(handle: ShareHandle): Promise<void>;
  status(): ShareStatus[];                                          // viewers, since, bytes
}
type ShareOptions = {
  include: { transcript: true; names: boolean; notes: boolean; enhanced: boolean; audio: false };
  expires: "call-end" | "call-end+2h" | { minutes: number };
  bind?: "tailnet" | "lan" | string;
};
```

Every transport reads the same `follow(afterSeq)` as the window, filtered and rendered (names and vocabulary applied, echo removed). Raw audio is never shareable in v1.

**v1, `local-link` (M4).** A second GET-only listener on one chosen interface: the tailnet address when present (encrypted by the tailnet), or a LAN address with a warning that plain HTTP on a LAN is visible to that network. Never `0.0.0.0` unless typed. URL `http://<addr>:8477/s/<128-bit token>/`, serving the read-only viewer fed by SSE. It expires at call end plus a grace period or on `akou share off`, never survives an app restart, and while on: a red pill in the header, the tray's title reading `● shared` (a changed tray icon is [DESKTOP.md](ux/DESKTOP.md) DK-P1, not built yet), `share.started`/`share.stopped` in the log and `shared: true` in the export.

**v2, `hub`** (only on real demand). A small self-hosted sync backend with an idempotent `appendEvents(callId, events[])` keyed on `seq`; viewers subscribe to it and load the same viewer bundle. No akou cloud.

## 9. Packaging, signing, updates, CI

- **Targets.** macOS arm64 (`.dmg`, Homebrew cask in a formula-only tap); Windows x64 (ElectroBun installer, winget later; ARM runs the x64 build under emulation); Linux x64 and arm64 (`.deb`, `.rpm` and the CLI-only tarball) and Arch Linux on x64 (`akou-bin` on the AUR). Minimum macOS 14.4: the process-tap API exists from 14.2, and 14.4 is the floor we test on (Apple's sample code uses it); the floor stays at 14.4 for 1.0, and a run on 14.2 or 14.3 is no longer part of gate G4 ([what the VM run found](gates/M0-results.md#macos-143-in-a-vm)). Linux with glibc 2.39 or newer (Ubuntu 24.04, Debian 13, Fedora), the version the capture helper is built against; Windows 10 21H2.
- **One version source**, `package.json`, stamped into the app, the helper, `Info.plist` and the CLI by one script. CI asserts they all match the tag.
- **macOS signing.** Since 0.6.1 a release is signed with the Developer ID and notarized: the release workflow reads the Developer ID secrets on a tag or a dispatch and fails without them, Hutch signs, notarizes and staples the app, and `scripts/build-cli.ts` signs the CLI with the hardened runtime and Bun's JIT entitlements and notarizes it. A pull request's dry run builds ad-hoc. It writes `Info.plist` from a fixed table and cannot emit `NSAudioCaptureUsageDescription`, so the `postBuild` and `postWrap` build hooks patch both bundles' plists (the inner app and the stable wrapper) **before** Hutch signs them; there is no re-sign step, because a seal made in a hook is broken when Hutch rewrites `version.json` afterwards. Hutch then signs every nested Mach-O file (the helper, `bun`, the `.node` addon and sherpa's dylibs) with the hardened runtime and the `com.apple.security.device.audio-input` entitlement, then each bundle. Bundle id `io.github.geiserx.akou`, stable across updates, so with a Developer ID signature the grants survive them; an ad-hoc signed build (0.6.0 and older, or a pull request's dry run) has its own signature per build, and an update from one may ask again ([getting-started.md](getting-started.md#permissions)). Hutch's bundler (0.24.3, and 0.31.0 since ElectroBun 2.0.8) copies neither the `.node` file nor its two dylibs, so `build.copy` lists all three.
- **Windows signing.** SignPath Foundation (free for open source) or Azure Trusted Signing. Until one is in place, releases are unsigned with the SmartScreen step documented plainly.
- **Linux.** One `.deb` and one `.rpm` for each architecture, made by `scripts/package-linux.ts` from the same build, with no code signing: SHA-256 checksums and GitHub build attestations. ElectroBun's window library links WebKitGTK 4.1, GTK 3 and Ayatana AppIndicator, and every distribution we support packages all three. So the package asks the package manager for them, and the app starts with nothing to unpack or mount. We ship no AppImage: it would need FUSE, and it would have to carry its own copy of WebKitGTK or fail where the system has none. The app installs in `/usr/lib/akou`, without the files only ElectroBun's updater and uninstaller use. The release waits until the `.deb` has been installed and used on Ubuntu and Debian, and the `.rpm` on Fedora (CI-31).
- **Arch Linux.** `akou-bin` on the AUR repacks the released x64 `.deb`, pinned by its SHA-256, so an Arch user runs the files the release tried. `scripts/bump-aur.ts` writes its `PKGBUILD` and `.SRCINFO`, and nothing else does. Nothing is stripped, or the `akou` command and Bun would lose the program appended to them. Arch changes every day, so its test holds back only the push to the AUR and never the release (CI-32). There is no arm64 package: Arch Linux is x64 only, and Arch Linux ARM, a separate project, has no official container image to try each release in.
- **Updates.** ElectroBun's updater from GitHub Releases on macOS and Windows; on Linux the package manager replaces the app, and Settings links the latest release. The updater asks the app first and never installs while a call is recording or a final pass is running. The Windows updater has an open truncation bug (#535), so "check for update" always also links the full installer. The CLI tarball updates with `akou self-update`, verifying the tarball's build attestation (CI-21); how it checks the attestation is designed with self-update.
- **Toolchain pins.** ElectroBun 2.0.8 with its bundled Bun 1.4.4 for the app runtime; Hutch pinned to the version its npm bootstrap pairs with it (0.31.0); sherpa-onnx-node 2.0.x; Rust stable. Any `bun build --compile` output (the Linux CLI tarball, any macOS CLI binary) uses Bun 1.4.2 or newer, because 1.4.0 and 1.4.1 write an invalid Mach-O signature that macOS kills at exec ([oven-sh/bun#39764](https://github.com/oven-sh/bun/issues/39764)); the build script then runs `codesign -s - -f` and `codesign --verify --strict` on the binary, which fails the build if the signature is bad. Hutch's own HTTP client fails behind an `HTTPS_PROXY`; CI unsets it.
- **Homebrew tap push.** The tap is a separate repository, and the default `GITHUB_TOKEN` cannot push to another repository. The release job pushes the cask bump with a fine-scoped token (a GitHub App or a PAT limited to the tap repository) stored as the `TAP_PUSH_TOKEN` secret. The release checklist confirms the secret exists, and a dry-run bump in CI fails without it.

CI, its jobs and how a tag becomes a release are designed in [CI-CD.md](CI-CD.md), and the tests it runs in [TESTING.md](TESTING.md).

## 10. Repository layout

```
akou/
  LICENSE                     GPL-3.0
  AGENTS.md                   project conventions for agents working in the repository
  NOTICE                      hark (MIT), pasrom API security model (MIT), sherpa-onnx (Apache-2.0),
                              cpal (Apache-2.0), opus crate (MIT/Apache-2.0), libopus (BSD-3), ogg (BSD-3-Clause), model licences (Parakeet CC-BY-4.0, ...)
  package.json  bun.lock  electrobun.config.ts  biome.json
  src/
    main/
      index.ts                app wiring, window, tray, hotkey, login item, single instance, headless mode
      config/schema.ts        the one settings registry: keys, ranges, defaults; docs generated from it
      config/paths.ts         where akou keeps its own files
      call/                   state machine: idle, starting, recording, paused, stopping, ended, failed, interrupted
      capture/                engine.ts (CaptureEngine interface), helper.ts (spawn + packet reader), addon.ts (fallback), hark.ts (dialect)
      asr/                    live-worker.ts, finalize-worker.ts, speakers.ts, pad.ts, echo.ts, nemotron.ts (akou-diarize client), cloud.ts (the opt-in cloud engine, 3.6)
      vocab/                  files.ts (YAML read/write, import), decode-list.ts (cap, priority, model-type check),
                              dictionary.ts + dictionaries/<lang>.txt.gz (the word lists behind the dictionary filter),
                              bpe-vocab.ts (from tokenizer.json, tokenization check), check.ts, suggest.ts, pass.ts (layer 3 prompt + apply)
      query/                  context.ts, classify.ts, bm25.ts, chunks.ts, memo.ts, render.ts, ask.ts
      notes/                  notepad.ts, enhance.ts, templates.ts, cite-check.ts, templates/*.md (the five shipped)
      llm/                    provider.ts, harness.ts, openai-compatible.ts, anthropic.ts, none.ts (excerpts-only replies)
      api/                    server.ts, guard.ts, routes/*.ts
      mcp/                    server.ts
      share/                  transport.ts, local-link.ts
      handoff/                export.ts, hooks.ts, webhook.ts
      cli/                    cli.ts (loads the one command it runs), registry.ts (every command, for help and docs), commands/*.ts
      dictation/              dictation in the app (ux/DICTATION.md): the helper's dictate process, engine, store
      server/                 server mode (ux/SERVER.md): file jobs, keys, remotes, presets
      window/                 the desktop shell inside ElectroBun: window, tray, hotkey, login item, pill
      import/                 hark-viewer.ts
    core/
      log/                    events.ts (types), writer.ts, reader.ts, fold.ts, clock.ts
      vocab/                  correct.ts (read-time rules: whole-word, dictionary filter, fuzzy), used by fold.ts
    ui/                       index.html, app.ts, transcript.ts, notepad.ts, ask.ts, enhanced.ts, settings-page.ts, share-viewer.ts, theme.css
  native/akou-capture/        Rust: src/main.rs (helper), src/lib.rs (napi addon), protocol.rs, aligner.rs, opus_writer.rs,
                              health/{dead_call,stall,device_watch}.rs, macos/{tap,aggregate,mic,exclude}.rs,
                              windows/{loopback,app_loopback,mic,notify}.rs, linux/{pipewire,pulse}.rs
  native/akou-diarize/        Rust: src/main.rs (the helper), src/lib.rs (akou-diarize/1 frames, step and timeline arithmetic)
  skills/akou/SKILL.md
  skills/akou-vocab/SKILL.md  the learning skill: calendar, docs, repos, exports, web, always ending in a proposal
  templates/                  general, one-on-one, standup, customer-call, interview
  examples/hooks/             git-commit.sh, chat-webhook.sh
  tests/                      bun tests, security e2e, fixtures manifest (downloaded, never committed), eval/ (questions + gold ids)
  scripts/                    drift-test.ts, stamp-version.ts, patch-plist.sh, release-checklist.md; the soak is TS-24 in TESTING.md
  docs/                       the user docs, listed in docs/index.md, plus the design notes (DESIGN, ROADMAP, ux/, gates/, research/)
  .github/workflows/          the workflows of CI-CD.md
```

## 11. Milestones

Full exit criteria are in [ROADMAP.md](ROADMAP.md).

- **M0, gates (1 to 2 weeks).** ElectroBun with the Bun main process on three OSes; sherpa-onnx-node in a Worker inside the packaged app; the Rust tap plus separate mic through the aligner for 60 minutes live; helper spawned by the signed app gets grants attributed to akou that hold across an app restart and a signed update; forced helper hang and kill; recognizer real-time factor; harness spawned from the packaged bundle streaming into a test box; cold start under 3 s.
- **M1, macOS v0.1.** Replaces hark and hark-viewer: capture, log, live and final transcription, live labels and names, window parity, notepad, ask box (excerpts plus the harness), providers `harness`, `openai-compatible`, `anthropic` and `none`, fall back to the whole computer when every tapped app exits, CLI, API with the security suite, MCP, skill and `akou skill install`, export and hooks, import, `akou doctor`, a Developer ID signed and notarized DMG. Vocabulary layers 1 and 2: the files, decode biasing on Parakeet with the generated `bpe.vocab`, read-time correction, `vocab.*` events, "Fix this word", the `vocab` CLI, API and MCP tools, import of the older list formats.
- **M2, the notes loop.** Enhanced notes and templates, rolling memo, presets, re-enhance after final, harness session reuse, undo-stop, optional echo cancellation, webhook. Vocabulary layer 3: the post-call pass, proposals and the review list, the `akou-vocab` learning skill.
- **M3, Windows.** Process loopback, device notifications, installer, updater test, hardware checklist.
- **M4, Linux and sharing v1.** PipeWire and Pulse, `.deb`, `.rpm`, CLI tarball, a systemd user unit, a Wayland global hotkey through the portal where available, the share link.
- **Later, on demand.** The hub, embeddings (if the evaluation demands them), per-app capture on Linux, meeting detection with a "record?" prompt.

## 12. Risks and falsifiers

| # | Falsified by (measured) | Then |
|---|---|---|
| F1 | A helper spawned by the signed app on macOS does not get grants attributed to akou, or they do not hold across an app restart or a signed update (M0) | Build the same crate as the napi addon and capture in-process. Robustness returns to the one-process level; F3 becomes the gate |
| F2 | The mic and tap streams drift over 200 ms per hour against the host clock, or the first words after silence are lost when the tap resumes (M0). Neither happened. Drift between two independent device clocks is not measured (ROADMAP G4) | On macOS, the helper uses hark's aggregate with the mic as clock master. Windows and Linux keep independent streams |
| F3 | With in-process capture (F1 fallback), the soak shows more than one wedge or native crash per 50 recorded hours | Capture moves back out of process by any means that attribution allows, such as the app staying open with a hidden window |
| F4 | sherpa-onnx-node fails or crashes in a Bun Worker inside the packaged app on any target (M0) | Move recognition into the Rust crate through the official sherpa-onnx Rust crate, still in-process |
| F5 | The Bun main path breaks across two ElectroBun releases, or the napi addon fails to load on a target | Freeze the ElectroBun pair for that release. If it persists, swap the shell (the window is a plain web page) |
| F6 | Live real-time factor over 0.5 for two channels on a 4-core x64 laptop | A lighter live model, Parakeet for the final pass. Moonshine, the one first named here, is not planned: it is English only, which Parakeet already covers ([research/model-catalog-2026-10.md](research/model-catalog-2026-10.md)) |
| F7 | Replay evaluation: the answering segment is in the pack for fewer than 85 % of questions | Embeddings through the provider with rank fusion; retune budgets |
| F8 | Live speaker labels wrong on more than 30 % of turns in calls with 2 to 4 speakers | Show labels as "likely" until the final pass; consider Sortformer in a separate process on macOS |
| F9 | Harness spawned from the app bundle cannot be found, streams nothing, or a vendor's terms forbid it | Discovery through a user-set path; the raw-API and local providers remain the same interface; the terms question is documented and the harness path becomes opt-in |
| F10 | Warm start over 3 s p95 on the reference Mac | Keep a pre-built aggregate warm while idle |
| F11 | JS main-thread stall over 200 ms p99 while recording with the window open | Move BM25 rebuild and fold into a Worker |
| F12 | The audible click from the probe tap in Bluetooth headphones is real (human listening test in the M1 hardware release checklist) | Probe only on non-Bluetooth routes; otherwise rely on the "no lines for 90 s" amber banner |
| F13 | With `asr.parakeet.decoding` `beam`, decode biasing at the constant boost of 1.5 with a list under the cap inserts listed words into more than 1 in 15 negative clips of real calls in the nightly evaluation (at boost 3 the measured figure was 2 of 30; boost 1.5 on an earnings-call set gave 0 false insertions) | Greedy, the default, sends no list; for beam, lower the boost further or drop the cap; layer 2 and layer 3 carry the rest |

Risks without a clean falsifier: ElectroBun is young (v2 stable since 2026-08-22, about 120 open issues, including a webview that freezes after sleep on macOS until relaunch; the recording is unaffected because capture is in the helper and the window can be closed and reopened). Windows signing cost. Consent law; akou shows no reminder, and telling the others stays the user's job. Parakeet covers European languages only and does not report which one it heard; Whisper is selectable and does report it.

## Summary

- akou is one ElectroBun app on real Bun that owns the append-only event log, speech recognition in Workers, the query engine, the local API, MCP and the window, plus a small Rust capture helper per recording part that keeps the mic and the call on separate channels and can be killed if the OS audio layer hangs. The same crate builds as an in-process addon if macOS permission attribution forces it.
- Names, questions, answers, notes, corrections and health all live in the log, so an agent that loses its context loses nothing. Every time a person or model sees is wall-clock time.
- Questions get a pack of 4 to 8k tokens built in under 50 ms: roster, memo, the last minutes verbatim, BM25 hits over vocabulary-corrected text, at most one expiring draft line.
- Rare names and product terms are handled by one user-owned vocabulary in three layers: the recognizer is biased toward a short per-call list, every view corrects known mishearings without touching the raw log, and a post-call pass on the user's own provider corrects the rest and proposes new entries for the user to approve. The default provider is the user's own Claude Code or Codex, driven locally, with excerpts as the fallback when it is missing or exhausted.
- No knowledge base and no cloud: finished calls leave as Markdown with frontmatter, the event log and the audio, plus hooks, an optional signed webhook and API pull.
- Next: the M0 gates in ROADMAP.md, especially permission attribution for the helper and the 60-minute two-clock drift test.
