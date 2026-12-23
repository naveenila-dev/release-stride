# ReleaseStride demo guide

Use this guide to try the current local demo and prepare a short product walkthrough. Watch the [narrated sample recording](demos/release-stride-sample-natural-voice.mp4) or read its [chapters and recording notes](demos/README.md). The conversational neural voiceover explains the workflow in plain English; a [spoken transcript](demos/release-stride-natural-voice.md) is also available. Use the scenario controls below to reset deterministic examples without restarting the API. The existing recording shows the pipeline overview; it predates the additional scenarios.

## Start the current demo

From a checkout of this repository, install Node.js 26+, npm, and Git, then run:

```bash
npm ci
npm run dev
```

Open **http://localhost:5173**. A fresh checkout starts in demo mode without AWS credentials, a GitHub App, or an OAuth registration. The banner reads **LOCAL DEMO**; GitHub/AWS actions are simulated and data lives in API memory.

If an existing checkout has `DEMO_MODE=false` in its environment or `.env`, explicitly select the simulation before starting. In a POSIX shell:

```bash
DEMO_MODE=true npm run dev
```

As admin, choose a **Demo scenario** and click **Load / reset scenario** to replace all in-memory demo data, including additional pipelines, work items, history, membership edits, and locks. The page reloads after loading. This affects every tab connected to that local API. Repeating the same scenario restores the same cards, branches, commit groups, and conflict assignment. Restarting the API returns to **Pipeline overview**; a browser refresh alone preserves the current scenario. Use **View as developer** or **View as admin** in the banner to switch roles. If your browser remembers the developer role, switch back to admin before the walkthrough.

### If a port is already in use

The default frontend is **http://localhost:5173**, and its local API uses **127.0.0.1:3001**. An earlier development session may still be running: open the frontend URL, or stop that session with **Ctrl+C** in its terminal before starting again.

To run a separate session, choose free ports for both servers. In a POSIX shell:

```bash
API_PORT=3002 APP_URL=http://localhost:5174 npm run dev
```

Open **http://localhost:5174** for that session. The launcher sets the frontend port and API proxy consistently; it leaves existing processes untouched. Stop it with **Ctrl+C** to stop both of its servers. For real OAuth development, register the callback URLs for the chosen frontend origin as well.

## Walk through the available workflow

The seeded **Customer platform** pipeline represents `integration → uat → staging → main`. **In Progress** contains development work before the first shared stage. Seeded cards include WI-101 in Integration, WI-102 in In Progress, WI-103 in UAT, and WI-104 in Staging.

1. Open **Pipeline board** and inspect the cards, owners, branch names, and stages. Explain that each stage represents a Git branch; the Production column records reaching the final Git stage.
2. As admin, select **WI-101** in Integration and choose **Promote selected**. This prepares its simulated UAT promotion. Open **Promotions** and inspect its `awaiting_merge` state; no real worker or GitHub PR is created.
3. Choose **Merge & promote** for that promotion. Return to **Pipeline board** and confirm WI-101 is in UAT. Its next-stage promotion is prepared automatically. Existing ready demo cards need this initial prepare step; subsequent promotion merges and advances them.
4. Follow WI-101 through Staging and Production using **Merge & promote** in **Promotions**. Finish this sequence before demonstrating another item's promotion: only one promotion can be active per pipeline.
5. Switch to **View as developer**. Show the difference between owning development work and having release-manager permissions for later stages. Select **View as admin** to return.
6. Open **Activity history** to see the recorded promotion events. Show **Manage members** and **Pipeline details** if the audience needs setup context.

The seeded repository and PR references are examples, not evidence of live GitHub activity. Git stages represent branch progress, not deployment success. The simulation banner and scenario controls remain visible across the board, promotions, and history views. Scenario loading is administrator-only and unavailable in AWS Lambda, even if `DEMO_MODE=true` is set there.

## Repeatable demo scenarios

Switch to **View as admin**, select a scenario, then click **Load / reset scenario**. The scenario guidance stays visible while you switch roles and tabs. Loading restores its starting state; promotion and activity timestamps created during interaction reflect the current time.

### Select two, hold one

1. Load **Select two, hold one**. WI-201, WI-202, and WI-203 start in Integration with independent simulated commits.
2. Select WI-201 and WI-202, leaving WI-203 unchecked. Choose **Promote selected** to prepare their UAT PR.
3. Open **Promotions** and choose **Merge & promote**. Return to **Pipeline board**: WI-201 and WI-202 reached UAT, while WI-203 remains unchanged in Integration. Their following Staging PR is prepared automatically.
4. Inspect **Activity history**, or load the scenario again to repeat it.

### Inseparable promotion group

1. Load **Inseparable promotion group**. WI-301 and WI-302 share a simulated squash commit; WI-303 is independent.
2. Select WI-301. The board selects WI-302 too and shows the group's keys. Deselect either member to clear the pair.
3. Select the pair again and choose **Promote selected**, then **Merge & promote** in **Promotions**. Both advance to UAT; WI-303 stays in Integration. The API also rejects attempts to promote only one group member.

### Conflict assigned to owner

1. Load **Conflict assigned to owner**. Open **Promotions** to inspect WI-401's simulated conflict in `src/invoice.ts`, targeting UAT. The resolution request is already assigned to `developer@example.com`; **Activity history** records this handoff.
2. Choose **View as developer**, return to **Pipeline board**, and inspect **Resolution requests**. Choose **Submit resolution** to simulate a completed fix and prepare the review PR. No local Git commands, push, or live repository are needed.
3. The developer cannot merge into UAT. Choose **View as admin**, open **Promotions**, and choose **Merge & promote**. WI-401 reaches UAT, its request becomes resolved, and its Staging promotion is prepared.
4. Load the scenario again to restore the conflict and its assigned request. This fixture demonstrates the handoff; it does not execute Git conflict resolution or validate live GitHub reviews and checks.

## Demonstrate a real GitHub release

Use a disposable repository and follow the [AWS installation guide](aws-deployment.md), including GitHub App permissions, webhooks, squash-only settings, reviews, and CI checks.

Create an independent change on a generated work branch and push it. Confirm its development PR opens automatically, then complete the required GitHub reviews/checks. Use **Promote to next stage** or **Promote selected** to merge and advance the work. Review the following promotion PR in GitHub before advancing again; required reviews and checks remain authoritative.

For a conflict demonstration, prepare conflicting edits to the same line in a work item and its destination stage in that disposable repository. After the worker records the conflict, use **Request resolution**, sign in as the assigned developer, follow the displayed branch/remaining-commit instructions, push the completed resolution, and choose **Submit resolution**. Have a release manager review the resulting PR and use **Merge & promote** after required checks pass.

Show the conflict before and after resolution, and explain which actions are performed by the developer and release manager. Avoid displaying private repository content, credentials, account details, or other people's information in recordings. Completing a Git promotion does not establish that an application deployment succeeded; show the repository's deployment workflow separately when relevant.

## Three-minute video storyboard

The current [sample recording](demos/README.md) covers the implemented workflow in approximately 95 seconds. Use this outline for a longer walkthrough with the app version being demonstrated; keep the local simulation banner visible when recording the demo.

| Time | Show | Explain |
| --- | --- | --- |
| 0:00–0:20 | Pipeline board and demo banner | ReleaseStride helps teams choose which GitHub work moves through branch stages. State that this recording uses simulated integrations. |
| 0:20–0:45 | Work-item cards across stages | Show owners, branch names, and work waiting at different points. Git branch progress is separate from deployment status. |
| 0:45–1:30 | Select WI-101, prepare its promotion, then Merge & promote | Move selected work forward while other work stays in place. Explain real GitHub reviews/checks using narration or a clearly identified live-repository clip. |
| 1:30–2:05 | Conflict assigned to owner scenario and role switch | Explain conflict assignment and developer resolution. Load the conflict scenario, submit its simulated resolution as developer, and return to admin for Merge & promote. Keep the simulation banner visible. |
| 2:05–2:35 | Promotions and Activity history | Show which work moved, the destination, and the recorded actor/events. |
| 2:35–3:00 | Local demo commands and AWS guide link | Invite viewers to try the local demo and share their release workflow. Mention GitHub, squash-merge, and AWS requirements for a live installation. |

Before publishing, add captions, note the app version, check every visible claim against that version, verify the demo and installation links, and publish the finished video link in the README. Track expanded recordings and screenshots in the [roadmap](../ROADMAP.md).

## Feedback from first teams

For assisted trials, ask a team to demonstrate its last release before setting up ReleaseStride. Record the team's existing branch strategy, release preparation time, approval/conflict handoff, and current tools. During the trial, record setup blockers, completed promotions, time spent, and whether the team chooses it for the next release.

Use aggregate or anonymized examples in public feedback. Ask before sharing a team's name, repository details, screenshots, or measured results. A completed demo or GitHub star does not establish recurring use; prioritize teams completing subsequent real releases.
