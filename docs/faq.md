---
title: "FAQ: Granola, privacy, Linux and Windows, Zoom and Teams"
description: "Short answers: how akou differs from Granola, whether anything leaves your Mac, which systems it runs on, and whether it records Zoom, Meet or Teams."
---

# FAQ

The questions people ask first. Each answer points at the page with the detail.

??? question "How is this different from Granola?"

    akou keeps the loop Granola made popular: it captures the call without a bot, you take rough notes during the call, and you can ask about it. The rest runs on hardware and accounts you own. Transcription runs on your Mac, there is no account and no akou cloud, and your own terminal agent (Claude Code, Codex or anything that speaks MCP) can start, follow and question the call. The code is GPL-3.0-or-later.

??? question "Does anything leave my Mac?"

    Not unless you turn it on. The audio, the transcript, the notes, the voiceprints of the people you named and the speech models stay on your disk. Ask sends a small excerpt of the call to the provider you picked: your own Claude Code or Codex, a local model (which stays on your machine), or an API with your key. The provider `none` sends nothing. The export folder, hooks and the signed webhook go only where you point them. See [Providers](providers.md) and [Hand-off to your knowledge system](knowledge-handoff.md).

??? question "Does it work on Windows or Linux?"

    On Linux, yes, from 1.9.0: a `.deb` for Ubuntu 24.04 or newer and Debian 13, and an `.rpm` for Fedora, each for x64 and arm64, and `akou-bin` on the AUR for Arch Linux on x64. It has been tested in containers of those systems, and on real Hyprland, sway, GNOME and Plasma sessions in a virtual machine. It has not been tested yet on a computer with its own screen and graphics card. There is no Windows app yet: the Windows download is the `akou` command line alone, which manages models and settings and drives a remote akou, but cannot record. The transcription server runs on Linux in Docker. See [Getting started on Linux](getting-started.md#linux) and [Server mode](server.md).

??? question "Is the app signed?"

    Yes, since 0.6.1. The app and the `akou` command line are signed with a Developer ID and notarized by Apple, so macOS opens them without a warning and should keep the microphone and system audio grants across updates. 0.6.0 and older carry an ad-hoc signature only. Check the download against `SHA256SUMS`. See [Signed and notarized](getting-started.md#signed-and-notarized).

??? question "Does it record Zoom, Meet or Teams?"

    It records whatever your Mac plays, so any meeting app works: the call audio is the whole computer or one app you pick, and your microphone is kept on a separate channel. Nothing joins the meeting as a bot, and akou never talks to a meeting service. Tell the others you are recording.

??? question "Can it search across my calls?"

    No, by design. akou records, transcribes and answers questions about one call. Searching across meetings belongs to the system you already keep your knowledge in, an Obsidian vault, a Git repository or a wiki, and akou hands every finished call to it. See [Hand-off to your knowledge system](knowledge-handoff.md).

??? question "Does akou remember people's voices?"

    Yes, the voices of the people you name, so it can name them again in a later call. akou keeps a voiceprint for each speaker you named in a call, once that speaker has about 10 s of speech, at most 8 per person and 150 people, in `voices.yaml` in the config folder. It computes and keeps them on this computer only: nothing is sent, an export leaves them out, and nothing trains a model. A voiceprint older than 3 years is dropped, and deleting a call for good drops what that call taught; a call in the trash keeps it. `akou voices` lists the people, and Settings > Voices or `akou voices rename` and `akou voices forget` rename one person, forget one person, forget what one call taught or forget them all. "Recognise voices across calls" in Settings > Speakers is on by default. Off, akou stops learning and matching voices and keeps the file. Server mode never recognises voices. See [Voices you named](how-it-works.md#voices-you-named).

??? question "Does it use my Claude Code subscription?"

    Only if you pick it. The `harness` provider runs your own Claude Code or Codex, so questions are answered on your subscription, and only when you ask: the rolling memo that would run on its own is off for the harness. Whether the vendors' consumer terms cover this is an open question we record before each release. See [Terms of service: an open risk](providers.md#terms-of-service-an-open-risk).

??? question "How big is the download?"

    The app is a normal DMG. The speech models are one more download on the first run, into Application Support, each file checked against a pinned SHA-256. On a Mac with a GPU and 16 GB of memory it is about 3.7 GB: streaming Nemotron for the live transcript and Qwen3-ASR for the transcript after the call. With less memory it is about 3.0 GB, with Parakeet for both, and Qwen3-ASR for dictation is about 2.5 GB more.

??? question "Can I use it without a model provider or an agent?"

    Yes. Recording, the live and final transcripts, notes, speakers and the hand-off all run without one. With the provider set to `none`, the ask box becomes "Search this call" and finds the exact words with their times.

??? question "Is there a mobile app?"

    No. akou runs on a Mac, and as a server in Docker.
