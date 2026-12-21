# Validation

The implementation is tested locally. Live GitHub App authentication and repository validation were also checked against a test repository in an `ap-southeast-2` deployment. Full promotion and OAuth callback verification still require the workflow in [the deployment guide](aws-deployment.md).

| Check | Result |
| --- | --- |
| TypeScript type check | Passed |
| Automated domain/API/Git/runtime tests | 41 passed |
| Frontend, Lambda, worker production bundles | Built successfully |
| AWS CDK offline synthesis | Passed with a dummy account; no cloud resources created |
| Local frontend HTTP request | 200 |
| Local demo identity/pipeline endpoints | Returned demo admin and seeded pipeline |
| Browser visual/interaction review | Unavailable: the browser access host was unavailable in this session |
| Live GitHub App repository validation | Passed for a test GitHub App installation and branches `integration`, `uat`, `staging`, `main` |
| Missing-branch validation API fix | Deployed to the existing Sydney Lambda; update successful and public health endpoint returned 200 |
| UI, permissions and numbered-branch update (2026-12-20) | Deployed successfully to the existing Sydney stack; CloudFront JS/CSS bytes match the final build |
| Live public HTTP checks | Homepage and health 200; identity, organization and user endpoints reject unsigned requests with 401 |
| Automatic stage-branch setup (2026-12-20) | Deployed to the Sydney stack; final frontend assets match the local build and health returns 200. Creation behavior tested with GitHub mocks; no live pipeline creation performed |
| Real provider callbacks and complete live promotion workflow | Not executed by the agent; follow the deployment guide |

The new permission/workflow tests cover release-manager delegation scoped to a single pipeline, blocked organization setup/admin grants for developers, existing-user membership, stale membership writes, atomic concurrent branch numbering, duplicate reference keys across pipelines, development discard restrictions, HTTPS branding, and persisted administrator grants. GitHub mocks also verify discard checks all PR pages, refuses merged work before closing anything, closes only open matching PRs, and preserves PRs after failed branch creation.

The real-Git tests create temporary repositories, verify selected commits exclude unrelated work, provoke a conflict, and verify the failed cherry-pick is aborted with target history unchanged. API tests exercise role and membership denial, wrong-origin denial, deactivation during an active promotion, work-item readiness, stage advancement, commit-group enforcement, and assignment/completion of conflict requests.

The local demo simulates AWS and GitHub responses. Passing demo/API tests is not evidence of a successful cloud deployment. Follow the full workflow verification in the deployment guide before using the app with a live release repository.

Automatic branch numbering is checked with 100 concurrent allocations and work item creation using repeated reference keys both within one pipeline and across separate pipelines. Branch names expand beyond six digits without truncation.

Stage initialization tests cover reverse-order creation, each immediate next stage as the base, preservation of existing heads, a missing final branch, read/creation permission failures, concurrent ref creation, retry after partial success, and repository settings validation.

## Development push automation

Automated tests cover signature rejection (including tampering), missing secrets, ping, repository/installation/ref filtering, inactive pipelines, excluded work item states, persisted source PR numbers, duplicate delivery, concurrent sync, initial no-change branches, existing open/closed PR reuse, concurrent PR creation and propagated GitHub failures. Typecheck and production build cover the copy control and prefilled Sync PR field.

Live checks require the deployed GitHub App webhook and secret: create work, copy the branch name, fetch/check out in VS Code or Cursor, commit and push, verify one PR targets the first stage, push again and verify no duplicate. Check clipboard success feedback and denial fallback in a browser. Verify squash merging and Sync PR still enter the first stage. These provider/browser checks are not simulated by the automated suite.
