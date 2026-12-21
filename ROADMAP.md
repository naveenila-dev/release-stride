# Roadmap

Planned improvements for managing releases and day-to-day pipeline operations. Priorities indicate proposed ordering, not committed delivery dates. All unchecked items are planned.

## High priority

- [ ] **Promotion readiness panel.** When a promotion cannot merge, show missing reviews, failed or running checks, conflicts, and the action needed to proceed. Keep GitHub review and branch protection rules authoritative.
- [ ] **Deployment tracking.** When code reaches a stage branch, distinguish merged, deploying, deployed, and deployment failed. Link workflow runs and environments to the exact deployed commit so reaching the final Git stage does not imply a successful production deployment.
- [ ] **Explicit work item dependencies.** When feature B depends on feature A, warn or block promotion until prerequisites reach the destination. Offer to select required items together in dependency order and reject dependency cycles.
- [ ] **Visible promotion groups.** Label work items that share a squash commit and select the entire inseparable group automatically. Extend the existing backend enforcement with clear board feedback before promotion.
- [ ] **Hotfix workflow.** For an urgent production incident, create work from the production baseline and use an approved expedited route. Track propagation of the fix into earlier stages while preserving normal review and check requirements.
- [ ] **Release recovery workflow.** Identify the affected release, prepare a reviewed revert or trigger an established deployment rollback, and track the result. Handle shared squash groups and record required database or migration recovery steps.
- [ ] **Worker recovery dashboard.** When a worker times out or a pipeline remains locked, show the lock owner, worker state, last progress, and logs. Extend existing reconcile and cancel controls with safe recovery guidance; confirm worker termination before releasing an uncertain lock.

## Medium priority

- [ ] **QA acceptance and rework.** Record stage acceptance or rejection, reason, owner, and test evidence. Link corrective work items while preserving the history of changes already merged.
- [ ] **Release bundles.** Collect work items under a named version with a target date, checklist, release notes, and approval record. Keep release planning bundles separate from inseparable Git commit groups.
- [ ] **Notifications and delegation.** Add reminders, escalation, reassignment, and a personal “Needs my action” inbox for conflicts and blocked releases. Support configurable notification delivery and preferences.
- [ ] **Operational board views.** Filter by owner, release, age, and blocker. Archive completed work without losing traceability, and paginate work items and history as pipelines grow.
- [ ] **Production approvals and release windows.** Capture QA or business sign-off, release windows, freeze periods, and recorded emergency exceptions. Integrate with repository deployment gates and enforce approvals against the release being deployed.
- [ ] **Access lifecycle management.** Reassign open work when someone leaves, support administrator revocation, and show app membership separately from repository access. Make shared repository access explicit when removing pipeline membership.
- [ ] **Pipeline health checks.** Surface revoked GitHub App permissions, webhook delivery failures, missing branches, and incompatible repository settings. Build on existing reconciliation alerts with actionable setup and integration diagnostics.
- [ ] **Cross-pipeline overview.** Show blocked releases, pending actions, and pipeline health across repositories so release managers can prioritize work in one place.
- [ ] **Release metrics.** Track time spent in each stage, aging conflicts, promotion failures, and deployment outcomes. Link measurements to the underlying work items, promotions, and deployments.

## Implemented

- [x] **GitHub reconciliation and drift alerts.** Detect external merges, closed PRs, deleted branches, and unexpected stage movement through signed webhooks and manual reconciliation. See [current behavior and operational details](README.md#github-reconciliation-and-drift-alerts).

## Suggested first delivery

Start with promotion readiness, visible promotion groups, and deployment tracking. These improve the existing promotion flow and make the board a more reliable view of release progress. Deployment tracking also supplies the outcome data needed by release recovery and metrics.
