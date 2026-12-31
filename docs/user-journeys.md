# User journeys

How far a person gets with akou on a Linux desktop, one goal at a time. Each run of the journeys updates this page.

- Last run: 2026-12-29, not finished. One of six planned walks is done.
- Product: the published AUR package `akou-bin` 1.10.0-1, on Arch Linux.
- Computer: a virtual one with 4 CPU cores, a virtual microphone and speakers, and no graphics card.

The walker was an automated tester. It got a goal, a starting point and a limit on its actions, and used only what akou and its docs show. Another tester scored its log. The walker had seen the name akou before the run. A journey can therefore get "done with help" at best, and the whole run counts as unverified. Failures still count.

## Surfaces and people

| Surface | Starting point |
| --- | --- |
| Install | [Getting started](getting-started.md#linux) and the AUR package |
| Desktop app | akou in the applications menu, its tray icon and the recording bar |
| Command line | `akou`, and the [command-line reference](cli.md) |
| Settings and speech models | in the app, and [Configuration](configuration.md) |
| Notes, speaker names and search | in the app, and [Usage](usage.md) |
| Desktop shortcut | [Getting started](getting-started.md#linux) |
| Recovery | [Troubleshooting](troubleshooting.md) |

Two people: a new user, who knows only the website, and an advanced user, who has used akou for some days or weeks and has read the docs.

Out of scope: macOS, dictation, the Docker server, the HTTP API, MCP and other Linux distributions.

## Journeys

| Journey | Person | Desktop and scale | Outcome | Time to first useful result |
| --- | --- | --- | --- | --- |
| Install akou and get it ready to record | New | Hyprland, 150%, 2 GB of memory | Done with help (17 of 20 actions) | 334 s |
| Make a first recording and read what akou wrote | New | Hyprland, 150%, 2 GB of memory | Failed. Linux closed akou twice for lack of memory | None |
| Record both sides and find what the other person said | New | Plasma, 100% | Not reached | |
| Give the other speaker a name | New | Plasma, 100% | Not reached | |
| Hide akou, bring it back, quit it | New | Plasma, 100% | Not reached | |
| Write a reminder during a call and find it later | Advanced | GNOME, 125% | Not reached | |
| Read a call in a dark room | Advanced | GNOME, 125% | Not reached | |
| Start and stop a recording from another program | Advanced | GNOME, 125% | Not reached | |
| Read a long transcript, play a sentence, copy it | Advanced | Hyprland, 150% | Not reached | |
| Record with another speech model | Advanced | Hyprland, 150% | Not reached | |
| Update the package and keep the calls | Advanced | Plasma, 200% | Not reached | |
| Take a call out, then remove akou and its data | Advanced | Plasma, 200% | Not reached | |
| Open akou with no XWayland and no sound server | Advanced | Hyprland, 100% | Not reached | |
| Record on that same computer | Advanced | Hyprland, 100% | Not reached | |

Both walked journeys ran on 2026-12-29 against 1.10.0. The new user's first walk still needs its second pass.

## Findings with a fix

All of these fixes are in 1.11.0 ([changelog](../CHANGELOG.md)). No journey has been walked again on 1.11.0.

| Severity | Finding in 1.10.0 | In 1.11.0 |
| --- | --- | --- |
| Blocker | With 2 GB of memory, akou downloaded 3 GB of models and said "Ready". Linux then closed it during the first call. Nothing warned about it | Under 6 GB, akou warns in the setup, in the window and in `akou doctor` |
| Major | akou stayed light on a dark desktop, on Hyprland, Plasma and GNOME, and had no setting for it | akou follows the desktop's light or dark, and has a theme setting |
| Major | On Hyprland at 125% or 150%, the text was ragged. Plasma and GNOME drew it sharp | On such desktops akou's windows open on Wayland itself |
| Major | On Hyprland, the recording bar took half of the screen when the window was closed during a call | The recording bar floats |
| Major | In a small window, the recording controls lay over each other | The controls take more lines when one is too short |
| Major | After akou stopped during a call, the call said "ended unexpectedly" with no reason, and nothing said whether the audio was safe | The call says why it ended and that akou kept the audio it had saved |

The dark mode, text and recording bar findings come from checks of each desktop, outside the walks.

## Open findings

All of these are minor. Each was seen once in 1.10.0, in the first walk or while its findings were checked. None has been checked again in 1.11.0.

| Finding | What would close it |
| --- | --- |
| While akou was running out of memory, a banner said "The recording is fine; lines will catch up." | The banner promises only what akou has checked |
| A call with audio and no transcript shows no way to transcribe it. Only `akou finalize` does it | A button on that call |
| "Restart" on a stopped call does not say that it records again | A label or a line that says so |
| A stopped call showed two lengths (53 s and 2 min), and after Restart its timer also counted the time akou was closed | One length, from the recorded audio |
| Setup selects dictation on Linux, although dictation needs macOS | Dictation is not offered on Linux |
| Setup says that the system will ask for the microphone, beside a microphone already marked "Allowed" | The text matches the state |
| The models step has no way on without the 3 GB download, and no earlier step says that it is needed | An early line about the size, and a way to do it later |
| Setup shows Cancel on its first step only | Cancel on every step |
| The Calls page does nothing during setup | It opens, or it is shown as not available |
| Troubleshooting has nothing about a failed install on Linux | A section for it |
| The instructions for a bug report ask for a macOS version only | They ask for the system and its version |
| Every settings change says "take effect at the next start of akou", also when the change works at once | The message only where a restart is needed |

Cosmetic: the setup does not show the recordings folder as a path. Skip is not explained. Some model descriptions are technical or cut off. The assistant menu runs over the edge of its card.

These go to the maintainer.

## What held

- The three install commands from the docs worked as written, and akou was in the applications menu after them.
- The models downloaded with visible progress, and the row said when they were ready.
- After both stops during a call, the audio that akou had saved was still in the recordings folder.

## Unverified

| Not covered | What would cover it |
| --- | --- |
| The twelve journeys marked "Not reached" | The same walks on a computer with 6 GB of memory |
| Every fix in the table above, as a user meets it | A fresh walk on 1.11.0 |
| The recording bar with its longest text on Hyprland | 1.11.0 in a Hyprland session. A headless sway session passed |
| akou in a session with no X server | 1.11.0 in Hyprland with XWayland off |
| Keyboard only, missing fonts, and every scale on every desktop | The sweeps after the walks |
| The speech models that need more than 6 GB | A computer with 16 GB |
| Bringing in audio from elsewhere, export, webhooks, questions about a call | The next run |
| A broken download, a full disk, a computer that loses power | The next run |

## What needs a person

This run cannot judge:

- how the text looks on a real screen
- how fast akou is with a real graphics card
- how it works with a real microphone or headset
- how it reads in a screen reader

No person has walked these journeys yet.

To walk them yourself, pick one goal from the table and start from [Getting started](getting-started.md#linux). Tell us where you paused, guessed, waited, or saw a result you did not trust.
