# Roadmap

ReleaseStride is an MIT open-source project for GitHub teams that selectively promote work through ordered branch stages. The immediate goal is to help new teams install it, complete real releases, and decide whether it improves their existing workflow.

Priorities indicate proposed ordering, not committed delivery dates. All unchecked items are planned. The [README](README.md) describes current behavior; the [demo guide](docs/demo-guide.md) separates the working local simulation from future demo assets.

## First milestone: installation, demo, and first users

- [ ] **Guided GitHub and sign-in setup.** Reduce manual GitHub App registration where supported, explain repository permissions, and distinguish app sign-in from repository access. Show actionable diagnostics for missing installations, callbacks, verified emails, squash-only settings, stage branches, and webhook delivery. Preserve repository reviews and branch protections.
  - Available now: administrator checklist diagnostics distinguish missing/incomplete/present OAuth pairs per provider, callback-origin mismatch, and verified-email recovery guidance. Incomplete providers are omitted from sign-in. Existing integration health covers repository access and webhook evidence. Automated App registration and provider-console verification remain open.
- [ ] **Expanded demo video and screenshots.** Extend the [captioned sample recording](docs/demos/README.md) into an approximately three-minute walkthrough using the [demo storyboard](docs/demo-guide.md#three-minute-video-storyboard), and link representative screenshots from the project site. Include selective promotion, the difference between branch progress and deployment, and conflict handoff once its fixture exists.
- [ ] **Optional browser demo.** Evaluate a hosted preview after local scenarios are reliable. Use a separate preview runtime with no live GitHub/AWS credentials, isolated visitor state, reset/expiry, and clear simulation labels; do not publish the local development server as a shared service.
- [ ] **Open-source release checklist.** Exercise installation from a clean checkout, publish versioned releases and upgrade notes, document supported runtime versions, and verify contribution/issue-reporting links. Enable GitHub private vulnerability reporting and verify the private reporting route before inviting public use. Label small contributor tasks and record compatibility changes.
- [ ] **Assisted pilots and feedback.** Recruit three teams already using selective GitHub releases; help each connect one repository and complete repeated release cycles. Record installation time, blockers, release preparation time, conflict handoff, and whether the team returns for its next release. Collect only agreed, non-sensitive feedback; publish customer examples with permission. Use actual pilot demand to reorder later features.

Milestone completion means a new user can follow the published demo without credentials, a new team can follow the AWS guide through a real reviewed promotion, and the recorded demo accurately matches the released version. Record observed setup times and remaining manual steps instead of promising a one-click installation.

## Next: reliable release operations

- [ ] **Explicit work item dependencies.** When feature B depends on feature A, warn or block promotion until prerequisites reach the destination. Offer to select required items together in dependency order and reject dependency cycles.
- [ ] **Hotfix workflow.** For an urgent production incident, create work from the production baseline and use an approved expedited route. Track propagation of the fix into earlier stages while preserving normal review and check requirements.
- [ ] **Release recovery workflow.** Identify the affected release, prepare a reviewed revert or trigger an established deployment rollback, and track the result. Handle shared squash groups and record required database or migration recovery steps.
- [ ] **Durable webhook processing.** Queue verified GitHub events, deduplicate deliveries, retry transient failures, and expose failed deliveries for recovery. Preserve event ordering and concurrency checks so retries cannot duplicate promotions or advance the wrong work items.
- [ ] **Upgrades, backup, and restore.** Document supported upgrade paths and data changes, rehearse restoring retained state, and explain recovery of configuration, integration credentials, and in-flight promotions. Provide release-specific recovery instructions and verify the procedure against a disposable installation.
- [ ] **Access lifecycle management.** Reassign open work when someone leaves, support administrator revocation and effective session/access revocation, and show app membership separately from repository access. Make shared repository access explicit when removing pipeline membership; preserve a recoverable installation administrator.

## Then: daily workflow and scale

- [ ] **QA acceptance and rework.** Record stage acceptance or rejection, reason, owner, and test evidence. Link corrective work items while preserving the history of changes already merged.
- [ ] **Release bundles.** Collect work items under a named version with a target date, checklist, release notes, and approval record. Keep release planning bundles separate from inseparable Git commit groups.
- [ ] **Notifications and delegation.** Add reminders, escalation, reassignment, and a personal “Needs my action” inbox for conflicts and blocked releases. Support configurable notification delivery and preferences.
- [ ] **Operational board views.** Filter by owner, release, age, and blocker. Archive completed work without losing traceability, and paginate work items and history as pipelines grow.
- [ ] **Production approvals and release windows.** Capture QA or business sign-off, release windows, freeze periods, and recorded emergency exceptions. Integrate with repository deployment gates and enforce approvals against the release being deployed.
- [ ] **Cross-pipeline overview.** Show blocked releases, pending actions, and pipeline health across repositories so release managers can prioritize work in one place.
- [ ] **Release metrics.** Track time spent in each stage, aging conflicts, promotion failures, and deployment outcomes. Link measurements to the underlying work items, promotions, and deployments.
- [ ] **Issue-tracker links and import.** Preserve reference keys while linking or importing GitHub Issues and, when requested by users, Jira work. Make ownership and status synchronization explicit so external tools do not silently change release approval.
- [ ] **Accessible and responsive workflows.** Verify keyboard operation, focus, screen-reader announcements, contrast, and error recovery across pipeline setup, card selection, promotions, and conflict handoff. Keep busy and blocked states understandable on smaller screens.
- [ ] **Measured worker capacity.** Add a fair queue, explicit worker-minute/concurrency limits, and visibility into queue time and cost before increasing parallelism. Preserve one active promotion per pipeline and test larger repositories, webhook bursts, and paginated history.

## Later: additional Git providers

- [ ] **Provider interface.** Separate repository authentication, branches, pull/merge requests, collaborators, checks, webhook events, and worker credentials from GitHub-specific code. Retain GitHub behavior through provider contract and real-Git tests; document capabilities that differ between hosts.
- [ ] **Bitbucket Cloud.** Add a provider adapter covering setup, selected promotions, merge checks, conflict resolution, and reconciliation. Validate the full release workflow with a pilot team before claiming support. Bitbucket Data Center is separate scope.
- [ ] **GitLab and Azure DevOps.** Choose the next hosted provider from recurring user requests, then add its adapter and workflow verification. Track self-managed editions separately, including network access and version compatibility.

## Optional managed service and enterprise needs

The community application remains the main product. Keep a single maintained codebase with installation configuration; evaluate paid setup, hosting, upgrades, and support using pilot feedback. These items are not requirements for trying the open-source edition.

- [ ] **Organization appearance and domains.** Extend existing organization name/logo settings with configurable login copy, colors, customer domains, and certificates. Document which settings can be public before authentication and verify accessibility.
- [ ] **Corporate SSO.** Integrate established SAML/OIDC identity tooling for Microsoft Entra ID, Okta, and other requested providers. Define account linking, admission, role assignment, session/offboarding behavior, and administrator recovery before rollout; add directory provisioning separately if demanded.
- [ ] **Repeatable dedicated installations.** Automate provisioning and controlled upgrades of separate customer AWS installations, with isolated state/configuration, clear ownership, export/retirement procedures, and support diagnostics. Shared multi-customer hosting requires a separate tenant-isolation design and verification.
- [ ] **Audit exports and support commitments.** Define access/change audit events, actor and release references, retention, export, and delivery guarantees. Agree monitoring, recovery, support hours, and service objectives before offering contractual guarantees.
- [ ] **Commercial administration when needed.** Begin with agreed onboarding/support scope and manual invoicing. Add subscriptions, entitlements, and usage billing only after repeat customer demand justifies them. Keep customer-specific work configurable and avoid separate customer forks.

## Implemented

- [x] **Deployment tracking.** Pipeline members inspect each stage's exact current branch commit, latest inspected deployment attempt per GitHub environment, recorded deploying/deployed/failed/inactive/unknown outcomes, workflow runs, and environment/log links. Reads recheck branch movement, expose missing permissions and partial histories, and never infer deployment success from CI or final-stage Git progress. Demo outcomes are simulated. On-demand snapshots do not retain history or verify currently serving traffic; see [behavior and limits](README.md#deployment-tracking).

- [x] **Integration health and diagnostics.** Administrators and pipeline release managers can check App installation/suspension, approved repository permissions and event subscriptions, squash-only settings, stage branch access, and outstanding reconciliation alerts from Pipeline details. Matching signed events record bounded processing evidence separately from reconciliation; missing, failed and unfinished delivery evidence includes recovery steps. Read-only snapshots offer a redacted JSON report without repository/branch names, identities, payloads or credentials. Demo diagnostics are labeled simulated. See [integration health](docs/aws-deployment.md#integration-health-and-diagnostic-reports) for limitations and recovery.

- [x] **Contributor checks.** Every pull request, including forks and all target branches, runs a dedicated read-only workflow with no deployment environment or secrets. `npm run check` runs type checking, application/real-Git and deployment-script tests, production builds, and offline synthesis of the standard installation plus all four named environments. Offline synthesis strips inherited AWS access and uses a dummy account with lookups disabled. Release-branch pushes rerun the same checks before the separate deployment job requests environment access. Live integration verification remains separate. See [contributor verification](CONTRIBUTING.md#verify-the-change).

- [x] **Worker recovery dashboard.** Administrators and pipeline release managers inspect the current lock owner, worker state/phase, recorded app progress, and CloudWatch log link from Promotions or Pipeline details. Recovery guidance covers missing build IDs, unknown/mismatched executions, orphaned locks, and successful workers with incomplete app state. Reconcile retains the lock; cancellation rechecks verified worker termination and atomically releases only its matching lock after GitHub PR checks. Demo diagnostics are simulated. See [worker recovery](docs/aws-deployment.md#troubleshooting-and-worker-recovery).

- [x] **First-run checklist.** An administrator-only, read-only checklist follows provider configuration and the selected pipeline through work creation, development PR, development merge, and the first stage promotion. It labels demo progress and explains manual provider/webhook verification and GitHub/AWS action effects. The [first release guide](docs/first-release.md) includes a disposable example repository and downloadable minimal CI workflow; GitHub reviews and protections remain authoritative.

- [x] **Repeatable demo scenarios.** Administrator-only local demo controls restore deterministic fixtures for selecting two independent items while holding another back, inseparable squash groups, and a conflict assigned to its owner. Resets replace in-memory data and locks without restarting; the simulation banner and scenario guidance remain visible across views. The conflict fixture supports simulated owner submission and manager promotion through existing controls. See the [scenario walkthroughs](docs/demo-guide.md#repeatable-demo-scenarios).

- [x] **Simpler AWS installation.** `npm run install:aws` performs read-only prerequisite, account/region, configuration, bootstrap, stack-state, and callback-origin checks. `--apply` runs checks/builds and reuses configuration creation, CDK bootstrap, and deployment; retries preserve existing configuration. It prints provider callbacks and the next manual setup step without printing credentials. The [installation guide](docs/aws-deployment.md#guided-installation-recommended) covers permissions, charges, retained resources, cleanup, and the remaining provider registration steps.

- [x] **Promotion readiness panel.** On-demand diagnostics on development cards and promotion history show GitHub review decisions, conflicts, merge state, and failed/running checks with PR/check links and next steps. Snapshots identify the exact commit, handle unknown and incomplete results explicitly, and leave merge enforcement with GitHub. Demo results are labeled simulated.

- [x] **Visible promotion groups.** The board labels work items sharing a squash commit or an active promotion PR, selects and deselects the complete group, and includes the group in card promotion actions. Selection summaries show all selected keys and cards hidden by search; existing backend enforcement remains authoritative.

- [x] **Credential-free local demo.** `npm ci` and `npm run dev` start an in-memory example pipeline with administrator/developer views. GitHub and AWS actions are simulated; restarting the API resets the data. See the [demo walkthrough](docs/demo-guide.md).
- [x] **Narrated sample recording.** A [95-second MP4 with conversational neural narration, captions, preview image, and transcript](docs/demos/README.md) shows selected work moving through branch stages, role switching, and activity history in the local demo. The simulation banner remains visible; this is not a live GitHub/AWS deployment recording.
- [x] **Repeatable AWS deployment foundation.** CDK provisions the frontend, API, DynamoDB state, and on-demand Git worker. Configuration and GitHub/sign-in registration still require the steps in the [AWS installation guide](docs/aws-deployment.md).
- [x] **Team access and basic organization branding.** Google/GitHub sign-in, pipeline membership and release-manager roles, administrator grants, and organization name/logo settings are available. Custom login themes and corporate SSO remain planned.
- [x] **GitHub reconciliation and drift alerts.** Detect external merges, closed PRs, deleted branches, and unexpected stage movement through signed webhooks and manual reconciliation. See [current behavior and operational details](README.md#github-reconciliation-and-drift-alerts).

## Suggested first delivery

First remove installation friction, make the demo repeatable, publish its video, and help three teams complete real releases. In the application, prioritize integration health and recovery of failed operations. Use deployment tracking to distinguish Git progress from recorded application delivery outcomes. Use returning pilot teams and measured release improvements to decide when additional providers and optional enterprise work should move forward.
