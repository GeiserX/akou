<p align="center">
  <img src="docs/images/banner.svg" alt="akou" width="100%">
</p>

<h1 align="center">akou</h1>

<p align="center">
  <a href="https://github.com/GeiserX/akou/releases"><img src="https://img.shields.io/github/v/release/GeiserX/akou?include_prereleases&style=flat-square" alt="Release"></a>
  <a href="https://github.com/GeiserX/akou/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/GeiserX/akou/ci.yml?style=flat-square&label=CI" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/GeiserX/akou?style=flat-square" alt="License"></a>
  <a href="https://hub.docker.com/r/drumsergio/akou"><img src="https://img.shields.io/docker/pulls/drumsergio/akou?style=flat-square&logo=docker" alt="Docker pulls"></a>
  <a href="https://github.com/GeiserX/akou/stargazers"><img src="https://img.shields.io/github/stars/GeiserX/akou?style=flat-square&logo=github" alt="Stars"></a>
  <a href="https://owndata.club/projects/akou/"><img src="https://owndata.club/assets/badge/member.svg" alt="Member of OwnDataClub"></a>
</p>

akou is a desktop app for macOS that records your calls on your own computer, transcribes them on the machine, and answers questions about a call while it is still running. There is no bot in the meeting, no account and no cloud: your own terminal agent (Claude Code, Codex or anything that speaks MCP) can follow and question the call, and the notes land in files you own. The same core runs as a [self-hosted transcription server](https://geiserx.github.io/akou/server/) in Docker.

<img src="docs/images/screenshots/calls.png" alt="A saved call in akou: calls by workspace on the left, three speakers with their talk time, a transcript with a time and a name on every line, and the notes taken during the call on the right" width="100%">

## Features

- Records the microphone and the call audio on separate channels, with no bot in the meeting and no virtual audio driver.
- Shows a live transcript as people speak, and runs an accurate pass with speaker labels on your Mac after the call.
- Keeps a timestamped notepad while the call runs; every note carries the time it was written.
- Answers a question about the call while it runs, with the Claude Code or Codex you already pay for, a local model, or your own API key. With none, Ask becomes a search of the call.
- Lets your agent start, follow, question and annotate a call from the terminal, over a local API or MCP.
- Types what you dictate into any app when you hold a key, and learns a word you fix only if you say yes.
- Fixes names and product terms across calls from one word list you own.
- Hands a finished call to your own vault or repository as Markdown, an event log and the audio, through an export folder, hooks, a signed webhook or the API.
- Runs as a transcription server in Docker, with file jobs, an OpenAI-compatible endpoint, and Wyoming (Home Assistant Assist) and Bazarr's `/asr` endpoints, each one setting away.

## Quick start

```sh
brew install --cask geiserx/akou/akou
# or download akou-1.8.2-macos-arm64.dmg from https://github.com/GeiserX/akou/releases and drag akou into Applications
open -a akou
```

The first window asks what you will use akou for and downloads the speech models (about 3.0 to 3.7 GB, by what your Mac runs). At your first Record, macOS asks for the microphone and system audio; the call then shows up in the sidebar with a live transcript. Needs a Mac with Apple silicon and macOS 14.4 or later. To let Claude Code or Codex follow your calls, install the command line from the akou menu and run `akou skill install`; see [Getting started](https://geiserx.github.io/akou/getting-started/) and [Agents and the command line](https://geiserx.github.io/akou/agents/).

## Status

1.0.0 is the first stable release. The 0.x releases were prereleases. The app runs on macOS on Apple silicon only, signed with a Developer ID and notarized since 0.6.1. The Windows and Linux archives are the `akou` command line alone: they manage models and settings and drive a remote akou, but cannot record. Each release's [changelog entry](CHANGELOG.md) lists its known limitations.

## Documentation

Docs: https://geiserx.github.io/akou/

- [Getting started](https://geiserx.github.io/akou/getting-started/): install, the first open, the models, permissions, your first call
- [Configuration](https://geiserx.github.io/akou/configuration/): every setting and its default
- [Usage](https://geiserx.github.io/akou/usage/): the window, notes, Ask, speakers, workspaces
- [Dictation](https://geiserx.github.io/akou/dictation/): hold a key, speak, and the words land where the cursor is
- [Agents and the command line](https://geiserx.github.io/akou/agents/): the skill, the plugin, the CLI, the API and MCP
- [Providers](https://geiserx.github.io/akou/providers/): what answers questions, and what it sees
- [Hand-off to your knowledge system](https://geiserx.github.io/akou/knowledge-handoff/): export folder, hooks, webhook, pull
- [Server mode](https://geiserx.github.io/akou/server/): the Docker image, keys, GPUs and presets
- [How it works](https://geiserx.github.io/akou/how-it-works/)
- [Troubleshooting](https://geiserx.github.io/akou/troubleshooting/)
- [Development](https://geiserx.github.io/akou/development/): build, test, release

## Support this project

Some links below are referral links — using them supports this project at no extra cost to you.

- [Hostinger VPS](https://www.hostinger.com/vps-hosting?REFERRALCODE=ZETQINFOOMAB): up to 20% off your first 12+ month plan for new customers (code `ZETQINFOOMAB`), for a Docker-ready Linux VPS to self-host akou in server mode.
- [Railway](https://railway.com?referralCode=QfZlHJ): $20 credit when you sign up through this link and upgrade to a paid plan, for running self-hosted services with no server to look after.
- [Vast.ai](https://cloud.vast.ai/?ref_id=452772): GPU cloud by the hour for Whisper and AI transcription workloads.
- [Raycast](https://raycast.com/?via=sergio-fernandez): 10% off Raycast Pro, a macOS launcher with script commands, handy for running the `akou` command line from the keyboard.

See all offers and ways to support GeiserX on [geiserx.github.io/referrals](https://geiserx.github.io/referrals/).

[CashPilot](https://github.com/GeiserX/CashPilot) is a self-hosted dashboard that runs passive-income apps on hardware you already have. What it earns depends on your country, ISP and hardware. Its sign-up links are referral links that also support these projects.

A star on GitHub helps other people find akou. You can also back the work directly on [GitHub Sponsors](https://github.com/sponsors/geiserx) or [Buy Me a Coffee](https://www.buymeacoffee.com/geiser).

## License

[GPL-3.0-or-later](LICENSE). akou is written from scratch and replaces [hark](https://github.com/PhantomYdn/hark), whose capture design it carries over in full.
