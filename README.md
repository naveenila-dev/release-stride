# <img src="docs/public/branding/release-stride.svg" width="32" height="32" alt=""> ReleaseStride — Self-hosted GitHub Release Management

ReleaseStride is an open-source, self-hosted release management app for GitHub repositories, hosted in your AWS account. Track work items on a pipeline board, promote selected changes through ordered Git branches, and assign merge conflicts to the developer responsible for the work.

Built for teams that manage releases across branches such as `integration → uat → staging → main`, ReleaseStride connects work items, pull requests, and release history in one place. GitHub continues to enforce pull request reviews, branch protection, and required checks.

[Quick start](#run-the-working-local-demo) · [Three-minute demo](docs/demos/release-stride-walkthrough.mp4) · [Demo walkthrough](docs/demo-guide.md) · [AWS deployment guide](docs/aws-deployment.md) · [First release checklist](docs/first-release.md) · [Architecture and workflow](docs/architecture.md) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)

ReleaseStride is developed as MIT open-source software. Current priorities are easier installation, repeatable demo scenarios, reliable release operations, and feedback from the first teams using it. See the [roadmap](ROADMAP.md) for planned work, including additional Git providers and optional managed hosting/support.

## Features

- **First-run checklist:** Administrators can follow provider configuration and a selected pipeline through the first reviewed promotion, with a disposable example and minimal CI workflow.
- **Deployment tracking:** Inspect environment deployment outcomes and workflow runs for the exact current stage commit, with explicit missing evidence and separate Git progress.
- **Integration health:** Administrators and pipeline release managers can inspect GitHub App permissions, repository settings, stage branches and signed webhook processing, then download a redacted support report.
- **GitHub release pipelines:** Configure multiple repositories with 2–8 ordered branch stages and automatically create missing stage branches.
- **Work item tracking:** Create features, bug fixes, and tasks with an owner, reference key, and automatically numbered development branch.
- **Production hotfixes:** Opt-in manager-approved production-baseline work, reviewed final-stage PRs and independently tracked earlier-stage backports.
- **Selected change promotion:** Promote individual work items or groups using Git cherry-picks and GitHub pull requests.
- **Conflict resolution:** Assign promotion conflicts to the affected developer and review the resulting resolution pull request.
- **Pipeline permissions:** Give administrators, pipeline release managers, and developers access appropriate to their responsibilities.
- **Worker recovery:** Release managers can inspect lock ownership, worker progress/status, and CloudWatch log links; cancellation verifies worker termination before releasing the matching lock.
- **GitHub reconciliation:** Track external squash merges and surface closed pull requests, missing branches, and unexpected branch movement.
- **Self-hosted on AWS:** Deploy the React and TypeScript app using AWS CDK, CloudFront, S3, Lambda, DynamoDB, SQS FIFO webhook queues, and on-demand CodeBuild workers.

## How it works

1. Connect a GitHub repository through a GitHub App and configure its stage branches.
2. Create a work item, check out its generated branch, and push your changes. A GitHub push webhook opens the development pull request.
3. Complete the required GitHub reviews and checks, then promote the work into the first stage.
4. Select work items to prepare a pull request into the next stage. Resolve any conflicts, review the pull request, and promote again to advance through the pipeline.

Each stage represents a **Git branch**. Configure application deployment workflows in the connected repository to deploy merged changes to your environments.

Use the [Repository Readiness and Feature Validation Guide](docs/repository-readiness.md) to configure a reusable repository baseline, CI/CD gates, user roles, and acceptance scenarios for the implemented features.

## Run the working local demo

Requires Node.js 26+, npm, and Git.

```bash
git clone https://github.com/naveenila-dev/release-stride.git
cd release-stride
npm ci
npm run dev
```

Open **http://localhost:5173**. The demo starts as an administrator. Use **View as developer** to switch roles. Demo state is in memory. Administrators can load/reset scenarios from the demo controls; restarting the API restores the overview. GitHub and AWS operations are simulated only in this local mode; the AWS Lambda entry point cannot enable demo authentication.

A fresh checkout needs no AWS account, GitHub credentials, or sign-in setup to try the demo. Watch the [three-minute narrated walkthrough](docs/demos/release-stride-walkthrough.mp4), or follow the [demo guide](docs/demo-guide.md) for the scenarios, reset instructions, and video chapters. Resettable scenarios demonstrate selecting two items while holding another back, inseparable squash groups, and a conflict assigned to its developer owner. Conflict resolution is simulated through the existing controls; no real Git commands are needed. The edited screenshot walkthrough uses conversational AI narration and labeled simulations. The [recording notes](docs/demos/README.md) include its transcript, captions, and chapters; the [project site](https://naveenila-dev.github.io/release-stride/#demo) embeds the video and links full-size screenshots.

If another session uses the default ports, stop it in its terminal or choose free ports with `API_PORT=3002 APP_URL=http://localhost:5174 npm run dev`. See [port troubleshooting](docs/demo-guide.md#if-a-port-is-already-in-use).

## What is implemented

| Capability | First version |
| --- | --- |
| Sign-in | Google Workspace / Google and GitHub via Auth.js; verified email admission |
| Roles | Administrator superuser, developer, and pipeline-scoped release manager; enforced by the API |
| Setup | Admin-only organization name/logo branding and grants of admin privileges to existing users |
| Manage Pipeline | Members view their pipelines; admins/release managers add one or many member emails before first login, configure GitHub repository collaborators, and assign release managers |
| Profile | Profile icon menu with View Profile and Sign Out as the final option |
| Multiple pipelines | Repository, GitHub App installation, member emails, 2–8 ordered stages; missing stage branches created from their next stage |
| Activation | Admin or release manager can deactivate/reactivate; inactive pipelines remain readable |
| Work items | Feature, bug fix, or task; reference key, title, owner, automatically numbered Git branch (for example `work/000001`) |
| Development PRs | First push with new commits automatically opens a PR into the first stage; copy branch name from each card |
| Readiness | Promote merges the work item PR into the first stage |
| Promotion | On-demand Git worker cherry-picks selected commits, opens a review PR |
| Conflicts | Detect Git conflicts; admin/release manager sends an in-app resolution request to the affected owner at the target stage |
| Completion | Promote squash merges the current PR, advances selected cards, and opens the following stage PR |
| History | Pipeline events, promotions, conflict requests |
| Deployment tracking | On-demand exact stage-commit environment outcomes, logs and workflow runs; missing evidence remains unknown |

**In Progress is the development column before Integration.** It represents unmerged work item branches, not an extra shared Git branch. Regular work branches start from the first stage (Integration by default); the opt-in hotfix route starts from the final stage and is shown separately in Hotfixes. After GitHub review, Promote squash merges the PR, moves the card into Integration, and prepares its PR into the next stage. Each later Promote moves the card one stage forward and prepares the following PR, stopping at the final configured branch. Release managers control promotions after development. Select multiple cards in a stage to show **Promote selected** and move them together. The card checkbox is on the left and its caret menu offers promotion, GitHub PR review, and development-stage discard. Discard closes open PRs into the first stage, retains the branch and history, and refuses merged work.

**Release managers and administrators can create work on behalf of pipeline members.** Choose the work item owner in the creation form; members awaiting their first sign-in can also be selected. Developers create their own work by default. The selected member owns development actions and conflict requests, while activity records who created the branch. Copy the branch name from its card to share it through your company’s communication channels.

**Pipeline setup creates missing stage branches automatically.** For `integration → uat → staging → main`, it creates `staging` from `main`, `uat` from `staging`, then `integration` from `uat`. Existing branches keep their current heads. The final branch (for example `main`) must exist as the base. Use **Find App installation** with owner/repository to fill the installation ID, or enter it manually. If access is missing, choose **Need to install or configure repository access?** in New pipeline or the first-run checklist to find the configured repository App’s installation page. Review the owner and selected repositories in GitHub, obtain organization approval if needed, then return and retry **Find App installation**. These administrator-only helpers read App identity/access; repository approval remains in GitHub and demo results are simulated. Setup errors explain how to repair repository App credentials, installation selection, permissions and failed branch reads. Repository identity and complete squash-only settings are verified before creating branches. If setup partially fails, existing and newly created branches are retained so you can retry.

Before choosing **Create pipeline**, use **Check repository and stages** to verify read access and squash-only settings and preview which stage branches would be kept or created from their next stage. The check makes no changes. Creation reruns the checks against GitHub. Demo and preview show a labeled example branch plan.

**A stage represents a Git branch.** The board records Git promotion; **Check deployments** separately shows recorded environment outcomes for the exact current stage commit. Configure deployment and environment approval workflows in each connected repository. A merged PR does not by itself mean an environment was deployed successfully.

New branches use an app-wide sequence: `work/000001`, `work/000002`, and so on. Reference keys remain independent and may repeat. DynamoDB allocates numbers atomically across pipelines, including pipelines sharing a repository. Failed attempts can leave gaps; numbers are never reused and expand beyond six digits when needed. Existing branch names are preserved.

## Stack

- **React + TypeScript + Vite** for the pipeline board.
- **Node.js / TypeScript on AWS Lambda**, behind API Gateway HTTP API.
- **DynamoDB on demand** for pipeline state, optimistic concurrency, and promotion locks.
- **S3 + CloudFront** for a private-origin frontend and same-origin API.
- **Auth.js** for Google and GitHub OAuth, with encrypted session cookies.
- **GitHub App + Octokit** for repository access, separate from user sign-in.
- **CodeBuild** for short-lived Git workers with Git installed; no always-running compute.
- **AWS CDK** for repeatable infrastructure and Secrets Manager for credentials.

This fits a small personal-account deployment without an always-on database, container service, load balancer, or NAT gateway. Storage, Secrets Manager, backups, logs, requests, and builds can still incur charges.

## Install ReleaseStride in your AWS account

To install ReleaseStride for your team, use the [AWS deployment guide](docs/aws-deployment.md). The default stack is **`ReleaseStride`** and its configuration secret is **`release-stride/config`**. Use your existing AWS profile for the intended account: replace `your-existing-profile` below with its local name. The profile name is independent of the installation's branding. The examples use **`ap-southeast-2`**; choose your deployment region.

Use the guided installer after cloning and installing dependencies (Node.js 26+, npm 11+, Git 2+, AWS CLI v2):

```bash
npm ci
export AWS_PROFILE=your-existing-profile
export AWS_REGION=ap-southeast-2
npm run install:aws -- --admin-email you@company.com
npm run install:aws -- --apply --admin-email you@company.com
```

The first command checks prerequisites, account/region, configuration, bootstrap state, and callback origins without changing AWS resources. Review its target before using `--apply`, which checks and builds the app, creates missing configuration, bootstraps CDK, and deploys. Existing configuration is preserved on retries. Deployment creates chargeable AWS resources; cleanup retains data and configuration. See the [guided installation](docs/aws-deployment.md#guided-installation-recommended) for permissions, costs, cleanup, and manual alternatives.

After deployment, follow steps 5–8 of the guide to configure sign-in and GitHub repository access using the printed callback URLs. Open **First-run checklist** as administrator and follow the [first release walkthrough](docs/first-release.md), including its disposable example repository and minimal CI workflow. The checklist reads configuration and stored progress; provider registration and webhook delivery still require manual verification.

For a new repository GitHub App, run `npm run register:github -- --organization YOUR_ORG` to preview the target and permissions, then add `--apply` to review creation in GitHub and store the generated credentials directly in Secrets Manager. Omit `--organization` for personal repositories. The helper preserves sign-in configuration and refuses to replace existing App credentials. Installing the App on selected repositories and verifying webhooks remain manual. See [guided GitHub App registration](docs/aws-deployment.md#guided-github-app-registration) for AWS permissions, local-browser requirements and recovery.

The checklist also shows per-provider sign-in credential diagnostics, callback-origin checks, and recovery guidance for verified-email admission. Incomplete providers are omitted from sign-in; one complete provider is sufficient. These read-only checks do not validate credentials with Google or GitHub. See [setup diagnostics and lockout recovery](docs/aws-deployment.md#8-prepare-a-repository-and-create-a-pipeline).

## Development and checks

```bash
npm run check
```

This runs type checking, application and deployment-script tests, production builds, and offline template validation for the standard installation and four named environments. Every pull request runs the same checks without AWS credentials or deployment secrets. Offline synthesis uses a dummy account and ignores inherited AWS access. See [Contributing](CONTRIBUTING.md#verify-the-change) for individual commands; live deployment and provider verification remain separate.

Tests cover pipeline-scoped delegation, admin grants, branding access, concurrent branch numbering, development discard, authorization, origin validation, deactivation, work item readiness, promotion grouping, owner conflict assignment, and actual Git cherry-pick isolation/conflicts in temporary repositories. Local HTTP checks can verify the demo API. Live OAuth and AWS/GitHub integration require your provider registrations and deployment.

For real AWS-backed local development, copy `.env.example` to `.env`, set `DEMO_MODE=false`, supply deployed resource names, and register the localhost OAuth callbacks separately. Set `appUrl` only for the deployed site; local requests use `APP_URL` from `.env`.

Maintainers developing and releasing ReleaseStride itself across `dev → qa → stage → main` can use the [four-environment development and release guide](docs/aws-environments.md). It covers separate AWS installations, GitHub Actions, and staging/production approvals for this repository.

Versioned source releases use the [release checklist](docs/releases.md), including supported runtimes, compatibility/upgrade notes and a tag workflow that prepares a draft after clean-checkout checks. Publication and live installation verification remain manual.

## First-version boundaries

An optional [browser preview runtime](docs/preview.md) serves the built UI with
separate, expiring simulation state for each visitor. Build, then run
`npm run preview` to evaluate it locally. It uses no live integrations and has
not been published as a shared service.

- GitHub.com is the repository provider. Issue keys are entered manually; Jira/GitHub Issues synchronization is not included.
- Repository settings must allow **squash merging only**. Configure branch protection, reviews, and required CI checks in GitHub. Promote merges PRs through the GitHub API after those rules are satisfied.
- Work items promoted together share a squash commit and must continue together in later stages. The board labels promotion groups with their reference keys and selects or deselects the whole group when you toggle any member. Card promotion actions also include the whole group. Active promotion PRs are grouped before they merge. Search hides cards without removing them from the selection; the selection summary lists all selected keys and the number hidden by search. Declared work-item dependencies are enforced and ordered as described below. Semantic dependency detection is not included.
- Independent promotions can prepare and review PRs into the same destination stage at the same time. Each promotion reserves only its selected work items until completion or cancellation. Actual merges are coordinated per repository branch, including pipelines sharing a repository. A stale PR is updated against the latest target and must pass fresh checks and any required reviews before retrying Promote. This personal-account deployment runs one CodeBuild preparation worker at a time across pipelines; waiting for PR review does not occupy that worker.
- Conflicts create in-app requests. Email, Slack, and GitHub notification delivery are not included.
- PR creation uses signed GitHub push webhooks. Each Promote action merges the current PR and queues the following stage PR automatically. GitHub can block merges pending required reviews, checks, or conflict resolution; resolve the blocker and retry Promote. Live signed events are queued for ordered processing and automatic retries. Managers can inspect and retry failed processing receipts in integration health; GitHub delivery failures still need redelivery. See [durable webhook recovery](docs/aws-deployment.md#durable-webhook-processing-and-recovery).
- Pipeline stages are fixed after creation. The Manage members tab allows admins/release managers to manage membership and release-manager assignments. Saved pipeline member emails grant sign-in access before the first login; Google/GitHub must verify the matching email. Setup lets administrators manage account access and saved admin grants. Administrators and release managers can reassign open work from the card menu, including its open conflict requests. Automatic invitation emails and pipeline deletion are not included.
- Installation needs one bootstrap administrator (`--admin-email`). Administrators automatically have release-manager access to every pipeline, including new pipelines. Additional release managers are scoped to each pipeline and can be any existing member. Setup remains restricted to administrators.
- Git workers have a 15-minute limit. Large repositories may need longer builds or a Fargate worker.
- The board loads pipeline history into memory; add paginated history endpoints before large-scale use.
- JWT sessions expire after eight hours. Administrators can revoke all sessions for an email or disable its account, with saved state checked on authenticated requests. Configuration changes still use the config cache interval. Individual browser-session management is not included. Google and GitHub identities remain separate owner IDs, so developers should use the same provider throughout a work item's lifecycle.

See [architecture and workflow](docs/architecture.md), [AWS setup and recovery](docs/aws-deployment.md), and [validation notes](docs/validation.md).

For failed branch creation, discard retains any existing remote PRs because the branch may belong to another change. The app checks all matching PR pages for merged work before discarding.

## Account access and session revocation

Failed sign-ins that return to the app offer public recovery guidance for access,
callback, configuration and expired-request errors, with a fresh sign-in retry.
An installation with no complete OAuth credential pair shows setup guidance.
The page describes possible causes without revealing account state; see
[first sign-in recovery](docs/first-release.md#1-configure-providers) for operator
checks and limits.

Open **Organization setup → App accounts and administrators** as an administrator. For an account that has signed in, review and confirm **Disable account**, **Enable account**, **Revoke sessions**, or **Remove administrator role**. Changes use the saved account version; cancel and review again if another update made it stale. Disabled accounts cannot receive a new administrator grant until enabled.

Disabling blocks that email even if pipeline membership, an allowlist or the configured Google domain normally admits it. Revoking sessions invalidates existing sessions across Google and GitHub for the same email. Removing the administrator role removes its saved organization grant and invalidates existing sessions. Every successful access action advances the saved session generation. Re-enabling permits a fresh sign-in through an existing admission route; old sessions remain invalid. Ordinary profile updates preserve access state and cannot restore a revoked grant. The UI returns to sign-in after a 401 and refreshes effective identity with its normal polling.

Configured `adminEmails` are protected recovery administrators. They cannot be disabled or demoted in the app. An installation operator can change that list in Secrets Manager while retaining another verified recovery administrator; configuration changes can take up to 60 seconds to refresh. Adding a disabled email to this recovery list intentionally restores its recovery access. Clear its disabled flag with **Enable account** before later removing it from recovery configuration. Self-disable and self-demotion require another administrator. Revoking your own sessions requires signing in again.

Account controls retain saved memberships, pipeline release-manager assignments, work ownership, GitHub collaborators and pending repository invitations. Re-enabling restores those saved roles; a demoted administrator can still be an explicitly assigned pipeline release manager. For offboarding, disable every admitted email alias for the person, reassign their open work using the card menu, review memberships, and revoke repository/provider access with the relevant administrators. Repository access can be shared across pipelines. Removing one pipeline membership alone does not remove other admission routes. Accounts awaiting their first sign-in require removing their invitations/admission configuration; the account controls do not create disabled placeholder accounts.

Requests already authorized can finish. Account controls do not cancel Git workers, undo merges, clear other tabs' displayed data retroactively, or revoke Google/GitHub credentials. The local demo bypasses OAuth sessions: disabling is demonstrated, but session revocation requires live sign-in verification. Use **Return to demo administrator** if a role switch reaches a disabled demo account; restart the local API or reset a scenario to restore demo state.

Deploy the API and frontend together. No schema migration or new AWS/GitHub permissions are required. Existing records and JWTs without a session generation use zero until their first access change. Older APIs ignore these controls; do not roll back to one without arranging equivalent access enforcement.

## Work ownership handoff

As an administrator or pipeline release manager, choose **More actions → Reassign owner** on an open work card. Review the current owner, select another enabled pipeline member, and enter a reason. Invited members who have not signed in can receive work; ensure they can sign in with the saved verified email and have the needed repository access. A disabled former owner can be replaced. Work in its final Git stage, discarded work and branches still being created cannot be reassigned.

The transfer updates the owner and every open conflict request for that item together, and records the previous/new emails, actor and reason in Activity history. Resolved requests keep their historical assignee. Branches, PRs, dependencies, squash groups and stage progress are retained. During a conflict or PR review, the selected work items remain reserved and the new assignee can continue the handoff. Queued/running workers, failed workers and unknown reservations affecting that item must finish or be inspected in Worker recovery first. Other work at the same stage remains independent. Reassignment does not complete a promotion or establish deployment success.

Close and reopen the form if the work version changes. Concurrent item/request/promotion changes, membership changes, account disabling or lock replacement cancel the entire transfer without partially changing ownership. The API checks the saved pipeline and recipient account in the same transaction as the transfer. No schema migration or additional GitHub/AWS permissions are required; deploy API and frontend together.

Ownership is separate from access: the transfer does not remove the former owner's membership, release-manager role or GitHub access, and it does not grant the new owner repository permissions. Use Manage members for repository access and Organization setup for account revocation. Review other pipelines sharing the repository before revoking GitHub access. Bulk offboarding remains planned.

## Production hotfix workflow

Open **Hotfixes** in a pipeline. Administrators and release managers can approve a direct-to-final-stage incident route with a recorded policy reason; it starts disabled. Create a hotfix with an owner and incident reason to branch from the saved production baseline. A push opens its production PR, with **Prepare production PR** as a fallback. Complete GitHub reviews/checks, review the destination and choose **Merge hotfix**. Repository deployment gates and approval requirements remain authoritative.

Production merge records only the final Git stage. Prepare an independent reviewed backport into each earlier stage, then use **Promotions → Merge backport**. The existing CodeBuild worker applies only the production hotfix commit at the destination; conflicts, reservations, worker recovery and cancellation use the normal machinery. The Hotfixes view retains per-stage PR/SHA evidence separately from the immutable production commit. It never infers earlier-stage acceptance or deployment success from a production merge. Ordinary work and dependencies continue to require destination-specific evidence.

Deploy all runtime bundles together before enabling the route. No infrastructure, IAM, secret or schema migration is needed, but downgrading to code without hotfix-aware handling is unsupported once hotfix records exist. See [workflow, recovery, compatibility and unverified live checks](docs/hotfixes.md). Demo operations are simulated; mocked provider tests and local real-Git tests do not verify live AWS/GitHub behavior.

## Retry failed work-branch creation

When a work item shows `failed` before its first merge, its owner or a release manager can choose **More actions → Retry branch creation**. After repairing integration access, review the branch name and retry. The same card, branch number, owner and dependencies are retained. The branch is created from the current first-stage head, so its baseline can differ from the original attempt.

The API verifies repository identity/access, the first-stage baseline, that the work branch is absent, and that no PR history uses that branch. Existing branches are never adopted, reset or deleted: a timeout may have hidden successful creation, or a collision may belong to unrelated work. Existing PR history also requires operator inspection. Creation uses a create-only GitHub request; a concurrent branch creation fails safely. Saved versions and the development-stage operation lock protect concurrent retries and configuration changes. Work reserved by a promotion cannot be retried.

After an uncertain create response, refresh before retrying. A retry that attempts creation records its actor and outcome in Activity history. Items still `creating`, orphaned operation locks, and branches already present require [operator investigation](docs/aws-deployment.md#failed-work-branch-recovery); age alone is not evidence that an operation stopped. This action does not merge work or bypass reviews/checks. Local demo recovery is simulated; mocked tests do not establish live GitHub/AWS behavior.

## Work item dependencies

Choose **Required work items** when creating a work item, or **More actions → Edit dependencies** on an In Progress card. Owners and release managers can edit up to 20 direct prerequisites from the same pipeline before the first development merge. Existing records without dependencies remain independent. Missing, failed or discarded references, self-dependencies, duplicate IDs and dependency cycles are rejected. Dependency edits use saved versions and the development-stage lock; close and reopen a stale form before retrying.

Each declared prerequisite must have recorded merged Git progress at or beyond the destination, or be selected with the dependent item from the immediately preceding column. The board shows prerequisite keys and destination blockers. Selecting a dependent item includes its eligible transitive prerequisites and their complete squash/PR groups, including cards hidden by search. Items owned by another developer require a release manager to promote them together. Deselecting a prerequisite also deselects dependents that require it; other prerequisites can remain selected. Promotions still support at most 20 items, so advance prerequisites separately when necessary.

The API and Git worker order prerequisites before dependents and keep each shared squash commit indivisible. Conflicting ordering between shared groups blocks preparation for review. GitHub reviews and checks remain required for each development PR and the resulting promotion PR. Successful development merges are saved individually; if a later merge or preparation of the following stage is blocked, those cards remain ready and a release manager can resume with the required items.

Dependencies describe declared Git prerequisites, not semantic correctness or deployed application compatibility. Declare them before merging; editing is frozen after the first merge. If a prerequisite is discarded before merging, edit its dependents to remove or replace the reference. Reviews must verify manually resolved code and undeclared dependencies. Direct merges made outside ReleaseStride are still reconciled as observed Git history; these app checks cannot prevent external merges or repair already merged changes.

Deploy the API, frontend and worker together. No data migration or additional GitHub/AWS permissions are needed; stored dependency IDs are additive and scoped to the pipeline. Older application versions do not enforce them, so do not mix versions or roll back enforcement without reviewing dependent releases.

## Develop from VS Code or Cursor

Create a work item, then use **Copy** beside its branch name. In your local repository:

```bash
git fetch origin
git switch --track origin/work/000001
# Make changes, stage them, and commit in your editor.
git push
```

Replace `work/000001` with the copied name. Once the GitHub App push webhook is configured, the first push with new commits opens a pull request into the pipeline's first stage. A local commit alone cannot trigger GitHub. Branch creation without new commits does not create a PR. Later pushes update the same PR; closed PRs are left closed. Use **View Pull Request** on the card to review it, then **Promote to next stage** (or select cards and **Promote selected**) to merge and move the work into the first stage. The app discovers the matching PR automatically and opens a promotion PR against the following branch using only the selected commits. Continue promoting one stage at a time until production. Already merged PRs can also be promoted safely. Existing ready cards without a promotion PR first prepare that PR; once it is ready, Promote merges it and advances the cards. Local demo mode does not contact GitHub.

Enable the webhook and set `githubWebhookSecret` as described in the [GitHub App setup](docs/aws-deployment.md#7-configure-the-github-app-for-repositories).


Open the **Manage members** tab to see existing app members and GitHub repository collaborators in one full-width table. When a pipeline is created, this tab opens automatically. Repository collaborators (including people with access through organization teams) are loaded automatically and checked every minute while the tab is open. **Sync GitHub** refreshes the list on demand. Accepted GitHub invitations appear on a subsequent sync; pending invitations are not app memberships. Discovery requires repository **Metadata: Read-only**, which is included automatically for GitHub Apps.

For each collaborator, the app calls `GET /users/{username}` with GitHub API version `2026-03-10` to obtain their profile name and public email. Public profile details may be cached for five minutes to reduce GitHub API usage; repository access is rechecked on every sync. GitHub can return `email: null`; enter the person's sign-in email directly in the table in that case. Edit a prefilled public email if they use a different verified email to sign in. Select **Member**, review pending additions, then **Save**. A linked GitHub username appears only once across the existing and pending lists. Discovering a collaborator never grants app access or a release-manager role; these require explicit selection and saving. Administrators and release managers can sync the repository directory. A failed sync retains the last successful list, and a failed profile lookup still shows the collaborator with a manually editable email.

Saved email addresses grant sign-in access before the first login; Google or GitHub must verify the matching email. Existing email cells can also be edited: saving moves membership, GitHub username links, and release-manager assignments to the new address. Existing work item ownership remains with the original email. Duplicate or invalid sign-in emails are rejected before saving.

Below the table, **Add new members** accepts an email or GitHub username. Both use the same review and pending-addition flow. **Add multiple email addresses** also accepts commas, semicolons, whitespace, or new lines. Share the app URL manually; the app does not send invitation email. A GitHub username is optional for app sign-in. Saving a username grants or checks repository write access and may send a GitHub invitation; members must accept invitations before accessing the repository. Existing write/admin permissions are preserved. This requires repository **Administration: Read and write**, approved on the app installation ([GitHub collaborator API](https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator)). If GitHub rejects access, membership is not saved; invitations already sent are retained so saving can be retried. Removing pipeline membership does not revoke repository access, which may be shared with other pipelines. Demo mode simulates invitations and includes example repository collaborators.


The **+** button in the **In Progress** column creates a new work item using the same form as **New work item**. It is disabled while the pipeline is inactive or an action is running.


### Promotion readiness

Use **Check promotion readiness** in a development card's actions or **Check readiness** in Promotions to inspect the PR without merging it. The panel shows GitHub's review decision, conflicts and merge state, individual checks with result links, and the next action to take. It identifies the exact head commit and snapshot time; **Refresh readiness** reads the latest state. Pipeline members can view diagnostics; promotion permissions remain unchanged.

GitHub's merge rules remain authoritative. Optional checks are included and are not treated as required by ReleaseStride. Missing checks, unknown mergeability, and additional requirements such as unresolved conversations are explained with guidance to inspect the PR merge box. A snapshot does not guarantee a merge; GitHub checks rules again when Promote runs. Diagnostics read up to 500 checks and explicitly warn if more remain. No PR is created by checking readiness. Demo mode returns clearly labeled simulated results.

The GitHub App needs **Checks: Read-only** and **Commit statuses: Read-only**, alongside existing Pull requests access. Approve updated permissions on existing installations. Failures show a retryable permissions diagnostic without upstream credential details. Review and merge states come from [GitHub's pull request API](https://docs.github.com/en/graphql/reference/pulls).

## Deployment tracking

Open **Pipeline details → Check deployments** as any pipeline member. Select a stage and use **Refresh deployments** to inspect its current branch commit, environment deployment outcomes (deploying, deployed, deployment failed, inactive, or unknown), environment/log links, and exact-commit workflow runs. The board's final-stage count records Git progress only.

The view reads GitHub on demand and rechecks the branch head before returning a snapshot. It shows the latest inspected deployment attempt per environment for that exact commit, so an earlier success cannot mask a failed retry. All environments reported for that commit are shown without assuming a stage-to-environment mapping. Workflow success alone never establishes deployment success. No evidence, missing statuses, and permission failures remain explicitly unknown. A deployment record reports an outcome for that commit; it does not verify the version currently serving traffic or account for subsequent rollbacks. The view does not retain deployment history in ReleaseStride.

Grant the GitHub App **Deployments: Read-only** and **Actions: Read-only**, then approve both on existing installations. Your delivery system must report [GitHub deployments and statuses](https://docs.github.com/en/rest/deployments/deployments); workflows without deployment records show only workflow results. [Workflow runs](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository) are filtered by branch and commit. Reads inspect up to 10 recent deployment attempts and 20 workflow runs; larger results are labeled partial. Use GitHub for full history. Local demo outcomes are labeled simulated and make no GitHub requests.

## GitHub reconciliation and drift alerts

Integration health also inspects up to 20 recent GitHub App delivery summaries,
matching the pipeline installation and verified repository. It reports the latest
matching HTTP outcome with recovery guidance. HTTP acceptance and recorded signed
processing remain separate evidence; missing matches are unknown. A 202 response
means queued acceptance. Processing retries are automatic; events GitHub could not
deliver still need redelivery. See [delivery diagnostics and limits](docs/aws-deployment.md#integration-health-and-diagnostic-reports).

Open **Pipeline details → Check GitHub integration** as administrator or pipeline release manager for read-only checks of installation access, approved permissions, event subscriptions, webhook callback/JSON/SSL settings, squash-only settings and configured stage branches. The webhook callback is compared with configured `appUrl`; Active and successful delivery still require verification. The panel shows the latest recorded matching signed event separately from the reconciliation snapshot and explains failed or unconfirmed processing. **Download redacted report** exports check results and timestamps without repository names, branch names, people, installation IDs, URLs, event payloads or credentials. Demo results are labeled simulated. See [integration health and recovery](docs/aws-deployment.md#integration-health-and-diagnostic-reports).

Each stage has a protection result, numbered in board order, plus separate results for **approving reviews**, **required status checks**, **code-owner approvals**, **stale-review dismissal**, **latest-push approval**, **required conversation resolution**, and **required workflows**. Review counts, status checks, code-owner approvals and both review freshness settings, along with required conversation resolution, use [classic branch protection](https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection) and [active branch rules](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch), including applicable organization rules. Required workflows use active branch rules. A pass means the relevant source reported a requirement, and the approval count displays the largest count observed. A warning means all sources for that requirement were inspected and showed no such requirement. Denied reads, ambiguous protection 404s, malformed evidence and partial rules pages leave unobserved requirements unknown.

Stale-review dismissal reports whether new reviewable commits dismiss earlier approving reviews. Latest-push approval reports whether someone other than the pusher must approve the most recent reviewable push. These are separate settings: a repository can require either or both. A stale-review dismissal setting does not establish a positive approving-review count, and neither result proves a current PR is approved. Missing or malformed flags remain unknown. Review the separate approving-review result and the PR merge box before promoting.

Required conversation resolution reports whether GitHub requires code review conversations to be resolved before a pull request can merge into that stage. A missing or malformed setting leaves the result unknown unless the other source reports a requirement. Inspect the pull request in GitHub for the current state of its conversations.

Use the target branch’s CODEOWNERS file to see which changes need code-owner approval. Inspect applicable rulesets and workflow results in GitHub before promoting. Review bypass permissions and other merge rules in GitHub and keep the App out of bypass lists. Refresh after changes. Reads inspect at most 100 active rules per stage with a four-second timeout per request and use the existing Administration and Metadata permissions. Demo requirements are explicitly unverified, and automated tests mock GitHub. A limited live browser check confirmed unprotected-branch warnings and unknown review freshness results; positive requirements and enforcement remain unverified.

The integration panel also shows **Durable webhook deliveries**: the latest 20 receipts that began processing, their attempts, and a version-checked **Retry failed delivery** action. Automatic queue retries stop after five receives and move unresolved messages to a retained dead-letter queue. Queues retain messages for 14 days; receipts expire after about 30 days. The local demo labels queue recovery unavailable. Retry does not bypass PR reviews, merge checks or promotion locks. Queue arrival order is preserved per pipeline until dead-lettering; manual retries and redrive occur later, so processing always rereads live GitHub state. See [configuration, rollout and recovery](docs/aws-deployment.md#durable-webhook-processing-and-recovery).

Signed **Push**, **Pull request**, and **Branch or tag deletion** webhooks reconcile active pipelines against live GitHub state. Squash merges made directly in GitHub advance development cards or complete the matching promotion and release its lock. Reconciliation verifies repository, PR branches, single-parent squash commits, and continued presence on the target stage before updating cards. It does not queue another stage automatically; select the ready cards and Promote to continue.

The board shows alerts for closed unmerged PRs, missing stage/work/promotion branches, unverifiable merges, and unexpected stage movement. Forward movement is expected only when every new commit is a verified, tracked squash merge. Force pushes and unrelated commits require review. Deleted source branches after a verified merge are normal. Restoring a branch or reopening a PR clears its alert on the next reconciliation; movement alerts remain until a release manager acknowledges them. Acknowledgement records who reviewed the movement and does not repair Git history.

Release managers can choose **Reconcile GitHub** to recover from missed webhook deliveries, including PRs opened externally. New pipelines capture stage heads at creation. Existing pipelines establish their baseline on their first successful reconciliation; a stage push webhook can also supply its previous SHA. Read failures leave the previous check visible and do not turn permission errors or outages into deletion alerts. Concurrent changes fail safely; refresh and retry reconciliation or redeliver the webhook. There is no scheduled polling or email notification; alerts appear on the board. Inactive pipelines require manual reconciliation or reactivation.
