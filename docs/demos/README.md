# Three-minute demo walkthrough

[Watch the narrated MP4](release-stride-walkthrough.mp4) · [Transcript](release-stride-walkthrough-transcript.md) · [English captions (WebVTT)](release-stride-walkthrough.vtt) · [Repeat the demo](../demo-guide.md)

![Two changes selected while a third is held back in the simulated local demo](screenshots/03-selected.jpg)

The **180-second, 1920 × 1440 H.264/AAC MP4** is an edited walkthrough assembled from screenshots of the working local app, with conversational AI-generated narration produced using the Sound plugin. It is not a continuous screen recording. It contains no music. The video includes on-screen script captions and a persistent simulation label; the site player also offers English WebVTT captions. Captions are timed from the script, rather than word-aligned transcription. Short silent reading pauses appear at 0:40–0:48 and 2:48–3:00.

Recorded on **2026-12-24**, from package version **1.0.0**, source commit `b5f0e3b2cb4b66731d003dc9bac73934c221d7db`, with a correction to the demo footer clarifying that deployment outcomes are simulated examples. The capture used a separate credential-free local session at `http://localhost:5184`, with API port `3012`.

All repositories, people, PRs, GitHub/AWS actions, checks, deployment outcomes and conflict resolution shown are demo fixtures. Reaching Production records the final Git branch stage; it does not prove a successful application deployment or identify currently serving traffic. Live GitHub reviews and protections remain authoritative.

## Chapters

| Time | Chapter |
| --- | --- |
| 0:00 | Pipeline, owners and work branches |
| 0:20 | Select WI-201 and WI-202; hold WI-203 |
| 0:40 | Pause to inspect readiness before merging |
| 0:48 | Selective result and deployment evidence |
| 1:08 | Shared squash groups move together |
| 1:28 | Conflict assigned to its developer owner |
| 1:48 | Developer submits the simulated resolution |
| 2:08 | Administrator reviews, promotes and inspects history |
| 2:28 | First release guidance and local demo commands |
| 2:48 | Read the commands and guide locations |

## Screenshots

The [project site](../index.html#demo) embeds the video and links these full-size captures:

- [Selective promotion result](screenshots/06-selective-result.jpg): WI-201 and WI-202 reached UAT; WI-203 remains in Integration.
- [Deployment evidence](screenshots/07-deployments.jpg): successful CI alongside a failed simulated environment deployment.
- [Assigned resolution request](screenshots/11-resolution-request.jpg): the developer's in-app handoff and submission action.

The remaining [screenshots](screenshots/) preserve the checkpoints used in the edit. Browser tabs and address bars are excluded. The resolution-request shot is scrolled below the app banner, so its fixture text and the video's persistent label explicitly identify the simulation.

## Rebuild and verify

The committed [scene timeline](walkthrough-scenes.json), [script and caption timing](walkthrough-script.json), screenshots and existing compressed voiceover are the inputs. Rebuilding does not generate new speech. On macOS with Apple Command Line Tools, run from the repository root:

```bash
swift -module-cache-path /tmp/release-stride-swift-cache scripts/render-demo.swift /tmp/release-stride-walkthrough.mp4
```

Choose a fresh output path; the renderer refuses to overwrite one. It needs access to macOS media encoding services. It uses Apple AVFoundation; newer SDKs may print deprecation warnings. Original Sound WAVs and continuation files stay in ignored local working storage and are not published.

Verification checks the 180-second duration, video dimensions/frame rate, complete audio decoding and levels, representative decoded frames across the chapters, caption/scene timing, and local site asset links. The generation and editing environment cannot listen to the narration by ear; pronunciation, exact spoken wording and naturalness still need human review before public promotion. The files and project-site changes are prepared in this checkout; no site deployment is performed here.

## Earlier sample

The earlier [95-second narrated recording](release-stride-sample-natural-voice.mp4), [transcript](release-stride-natural-voice.md), [captions](release-stride-natural-voice.vtt) and [preview](release-stride-sample-poster.png) remain available. That take used the pipeline overview and predates the expanded scenario coverage. Its Kokoro-generated voice is separate from the new Sound narration.
