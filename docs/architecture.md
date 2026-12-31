# Architecture and workflow

The user's request defines the product scope. The supplied [architecture note](../release_stride_architecture_on_aws_and_git.md) is reference material, not an instruction to provision external systems.

The reference's useful concepts are work items, ordered stages, selected promotions, approval gates, conflict assignment, and activity history. This app implements these concepts for GitHub repositories.

## Deployment shape

```mermaid
flowchart LR
  U[Browser] --> CF[CloudFront]
  CF --> S3[Private S3 frontend]
  CF --> API[API Gateway /api/*]
  API --> L[Lambda API + Auth.js]
  L --> D[(DynamoDB)]
  L --> SEC[Secrets Manager]
  L <--> O[Google / GitHub OAuth]
  L --> GH[GitHub App API]
  L --> Q[SQS FIFO webhook queue]
  Q --> WH[Webhook Lambda processor]
  Q --> DLQ[Retained dead-letter queue]
  WH --> D
  WH --> SEC
  WH --> GH
  L --> CB[CodeBuild Git worker]
  CB --> D
  CB --> SEC
  CB --> GIT[GitHub promotion branches + PRs]
```

CloudFront sends `/api/*` to API Gateway with caching disabled, preserving cookies and OAuth query parameters. The static frontend uses a private S3 origin with Origin Access Control. Auth.js receives URLs reconstructed from the configured application origin, rather than trusting arbitrary incoming host values.

The browser receives an encrypted, HttpOnly session cookie. Mutation endpoints require an exact Origin match and JSON content type. Auth.js manages OAuth state, callback validation, CSRF protection on its own routes, and provider exchanges. Installation seeds one administrator using an explicit verified email in the configuration secret. Authenticated users are registered in DynamoDB; administrators can grant admin access to existing users through Setup. Effective admin roles are rechecked against persisted grants on every API request. Admission still requires the approved email list or verified Workspace domain. Google Workspace domain admission requires the provider's verified email and hosted-domain claim; the domain hint alone does not grant access. GitHub admission uses the provider's verified email endpoint and an explicit allowed/admin email.

Auth.js Core is used directly because the API uses standard Request/Response handlers rather than a Next.js server. Its upstream API is experimental, so dependency versions are recorded in `package-lock.json` and should be updated with the authentication flow retested.

Registered users can carry an optional disabled flag and session generation. New sign-ins record the generation in the JWT; session reads and API profile registration check current saved state. All access mutations advance the generation, including re-enabling, so old sessions cannot revive. Profile writes preserve these fields, retry version conflicts and derive roles from current grants/configuration rather than a stale session role. Configured recovery administrators override disabled flags and cannot be disabled or demoted by the account API. Admission and identity remain email-based; pipeline membership, release-manager assignments, repository permissions and work ownership are retained separately.

## Why this stack

TypeScript keeps frontend, API, worker, and infrastructure in one language. Vite is sufficient for an authenticated internal app with no public SEO requirements. Lambda and DynamoDB avoid idle application-server/database capacity. CodeBuild supplies a disposable Git-capable environment without putting long-running Git operations inside request handlers. CDK keeps deployment reproducible. A GitHub App gives repository-scoped installation credentials instead of storing a developer's personal access token.

Google and GitHub sign-in are supported directly through Auth.js. Cognito has built-in Google federation, but GitHub is not one of its built-in social providers; using Cognito would add a broker or custom authentication integration for the requested dual-provider experience. [AWS social-provider documentation](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-social-idp.html), [Auth.js Core](https://authjs.dev/reference/core).

## Work item lifecycle

1. Admin installs the GitHub App on selected repositories and configures ordered stages, such as `integration → uat → staging → main`. The final branch must exist. Before saving the pipeline, the API creates missing stage branches backward from their immediate next stage: `staging` from `main`, `uat` from `staging`, then `integration` from `uat`.
2. Developer enters a reference key, title, and type: feature, bug, or task, and can declare same-pipeline prerequisites. Owners/release managers can update these only before the first development merge, using an optimistic item version and the development-stage lock. Graph validation rejects cycles and missing/ineligible references.
3. The API records the work item and allocates an app-wide sequence number and creates a branch from the current first-stage head, such as `work/000001`, and shows it in In Progress. Reference keys are uppercase but may repeat; every new branch receives its own number. Existing branch names are preserved.
4. Developer pushes code and creates a PR into `integration`. GitHub owns reviews and required checks.
5. After squash merging, the owner or admin enters the PR number in **Sync PR**. The API checks both repository identities, source branch, target branch, merged status, single-parent commit, and commit ancestry on the stage branch.
6. The card becomes ready in the first stage.

## Promotion lifecycle

1. An administrator or pipeline release manager selects ready items in the preceding stage. The API checks adjacent-stage movement, complete commit groups, pipeline membership, activation and declared dependencies. Prerequisites must already have recorded merged progress at the destination or be included in the same selection. Development merging applies the equivalent check for the first stage.
2. The API saves the queued promotion and reserves its selected items (`CLAIM#<itemId>`) in one conditional DynamoDB transaction. It checks selected item versions, pipeline version and absence of a pipeline configuration operation. Independent item groups can prepare PRs into the same stage concurrently. A duplicate or overlapping selection cannot reserve an already claimed item. Pipeline deactivation remains exclusive and refuses active reservations.
3. CodeBuild rechecks dependency readiness, clones the repository, branches from the destination head, and cherry-picks each selected unique squash SHA in dependency order. Commit groups are collapsed before ordering; a cycle between indivisible shared commits blocks preparation. Independent commits retain caller order. Repository application code is not executed by this worker.
4. If clean, the worker pushes the promotion branch and opens a PR. GitHub branch rules and CI remain responsible for code review and validation.
5. Humans review the PR. Promote takes a short stage operation lock and coordinates the GitHub merge through a repository/branch mutex (`REPO#<repository>` / `MERGE#<branch>`), including callers from other pipelines in this installation. It rechecks the live target and PR head. A stale PR is updated using GitHub’s expected-head guard, then returns a retry message so fresh checks and required reviews can finish. Conflicts require resolution in GitHub. The app does not merge in the same request as a branch update. GitHub enforces protected branch reviews and checks; require branches to be up to date before merging to cover external merges racing the app’s final target check. Direct GitHub squash merges remain supported through reconciliation.
6. The API verifies the merged PR and atomically advances every selected item, resolves its open requests, records the new shared squash SHA, and releases only that promotion’s item reservations. Merge locks are released after the operation, including blocked checks or branch updates.

Combining items into one promotion produces one squash commit. Every member of that group must be selected together at the next stage, preventing a later selection from silently including unselected work. This is a first-version tradeoff; independent per-item promotion history across batch merges would require a more sophisticated commit mapping model.

## Hotfix lifecycle

Hotfixes are optional work items with `hotfix` metadata and a final-stage initial target. A pipeline's optional `hotfixPolicy` starts disabled; managers approve it with a reason, actor and timestamp using a version-checked, exclusive configuration transaction. Creation snapshots that approval and incident reason, allocates a normal branch number and saves the exact production baseline before a create-only ref request. A request UUID deduplicates creation within the pipeline. Failed/uncertain refs are retained for investigation; ordinary development retry does not adopt or recreate hotfix branches.

Initial PR discovery/readiness and reconciliation use the final-stage base for hotfixes and the first-stage base for regular work. Production merges reuse repository/branch merge coordination, identity and squash-history validation and GitHub review/check enforcement. An atomic item/activity transaction records the production SHA and only the final stage in `hotfix.appliedStages`. No deployment outcome is inferred.

Backport jobs carry `kind: hotfix_backport` and an immutable `sourceSha` snapshot. Queue, worker and merge use the same route validator: exactly one production-merged hotfix, its exact production commit, and an earlier stage not already recorded. Normal promotion endpoints reject hotfixes. The existing atomic item claim permits only one active backport per hotfix, including different target stages; unrelated selections remain independent. The worker branches at the destination and cherry-picks only that production commit. Completion atomically records that destination's SHA/PR/time, resolves requests and releases matching claims while preserving production `commitSha`/`stageIndex`. It queues no next stage. Existing conflict/recovery/cancellation workflows apply, including backports at index zero. Dependency readiness for a hotfix uses the exact applied-stage map rather than treating a final-stage index as evidence for earlier stages.

The Hotfixes view is separate from the regular board and is visible to pipeline members. Managers control policy and release actions; owners push work and resolve assigned conflicts. Open hotfixes can be reassigned until all stages have recorded propagation. External merges of tracked PRs are recovered by live reconciliation; empty picks and arbitrary manually equivalent commits remain unverified. All runtime bundles must be deployed together. Plain downgrades without hotfix-aware validation/dependency/completion semantics are unsupported once hotfix records exist. See [rollout and recovery](hotfixes.md).

## Conflict lifecycle

1. On a textual Git conflict, the worker captures conflicting paths and aborts the current cherry-pick. It pushes a branch containing any earlier successful selected commits. The target branch is unchanged.
2. An administrator or release manager chooses **Request resolution**. The request is assigned to the owner of the work item whose commit conflicted, with the destination stage, branch, instructions, and remaining commit list.
3. The assigned developer sees the request in the app, checks out that branch locally, cherry-picks all remaining commits, resolves conflicts, and pushes the finished result.
4. **Submit resolution** opens a PR for the resolution branch. The developer cannot complete the promotion; an administrator or release manager verifies it after GitHub review and squash merge.

Manual conflict resolution can alter the selected changes. The reviewer must inspect the full PR diff and verify all selected work items remain represented. Git itself cannot prove semantic correctness or detect every application dependency.

## State and failure handling

DynamoDB keys use an organization partition for pipeline summaries and `P#<id>` partitions for work items, promotions, requests, events, item reservations and short stage operation locks. Repository/branch merge mutexes use separate repository partitions. Version-checked writes reject stale edits. Multi-item completion uses a transaction. Audit events are separate writes, so the MVP timeline is operational history rather than a tamper-proof, transactionally complete audit ledger.

Locks have no automatic expiry. A timeout must not let a second worker overlap an uncertain first worker. CodeBuild build IDs are saved for reconciliation. Failed/timed-out builds are inspected and reconciled before the administrator cancels the promotion or reattaches an existing PR. Remote promotion branches are retained for investigation; cancellation closes open PRs but does not delete branches or revert commits.

## Application deployment versus repository deployment

The CDK stack deploys **ReleaseStride itself** into the personal AWS account. Connected repositories can contain any application. Their tests, pre-merge validation, environment deployments, and rollback procedures must be supplied by their own workflows. This first version has no generic deployment adapter and does not implement validate-only deployment, dependency combining, or a deployment-before-final-merge transaction.

## Organization and pipeline permissions

Setup is admin-only and stores the organization name and optional HTTPS logo URL. The ReleaseStride logo appears when no logo is configured. Existing saved organization names are preserved; administrators can change them in Setup. The initial administrator is a superuser and one person is sufficient for installation. Persisted administrator grants supplement the bootstrap configuration; there is no administrator-revocation UI yet.

Every administrator has release-manager rights to every pipeline by default, including newly created pipelines. Per-pipeline `releaseManagers` adds delegation without granting organization-wide administration. Legacy pipelines without that field remain accessible to administrators; existing stage indices and branch names require no migration. Manage Pipeline permits release managers and administrators to add existing app users and assign any member as a release manager. Ordinary members have read-only access to this view. Version-checked writes reject stale access changes. Release managers cannot remove their own access through this view.

Developers create regular work from the first stage and verify their own merged PRs into it. Only managers/administrators can create or release production-baseline hotfix work through the separately approved route. Later promotions, completion, conflict requests, cancellation, reconciliation and activation require a release manager or administrator. Application roles do not grant GitHub repository permissions or bypass review/check policies. Development discard is limited to the owner, release manager or administrator; it closes open source PRs into the first stage, checks for merged PRs, retains branches, and records the discarded item and an activity event. External GitHub merges and app operations are not one distributed transaction: teams must avoid concurrently merging a PR being discarded.

The In Progress column is derived from existing work item status at stage index zero; it is not added to the pipeline's stored Git stages. Syncing a verified merged PR changes the status to ready, displaying the card in Integration without changing the worker's stage numbering.

## Enterprise pipeline research

[Azure Pipelines permissions](https://learn.microsoft.com/en-us/azure/devops/pipelines/policies/permissions?view=azure-devops) scopes release permissions at organization/project/pipeline levels and separates viewing from administration. [GitLab protected branches](https://docs.gitlab.com/user/project/repository/branches/protected/) separates allowed-to-merge permissions from protected-branch push permissions and supports Code Owner review gates. These practices support pipeline-scoped release delegation while repository protections continue to enforce review and checks. This app uses that model rather than granting every developer organization-wide administration.

For failed branch creation, discard retains any existing remote PRs because the branch may belong to another change. The app checks all matching PR pages for merged work before discarding.

Failed, unmerged branch creation can be retried by its owner or a release manager using the saved item version. The API acquires the development-stage operation lock, rereads authorization/state, refuses promotion reservations, and verifies live repository identity/access, the current first-stage baseline, work-branch absence and no PR history. Only then does it conditionally save `creating` and issue a create-only ref request. Terminal item state and Activity are written in one transaction with pipeline-version and lock-owner checks. An uncertain request becomes `failed` when persistence succeeds; later retries inspect GitHub again and refuse existing branches. An uncertain persistence result can leave `creating`, requiring operator investigation. No external GitHub operation and DynamoDB transaction are claimed to be atomic together. See [recovery boundaries](../README.md#retry-failed-work-branch-creation).

## Automatic branch numbering

New work item branches follow `work/000001`, with a six-digit minimum width. `work/` distinguishes these branches from pull requests and user-supplied reference keys. A DynamoDB atomic increment at `ORG / COUNTER#WORK_ITEM` allocates a monotonically increasing app-wide number before branch creation; using a global counter prevents duplicate names across pipelines connected to the same repository. The counter persists across deployments. Failed writes or branch creation may consume numbers, so gaps are expected and numbers are never recycled. Local demo counters reset with the demo data. Existing reference-based branches and work items require no migration. Pre-existing external branches in the `work/` namespace still cause GitHub creation to fail safely; the app never overwrites them.

## Stage branch initialization

Repository preparation checks squash-only settings and reads all configured stage heads before creating anything. The final stage is the required existing base. Missing earlier stages are created in reverse order using the SHA of their immediate next stage, including that stage's distinct existing head when present. Existing branch heads are never reset. A concurrent create returning GitHub 422 is accepted only if the branch can then be read; earlier stages use that actual head. A rules/permission failure or timeout may leave a partial set of branches; retries reuse those branches. Pipeline metadata is saved only after branch preparation succeeds. Created branches are listed in the pipeline creation activity event.

The GitHub App needs Contents write permission and must satisfy branch creation rules; setup does not bypass protections. [GitHub reference creation API](https://docs.github.com/en/rest/git/refs#create-a-reference) creates branches at a supplied commit and cannot initialize empty repositories. Stage initialization and the pipeline database write are not a cross-service transaction, so branches are retained on a failed pipeline save.

## Development PR automation

`POST /api/webhooks/github` accepts signed GitHub App push deliveries without a browser session or browser-origin check. A configured `githubWebhookSecret` and valid raw-body HMAC-SHA256 signature are required before parsing or accessing pipeline data. Only active pipelines matching the installation and repository, and tracked `in_progress` branches at their initial stage (zero for regular work, final for hotfixes), are considered. Tag pushes are ignored; signed pull-request and branch-deletion events reconcile without opening development PRs.

The processor discovers existing PRs for the work branch and its initial base (first-stage for regular work, final-stage for hotfixes) before comparing commits and creating a PR. Initial branch creation has no commits ahead and is ignored. Open, closed and merged PRs are reused; concurrent create conflicts are resolved by re-querying GitHub. The source PR number is saved with a version check and is displayed by the board; readiness still requires explicit merged-PR verification. PR creation does not merge changes or advance the work item. In live installations the receiver queues normalized event hints after verification and returns 202 only after acceptance. A dedicated SQS consumer processes events asynchronously; the local simulation retains synchronous processing. Discard and webhook creation can race with external GitHub operations; avoid discarding during an active push.

Each work card offers clipboard copying of its branch name, success feedback and a manual-copy error message if clipboard access fails. Developers fetch and check out that branch in VS Code or Cursor, then commit and push normally.

## Work ownership transfers

`POST /api/pipelines/:pipelineId/items/:itemId/owner` accepts a new member email, a reason and the reviewed work version. Administrators and pipeline release managers can transfer open work and its open conflict requests in one DynamoDB transaction, including an Activity event. The transaction checks the pipeline version, recipient account version (or continued absence for an invitation), item/request versions and promotion lock. It neither changes repository access nor moves Git progress. Completed and discarded ownership and resolved request assignees remain historical.

Without a promotion reserving this item, the transfer acquires and atomically releases a temporary item claim. With an existing conflict or awaiting-review promotion for this item, it checks and retains that claim and advances the promotion version to invalidate concurrent conflict requests or resolution submissions based on the former owner. Queued, running, failed or unidentified claim owners for the item block reassignment until worker recovery. Other work at the same destination remains independent. Target accounts disabled during a transfer or concurrent membership changes invalidate the whole transaction. The transfer never releases another operation's lock. Already authorized external GitHub requests may finish, but stale promotion writes cannot overwrite the new ownership.

## Durable webhook delivery

The receiver keeps repository/installation identity, event kind, delivery ID, receive time, a payload digest and bounded push hints. It stores no raw event body, actor, commits, signature or credentials in the queue. Each pipeline uses its own FIFO message group. Fan-out uses batches of at most ten messages, verifies every entry was accepted, and retains stable deduplication IDs on partial failure; an incomplete batch returns 503 instead of acknowledging missing pipelines. The consumer validates the source queue ARN, group and envelope before processing, then rechecks that the pipeline is active and still matches the identity. It opens/reuses development PRs and reconciles live state using the existing conditional writes; it never queues a new promotion or releases an unmatched lock.

The consumer writes `DELIVERY#<id>` and `DELIVERY_HISTORY#<receivedAt>#<id>` together in the pipeline partition. Completed/skipped receipts suppress repeat processing after the SQS deduplication window. Each attempt conditionally records processing and its outcome. A crash can leave an unfinished receipt; a queue retry resumes against live GitHub state. Processing and GitHub effects are not one distributed transaction, so the implementation depends on verified PR reuse, squash-merge reconciliation, saved versions and matching lock release rather than claiming exactly-once external effects.

Receipt and history rows have a top-level `expiresAt` DynamoDB TTL of 30 days from first processing. Other records have no TTL. History reads query at most 20 newest time-prefixed rows; API responses explicitly select IDs, event kinds, states, attempts, versions and timestamps, omitting the stored envelope/digest. The redacted integration report also omits delivery IDs and queue data.

CDK configures encrypted FIFO source/dead-letter queues with 14-day retention, a two-minute processor, a 12-minute visibility timeout, one-message batches, two concurrent pipeline groups and partial-batch failure reporting. A failed batch stops before later messages. Five failed receives send the message to the dead-letter queue; that releases its FIFO position. Manual retry and redrive append later messages, so ordering is arrival order, not GitHub chronology. Live state reconciliation prevents older hints from rolling the board back. The API can only send; the processor can consume and update state but cannot start CodeBuild. Queue-age and dead-letter alarms have no notification actions by default.

Manager recovery uses a reviewed receipt version to send the retained envelope with a stable retry deduplication suffix before conditionally recording a queued state and requesting actor. A crash cannot leave a queued receipt without a durable message. An ambiguous send retains the failed state and retry ID unless a consumer already advanced that version. If processing wins the status-write race, the consumer state is retained and the requesting actor is recorded separately. Concurrent native retries and manual queued copies are suppressed after success. Provider messages and raw queue bodies are never logged by the handler. See the [AWS recovery guide](aws-deployment.md#durable-webhook-processing-and-recovery) for timeout, dead-letter, retention and rollout limits.
