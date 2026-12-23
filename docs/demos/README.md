# Sample demo recording

[Watch the narrated MP4](release-stride-sample-narrated.mp4) · [Spoken transcript](release-stride-narration.md) · [Spoken captions (WebVTT)](release-stride-narration.vtt) · [Original silent MP4](release-stride-sample.mp4) · [Demo guide](../demo-guide.md)

![ReleaseStride sample demo preview](release-stride-sample-poster.png)

Recorded from **http://localhost:5174/** using the working local demo. The recording is approximately **95 seconds**, with a **1600 × 1000** H.264 MP4 and plain-English narration explaining the product and the actions on screen. The voiceover uses an installed English (Australia) speech-synthesis voice; there is no music. The narrated version preserves the original video and adds an AAC audio track plus optional English subtitles matching the spoken words.

On-screen summaries occupy a separate band below the captured app; the original simulation banner remains visible. The [spoken transcript](release-stride-narration.md) and [spoken captions](release-stride-narration.vtt) match the narration. The original [on-screen summary captions](release-stride-sample.vtt) are separate, and the [silent recording](release-stride-sample.mp4) remains available.

The recording shows WI-101 moving from Integration through UAT and Staging to Production, switching to the developer view, and reviewing activity history. Other work items remain at their existing stages. GitHub and AWS actions are simulated. Reaching Production here means reaching the final Git branch stage; application deployment is verified separately. Conflict generation and real GitHub approvals are outside this sample.

## Chapters

| Time | Chapter | Caption |
| --- | --- | --- |
| 0:00 | RELEASESTRIDE / OPEN-SOURCE RELEASE MANAGEMENT | Choose which GitHub changes move into your next release. |
| 0:09 | SELECT THE WORK TO PROMOTE | Select WI-101 while the other work items stay where they are. |
| 0:18 | PREPARE THE NEXT STAGE | The demo prepares a promotion for UAT. Live GitHub reviews and checks remain required. |
| 0:26 | ADVANCE TO UAT | Merge & promote advances WI-101 and prepares its following stage promotion. |
| 0:38 | CONTINUE TO STAGING | Follow the same selected work through the configured branch stages. |
| 0:49 | REACH THE FINAL GIT STAGE | Production here means the main branch. Application deployment is verified separately. |
| 1:02 | SEE THE DEVELOPER VIEW | Developers own development work; release managers and administrators control later promotions. |
| 1:11 | REVIEW THE ACTIVITY HISTORY | See promotion events, the destination stage, and who performed the action. |
| 1:23 | TRY THE LOCAL DEMO / SELF-HOST ON AWS | This sample uses simulated GitHub and AWS actions. Start locally with npm ci and npm run dev. |

## Repeating the walkthrough

Follow the [local demo walkthrough](../demo-guide.md#walk-through-the-available-workflow). This take used the standard seeded Customer platform pipeline and completed WI-101 through its final stage. Restart the local demo API to restore the seeded state before another take; refreshing the browser alone does not reset data.

The sample is recorded from the current working tree (package version 1.0.0), not evidence of a tagged production release or live integration test. The [roadmap](../../ROADMAP.md) tracks resettable scenarios, conflict fixtures, and a longer walkthrough.
