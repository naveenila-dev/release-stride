# ReleaseStride demo guide

Use this guide to try the current local demo. Watch the [three-minute narrated walkthrough](demos/release-stride-walkthrough.mp4) or read its [chapters and production notes](demos/README.md). The edited app screenshots show selective promotion, shared squash groups, deployment evidence, and conflict handoff. Conversational AI-generated narration has [script-timed captions](demos/release-stride-walkthrough.vtt) and a [transcript](demos/release-stride-walkthrough-transcript.md). All GitHub/AWS actions and outcomes are simulated. Use the scenario controls below to repeat the examples without restarting the API.

## Start the current demo

For an optional runtime that serves the built UI with isolated, expiring visitor
state, see the [browser preview guide](preview.md). It is unpublished and requires
a separate hosting review before offering a shared URL; the local development
server below remains for individual development.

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
4. Follow WI-101 through Staging and Production using **Merge & promote** in **Promotions**. Independent work can prepare and review PRs into the same destination while another PR awaits review. Only overlapping work item selections are reserved; actual merges are coordinated.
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

The [expanded walkthrough](demos/README.md) is exactly three minutes, using the following captured scenes. The video keeps a persistent simulation label, including while the app is scrolled to the resolution request. It is an edited screenshot walkthrough, rather than a continuous screen recording or live integration test.

| Time | Show | Explain |
| --- | --- | --- |
| 0:00–0:20 | Pipeline overview | Cards connect owners and work branches to ordered Git stages; integrations are simulated. |
| 0:20–0:40 | Select two, hold one; prepared promotion | Select WI-201 and WI-202 while WI-203 stays behind. |
| 0:40–0:48 | Readiness panel; silent reading pause | GitHub reviews, required checks and branch protections remain authoritative. |
| 0:48–1:08 | Selective result; deployment panel | Selected cards advanced. Successful CI does not establish deployment success. |
| 1:08–1:28 | Shared squash group | Selecting either grouped card includes both items. |
| 1:28–1:48 | Conflict fixture; developer view | Inspect the simulated invoice conflict and assigned owner. |
| 1:48–2:08 | Resolution request; developer review | Submit the simulated fix; the developer cannot merge into UAT. |
| 2:08–2:28 | Administrator merge; resulting board; history | Review, advance, and inspect recorded handoff events. |
| 2:28–2:48 | First-run checklist; local commands | Try the demo, then follow the AWS and first release guides. |
| 2:48–3:00 | End card; silent reading pause | Read the commands and guide locations. |

The [project site](https://naveenila-dev.github.io/release-stride/#demo) includes a video player and full-size screenshot links. Production notes identify the captured source commit and provide a macOS rebuild command using the existing narration. Before recording another version, verify the visible claims, script, captions and local links against that checkout.
## Feedback from first teams

For assisted trials, ask a team to demonstrate its last release before setting up ReleaseStride. Record the team's existing branch strategy, release preparation time, approval/conflict handoff, and current tools. During the trial, record setup blockers, completed promotions, time spent, and whether the team chooses it for the next release.

Use aggregate or anonymized examples in public feedback. Ask before sharing a team's name, repository details, screenshots, or measured results. A completed demo or GitHub star does not establish recurring use; prioritize teams completing subsequent real releases.

## Try a work ownership handoff

Reset to the **Conflict assigned to owner** scenario as the demo administrator. On WI-401 choose **More actions → Reassign owner**, select `admin@example.com`, and enter a reason. The card owner and open resolution request move together; Activity history records the handoff. Switch to the developer role to confirm the old assignee no longer has a resolution request, then return to the administrator to submit the simulated resolution. Only the promotion’s selected work items remain reserved until completed or canceled. This demonstration uses local state and performs no GitHub access changes.
