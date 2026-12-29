# Repository Readiness and Feature Validation Guide

Use this guide to configure a repository for ReleaseStride and verify its implemented features before adopting the same pipeline elsewhere. It provides a reusable baseline, test scenarios, and a record of the evidence needed to accept the setup.

Start with invented data in disposable repositories. Repository creation, GitHub Actions, deployments, and AWS recovery exercises use real services and may incur charges. This document is a configuration and acceptance plan; its checkboxes do not record completed verification.

## 1. Choose the validation scope

| Layer | What it verifies | Starting point |
| --- | --- | --- |
| Local demo | Simulated UI, role switching, selection, groups, and conflict handoff | [Demo guide](demo-guide.md) |
| ReleaseStride source checks | Types, domain/API behavior, real-Git operations, deployment scripts, builds, and offline infrastructure templates | [Contributor checks](../CONTRIBUTING.md#verify-the-change) |
| Live connected repository | Real sign-in, GitHub rules, webhooks, workers, promotions, deployment evidence, and recovery | This guide and the [first release walkthrough](first-release.md) |

Passing one layer does not establish that another passed. Use the live layer for acceptance of an actual installation. Record failures and untested scenarios explicitly.

One AWS installation can manage several repository pipelines. Four separate installations are useful when developing ReleaseStride itself; they are not required merely to test a connected repository. See [section 10](#10-developing-releasestride-itself) for that separate setup.

## 2. Gather the prerequisites

- [ ] A live ReleaseStride installation configured using the [AWS deployment guide](aws-deployment.md), with API, webhook processor, frontend, and worker deployed together.
- [ ] One primary disposable GitHub repository, such as `release-stride-validation`.
- [ ] A second disposable repository and pipeline for access-isolation tests.
- [ ] An administrator, a pipeline release manager, and two developers using distinct verified accounts. Include a nonmember account for denial tests.
- [ ] Independent reviewers who can approve the relevant PRs; the author cannot supply their own required approval.
- [ ] Separate browser profiles for each identity, plus GitHub repository access for people who will clone, push, review, or resolve conflicts.
- [ ] Node.js 26+, npm, and Git for the bundled example; AWS CLI v2 and operator access for installation/recovery work.
- [ ] Access to GitHub repository/App settings and the installation's AWS logs, CodeBuild, queues, and alarms.
- [ ] A GitHub plan and repository visibility that support the selected branch protections and environment approvals.

Keep a configured recovery administrator available throughout account-access tests. App sign-in uses Google/GitHub OAuth registrations; repository operations use a separate GitHub App registration. Google and GitHub identities remain separate work-owner IDs, so use the same provider throughout a developer's work-item lifecycle.

GitHub's current feature availability is described in [protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) and [deployment environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments). Required environment reviewers on private/internal repositories require Enterprise under the documented availability. Resolve unsupported gates before relying on this configuration.

## 3. Initialize the repository and stage layout

Use this default branch order:

```text
Work branches → integration → uat → staging → main
```

The board's **In Progress** column represents work branches; it is not another shared stage branch. ReleaseStride supports 2–8 ordered stages. Stage configuration is fixed after pipeline creation.

| Stage branch | Suggested deployment environment | Suggested deployment gate |
| --- | --- | --- |
| `integration` | `development` | Automatic after merged-commit checks |
| `uat` | `qa` | Automatic after merged-commit checks; record QA evidence |
| `staging` | `staging` | QA reviewer approval |
| `main` | `production` | Staging validation and release approval |

This mapping is your delivery-workflow configuration. ReleaseStride does not infer a branch-to-environment mapping or automatically certify upstream acceptance.

1. Copy the entire [first-release example](../examples/first-release), including `.github`, into a new directory. Follow its [initialization instructions](first-release.md#2-prepare-the-disposable-example).
2. Run `npm test`, initialize `main`, and push it to an empty GitHub repository.
3. Add the CI and delivery workflows described below to the baseline before creating the remaining stages. The example contains tests only; it needs an application/deployment target and delivery workflow to test actual deployment tracking.
4. Enable squash merging and disable merge commits/rebase merging before pipeline setup.
5. Install the repository GitHub App, then use **New pipeline → Find App installation → Check repository and stages**.
6. Review the branch plan and choose **Create pipeline**. For missing branches, creation proceeds `staging` from `main`, `uat` from `staging`, and `integration` from `uat`. Existing heads are preserved. The final branch must already exist.
7. Apply the protections below to every created stage before promoting work. Verify all stages contain the required workflows.

The preflight check creates no branches and does not prove write permissions, effective protections, or webhook delivery. Creation rechecks GitHub. If creation partially fails, repair the cause and retry; already created branches remain.

## 4. Protect every stage branch

- [ ] Require a pull request and at least one independent approving review.
- [ ] Require the repository's CI check on every stage, after the check has run and is selectable in GitHub.
- [ ] Require conversation resolution.
- [ ] Block direct pushes, force pushes, and deletion of stage branches.
- [ ] Apply the intended rules to administrators and keep the GitHub App outside bypass lists.
- [ ] Configure stale-review dismissal and approval of the most recent reviewable push according to team policy; test both requirements independently.
- [ ] If requiring code-owner review, add `CODEOWNERS` on target branches and confirm it covers the test files.
- [ ] Inspect applicable organization/repository rulesets and any required workflows as well as classic protection.

The bundled example's required job is **Example tests**. ReleaseStride's own source workflows use **Checks**. Other repositories should require their actual stable CI job names. Avoid introducing ambiguous check names when adapting the baseline.

Use **Pipeline details → Check GitHub integration** to inspect observed requirements. Unknown or incomplete diagnostics require review in GitHub; a passing diagnostic is not approval to merge. Test enforcement with a missing review, a failed check, and a new push after approval.

## 5. Configure repository integration and sign-in

Configure the GitHub App using the [registration and permissions guide](aws-deployment.md#manual-github-app-registration).

| Repository permission | Level | Purpose |
| --- | --- | --- |
| Contents | Read/write | Branches and Git operations |
| Pull requests | Read/write | Development and promotion PRs |
| Administration | Read/write | Collaborator invitations and repository diagnostics |
| Checks | Read | Readiness diagnostics |
| Commit statuses | Read | Readiness diagnostics |
| Metadata | Read | Repository identity; automatically included |
| Deployments | Read | Deployment tracking |
| Actions | Read | Workflow-run tracking |
| Workflows | Read/write, only if needed | Promoting changes to `.github/workflows` |

Approve updated permissions on existing installations. Install the App only on the intended repositories. App ID, installation ID, and OAuth client ID are different identifiers.

- [ ] Enable signed webhooks at `https://YOUR_RELEASESTRIDE_HOST/api/webhooks/github`, with SSL verification enabled.
- [ ] Subscribe to **Push**, **Pull request**, and **Branch or tag deletion**.
- [ ] Keep App credentials and the matching webhook secret in the installation's Secrets Manager configuration.
- [ ] Configure at least one complete sign-in provider and register its exact callback URLs.
- [ ] Verify fresh sign-in with admitted, verified member emails. Test each provider if both are enabled.
- [ ] Add pipeline members and release-manager assignments; verify repository collaborator access separately. Saved member emails grant admission before first login, but no invitation email is sent.

After a work-item push, inspect GitHub Recent deliveries for HTTP **202**, then ReleaseStride's durable delivery history for **processed**, then the development PR. These are separate observations: 202 establishes queue acceptance, while the receipt records processor completion. Initial branch creation without new commits does not open a development PR.

## 6. Build the reusable CI/CD baseline

| Trigger | Required behavior | Evidence to retain |
| --- | --- | --- |
| PR into any stage | Install dependencies, run applicable static checks/tests, and build | PR head SHA, check results, review |
| Push after stage merge | Validate the merged commit before deployment | Stage SHA and check run |
| Deployment job | Select the mapped environment, honor approval rules, and deploy that exact SHA | Environment approval, deployment record, logs |
| Deployment verification | Run smoke tests against the deployed application and report the outcome | Tested version, smoke-test results, deployment status |

For the bundled example, start with [Example CI](../examples/first-release/.github/workflows/ci.yml). For ReleaseStride source, reuse the existing workflows described in section 10. Adapt commands and runtime versions for other application stacks.

- [ ] Run PR validation for every stage and keep it free of deployment credentials/environment access.
- [ ] Ensure failed or running required checks prevent promotion.
- [ ] Separate deployment from PR validation and grant deployment access only to its job. Prefer environment-scoped OIDC roles when deploying to AWS.
- [ ] Restrict each deployment environment to its corresponding branch and configure the intended reviewers.
- [ ] Serialize deployments per environment and reject obsolete approved runs before deploying.
- [ ] Report GitHub deployment records and statuses for the exact deployed SHA, with environment/log URLs.
- [ ] Include smoke-test failure in the final deployment outcome, including when the upload itself succeeded.
- [ ] Exercise success, failure, pending/inactive, no-evidence, and failed-retry cases.

ReleaseStride reads deployment evidence on demand. A successful workflow or merged stage PR alone does not establish deployment success. A prior success must not mask a later failed attempt for the same SHA. Recorded deployment outcomes also do not establish which version currently serves traffic after a later rollback. See [deployment tracking](../README.md#deployment-tracking).

## 7. Prepare repeatable work-item fixtures

Create fresh items for each scenario so earlier merges do not invalidate later expectations. Complete or safely cancel the current promotion before starting another: a pipeline allows one active promotion, and the standard worker configuration runs one build at a time across pipelines. Development promotion automatically prepares the next-stage PR, so account for that active promotion when preparing grouped scenarios.

| Fixture | Code shape | Purpose |
| --- | --- | --- |
| `VAL-A`, `VAL-B`, `VAL-C` | Independent files/functions with independent tests | Promote A/B while holding C back; inspect downstream code |
| `VAL-G1`, `VAL-G2` | Changes promoted together | Shared squash commit and indivisible later selection |
| `VAL-BASE`, `VAL-DEP` | Explicit prerequisite declared before the first development merge | Dependency selection, ordering, and destination blockers |
| `VAL-CONFLICT` | Work change and competing destination edit to the same line | Owner resolution and manager review |
| `VAL-DISCARD` | Unmerged development change | Safe discard with retained branch/history |
| `VAL-ACCESS` | Open work with a conflict request when needed | Ownership transfer and access lifecycle |
| `VAL-FAIL` | Deliberately failing test or disposable deployment failure | Readiness and deployment failure reporting |

Introduce destination conflicts through reviewed PRs and retain stage protections. When preparing shared groups or dependencies, use the board's full group selection and inspect the resulting PR diff before merging. Dependencies are declared Git prerequisites; semantic independence still requires code review and tests.

## 8. Execute the feature acceptance matrix

For each row, record pass, fail, blocked, or not run using the template below. Include the denial/failure case as well as the successful path.

| Area | Exercise | Expected result |
| --- | --- | --- |
| Setup and first run | Preview branches, create pipeline, refresh checklist; test a missing final branch and retry after partial setup failure | Preview is read-only; creation preserves heads; failures explain recovery; checklist records progress without claiming provider verification |
| Work creation | Create feature, bug, and task items; create on behalf of an invited member; reuse a reference key | Generated branches are unique and numbered; owner and creator are recorded independently; reference keys need not be unique |
| Push automation | Push a real change, then push again and redeliver the event | One matching development PR targets the first stage; completed duplicates do not duplicate work |
| Readiness and merge rules | Remove approval, fail/run CI, push after approval, then satisfy the rules | Diagnostics identify blockers; GitHub prevents premature merge; refresh uses current commit evidence |
| Selective promotion | Advance A/B while holding C; repeat through the final stage | Only selected code advances; history and following PR preparation match the board |
| Shared groups | Promote G1/G2 together, then select/deselect one later, including with search hiding its partner | The full shared squash/PR group remains indivisible; hidden selections are disclosed |
| Dependencies | Select a dependent, deselect a prerequisite, attempt cycles/invalid references and edits after development merge | Eligible prerequisites/groups are included in order; invalid or frozen edits are rejected; destination prerequisites are enforced |
| Conflict handoff | Request resolution, sign in as the affected owner, resolve/push/submit, then review and promote as manager | Correct owner receives the target-stage request; review/check rules remain required; unrelated users cannot submit it |
| Ownership transfer | Reassign open work with open conflict requests and a reason; try a stale form or running worker | Work and open requests transfer together; history remains; stale or unsafe transfers fail without partial updates |
| Discard | Discard unmerged development work; attempt to discard merged work | Matching open development PRs close; branch/history remain; merged work is refused |
| Membership and roles | Invite before login, delegate a manager, exercise a second pipeline, attempt organization setup as developer/manager | Admission requires the saved verified email; delegated access stays pipeline scoped; administrator actions remain restricted |
| Account access | Disable/enable a signed-in account, revoke sessions, remove a saved admin grant | Live requests enforce access changes; re-enable needs fresh sign-in; configuration recovery administrators remain protected |
| Activation | Deactivate with no active promotion, inspect, attempt mutations, reactivate | Board remains readable; mutations are blocked while inactive and available again after reactivation |
| External reconciliation | Squash merge a development/promotion PR in GitHub; close an unmerged PR; delete/restore an unmerged work branch | Verified merges update the board; closed/missing resources produce alerts; repaired state reconciles |
| Stage drift | Introduce an unrelated reviewed stage change, refresh, then review/acknowledge the alert | Unexpected movement remains visible until acknowledged; reconciliation does not reset the branch |
| Integration health | Inspect access, stage requirements, delivery evidence, and redacted report; test missing optional grants on a separate installation/App | Partial or unavailable evidence stays unknown/actionable; report omits credentials, payloads, and repository identities |
| Deployment tracking | Inspect exact-commit success/failure, failed retry, missing evidence, branch movement, and missing diagnostic permissions | Current stage SHA is identified; failure is not masked by prior success; absent evidence remains unknown |
| Worker recovery | Inspect running and terminal workers, reconcile a failed worker, inspect remote PR, then cancel safely | Running/unverified workers retain the lock; only verified terminal matching work can be safely canceled |
| Concurrency | Edit membership, ownership, dependencies, or recovery state from two sessions | Stale versions fail with a refresh/review path; unrelated updates and locks are preserved |
| Organization and profile | Change branding, grant/remove a saved admin role, view profile, sign out | Only administrators change organization settings; effective roles refresh; sign-out ends the browser session |
| UI and history | Test clipboard denial, keyboard operation, focus, smaller screens, errors, selected cards hidden by search, and activity history | Recovery controls and selection remain understandable; events identify actors and Git progress accurately |

For access lifecycle tests, remember that disabling or reassigning does not remove GitHub collaborator access, provider credentials, retained membership, or already authorized operations. Test those boundaries and complete the separate access changes required by your organization. See [account access](../README.md#account-access-and-session-revocation) and [ownership handoff](../README.md#work-ownership-handoff).

### Acceptance result template

Copy this table into a private validation record. Reference private operational evidence without including credentials, cookies, raw webhook bodies, or queue contents in shared reports.

| Field | Value |
| --- | --- |
| Scenario / fixture | |
| Date and tester | |
| ReleaseStride version / commit | |
| Repository / pipeline / actor role | |
| Source and target stage / commit SHA | |
| Preconditions and actions | |
| Expected result | |
| Actual result | |
| PR / CI / deployment links | |
| Delivery receipt / worker reference, if applicable | |
| Result: pass / fail / blocked / not run | |
| Defect / recovery / retest evidence | |

## 9. Rehearse operational recovery

Run failure injection only against disposable resources, retaining the configured recovery administrator and a known repair path. Use the existing [worker recovery](aws-deployment.md#troubleshooting-and-worker-recovery) and [durable webhook recovery](aws-deployment.md#durable-webhook-processing-and-recovery) procedures for the exact operator actions.

- [ ] Re-deliver a completed signed event and verify no duplicate PR or stage advancement.
- [ ] Rehearse transient GitHub processing failure, automatic retry, and reviewed manager retry; verify eventual processed state.
- [ ] Rehearse a processor timeout and confirm queue retry, receipt recovery, and live-state reconciliation.
- [ ] Observe backlog/dead-letter alarms and configure/test their notification destinations. The stack creates alarms without notification actions by default.
- [ ] Repair the cause, review dead-letter messages privately, redrive using the documented procedure, and reconcile current GitHub state.
- [ ] Fail or stop a disposable CodeBuild worker, wait for verified terminal completion, reconcile, inspect its remote branch/PR, and cancel or recover as documented.
- [ ] Confirm missing build IDs, mismatched executions, and uncertain worker state retain locks for investigation.
- [ ] Rehearse the documented durable-queue rollback procedure before claiming it is supported for your installation.

Never delete a promotion lock while a worker may still run. Queue processing is at-least-once, and retry/redrive arrival order is not GitHub event chronology. HTTP acceptance, a processed receipt, Git progress, and deployment success are distinct evidence.

Historical observations in [validation notes](validation.md) do not establish that this setup or these recovery exercises passed. Backup/restore and supported upgrade paths also need separate, version-specific rehearsal; those broader workflows remain roadmap work.

## 10. Developing ReleaseStride itself

For this source repository, reuse the existing [four-environment guide](aws-environments.md), rather than renaming application stage branches without changing deployment configuration.

| Source branch | Script argument | GitHub environment | AWS stack |
| --- | --- | --- | --- |
| `dev` | `dev` | `development` | `ReleaseStride-dev` |
| `qa` | `qa` | `qa` | `ReleaseStride-qa` |
| `stage` | `stage` | `staging` | `ReleaseStride-stage` |
| `main` | `prod` | `production` | `ReleaseStride-prod` |

Run the credential-free checks from the repository root:

```bash
npm ci
npm run check
```

The shared command runs type checking, application/real-Git tests, deployment-script tests, production builds, and offline synthesis for the standard installation and all four named environments. It does not verify live OAuth, cloud delivery, or promotion.

| Existing workflow | Responsibility |
| --- | --- |
| [Contributor checks](../.github/workflows/contributor-checks.yml) | Run checks on every PR with read-only access and no deployment environment |
| [AWS environments](../.github/workflows/aws-environments.yml) | Recheck release-branch pushes, select the environment, enforce deployment setup, assume AWS access through OIDC, and deploy |
| [Prepare release](../.github/workflows/release.yml) | Validate a version tag and notes, run checks, and create a draft release |

Bootstrap each named AWS environment and configure GitHub using the commands in the environment guide. The GitHub environment variables are `AWS_ACCOUNT_ID`, `AWS_REGION`, and `AWS_DEPLOY_ROLE_ARN`. Staging/production require reviewer gates. Complete provider callbacks, credentials, App installations, and webhook endpoints separately for each installation; do not copy production sessions or state into lower environments.

Before publication, complete the [source release checklist](releases.md), including tag restrictions, live verification, upgrade claims, and private vulnerability reporting. Draft creation does not publish or deploy a release.

## 11. Record limitations and reuse the configuration

The [roadmap](../ROADMAP.md) remains the source for planned scope. Hotfix routing, release recovery, comprehensive upgrade/backup/restore workflows, QA acceptance records, release bundles, external notifications, additional Git providers, and corporate SSO are not completed acceptance features. Some access-lifecycle functions exist, but complete/bulk offboarding remains planned. External deployment approvals can be configured today; in-app production approvals and release windows remain planned.

Record the configuration below for each new repository:

| Configuration | Repository-specific value |
| --- | --- |
| Repository owner/name and responsible team | |
| ReleaseStride installation and pipeline | |
| Ordered stages and final existing branch | |
| GitHub App installation and approved permissions | |
| Required CI job names and review rules | |
| CODEOWNERS coverage / applicable rulesets | |
| Stage-to-deployment-environment mapping | |
| Environment approvers and allowed deployment branches | |
| OIDC roles / deployment variables | |
| Member emails, release managers, and recovery administrators | |
| Webhook endpoint, processing evidence, and alarm destinations | |
| Smoke-test command / deployed-version verification | |
| Evidence record, unresolved blockers, and validation date | |

Reuse the workflow structure and acceptance scenarios, then fill in these values and rerun live validation. Adoption is ready when applicable rows pass, failures are resolved, and omitted scenarios have explicit owners and acceptance decisions.

After validation, complete or safely cancel active promotions, deactivate disposable pipelines, and remove unnecessary App access. Decide separately whether to archive/delete test repositories and retire AWS resources. Pipeline deletion is not implemented, and stack cleanup retains resources described in the [cleanup guide](aws-deployment.md#costs-and-cleanup).
