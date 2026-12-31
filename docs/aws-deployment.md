# Install ReleaseStride in your AWS account

Use this guide to install one instance of ReleaseStride for your team. It covers AWS infrastructure, sign-in providers, GitHub App integration, and creating your first pipeline. The installed app can manage multiple repositories and pipelines, each with its own stage branches configured in ReleaseStride.

Contributors and maintainers developing and releasing the ReleaseStride codebase can use the [development and release environment guide](aws-environments.md).

Use your existing AWS CLI profile for the intended account. Replace `your-existing-profile` in the examples with its local name; that name is independent of ReleaseStride's infrastructure names. AWS CLI, CDK, and the setup helpers use the exported `AWS_PROFILE`.

The examples use **`ap-southeast-2`**; set `AWS_REGION` to your chosen supported region before bootstrap/deploy. No AWS resources are created just by running the local demo or building the project.

The default installation uses CloudFormation stack `ReleaseStride` and Secrets Manager secret `release-stride/config`.

## Guided installation (recommended)

After cloning the repository, use Node.js 26+, npm 11+, Git 2+, and AWS CLI v2. Install dependencies with `npm ci`, then select your existing AWS profile and intended region:

```bash
export AWS_PROFILE=your-existing-profile
export AWS_REGION=ap-southeast-2
npm run install:aws -- --admin-email you@your-company.com
```

This first run is read-only. It checks tool versions, AWS identity, existing configuration, CDK bootstrap and application stack state, and callback origins. Review the account and region it prints. Missing provider credentials are expected on a new installation; partially filled credential pairs and mismatched callback origins must be repaired before proceeding. Secret values and raw AWS diagnostic output are withheld.

To create AWS resources, run:

```bash
npm run install:aws -- --apply --admin-email you@your-company.com
```

Optionally add `--google-domain your-company.com` when creating configuration for Google Workspace. Omit it for individual email admission; do not use `gmail.com`. These arguments initialize a missing secret only. Existing configuration, administrator addresses, provider credentials, and session secrets are preserved on retries; the existing deployment helper updates `appUrl` to the deployed origin. Configuration stays in Secrets Manager and is never written to an example file.

The command runs type checking, workflow and deployment tests, and a production build before creating configuration, bootstrapping CDK, and running the existing deployment. CDK retains its IAM approval prompts. It prints the exact Google/GitHub callbacks and webhook URL after deployment. On failure, fix the reported step and rerun the same command. CloudFormation stacks requiring recovery must be repaired first; the command does not delete or reset them. A successful infrastructure deployment still requires **steps 5–8 below** to register sign-in providers, install the GitHub App, and create a pipeline. It does not validate provider-console settings or live webhook delivery.

Use an identity with the deployment permissions listed in step 1. Review [costs and cleanup](#costs-and-cleanup) before `--apply`: storage, backups, secrets, logs, traffic, and builds can incur charges. `npx cdk destroy` retains the DynamoDB table, frontend S3 bucket and both webhook queues; the configuration secret and bootstrap resources also remain. Review and remove retained resources separately when their data is no longer needed.

The guided command manages the default `ReleaseStride` installation only. Maintainer environments continue to use the separate [environment guide](aws-environments.md). The individual steps below remain available for manual installation and troubleshooting.

## 1. Check prerequisites and account

Use Node.js 26+, npm, Git, and AWS CLI v2. Docker is not required.

```bash
cd /path/to/release-stride
export AWS_PROFILE=your-existing-profile
export AWS_REGION=ap-southeast-2
aws sts get-caller-identity
aws configure get region
node --version
git --version
```

Confirm the returned account is the AWS account where you intend to install ReleaseStride. Use a deployment identity allowed to create CloudFormation stacks, IAM roles/policies, Lambda, API Gateway, CloudFront, S3, DynamoDB, CodeBuild, SQS, CloudWatch alarms/logs, and Secrets Manager resources, and pass the generated service roles. Runtime roles are created by CDK with resource-scoped permissions. You do not need to change your existing AWS access keys or put them in application files.

Create an AWS Budget alert appropriate for your account before leaving the app running. This is a low-idle-cost architecture, not a guarantee of zero cost or Free Tier eligibility. Budget alerts notify you; they do not impose a hard spending cap.

## 2. Install, test, and build

```bash
npm ci
npm run typecheck
npm test
npm run build
```

`dist/web` contains the frontend; `dist/api` contains Lambda code; `dist/worker` contains the Git worker and CodeBuild buildspec. Always rebuild before deployment so CDK uploads current artifacts.

The API Lambda uses Node.js 26. Build and validate runtime upgrades with Node.js 26 before deploying. Redeploy existing stacks to apply the runtime change; editing this repository alone does not update AWS. The CodeBuild Git worker uses Node.js 22 independently of Lambda's runtime support schedule.

## 3. Create the app configuration secret

Use your own admin email and Google Workspace domain:

```bash
npm run configure -- --admin-email you@your-company.com --google-domain your-company.com
```

For a personal Gmail account, omit `--google-domain` and put approved people in `allowedEmails`; the initial admin email is admitted automatically. Do not use `gmail.com` as an enterprise domain.

This command creates **`release-stride/config`** in Secrets Manager, including a generated session secret. It leaves provider fields blank until the app's URL is known. If the secret already exists, it is preserved. Edit existing configuration in Secrets Manager instead of rerunning this command to change it.

The secret's fields are:

| Field | Value |
| --- | --- |
| `appUrl` | Filled by the post-deployment script with the CloudFront URL |
| `authSecret` | Generated; keep it private and stable; rotating it ends existing sessions |
| `adminEmails` | Bootstrap administrator email list; installation requires only one person |
| `allowedEmails` | Array of approved developer emails; required for GitHub developers |
| `allowedGoogleDomain` | Optional Google Workspace hosted domain |
| `googleClientId`, `googleClientSecret` | Google OAuth web client credentials |
| `githubClientId`, `githubClientSecret` | Separate GitHub OAuth App credentials for sign-in |
| `githubAppId`, `githubPrivateKey` | GitHub App credentials for repository operations |
| `githubWebhookSecret` | Random shared secret for GitHub push webhook signatures |

The app rechecks admission from this secret on API requests, with a configuration cache of up to 60 seconds. Admin roles also include grants stored in DynamoDB; use admin-only Setup to grant privileges to an existing signed-in user. Keep the bootstrap administrator configured. A pipeline's member list is a second access check; being in a Google domain alone does not grant access to every pipeline.

## 4. Bootstrap and deploy

```bash
npx cdk bootstrap
npm run deploy
```

CDK will show the IAM changes it needs before deployment. Keep `AWS_PROFILE` and `AWS_REGION` exported so deployment and the subsequent SDK command that updates `appUrl` use the same account and region.

Bootstrap is normally once per account/region. It creates CDK's asset bucket and deployment roles. The deploy creates the application's services and writes resource outputs to `dist/outputs.json`. CloudFront provisioning can take several minutes. [AWS CDK bootstrap guide](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html).

After deployment, the script prints:

```text
App: https://EXAMPLE.cloudfront.net
Google callback: https://EXAMPLE.cloudfront.net/api/auth/callback/google
GitHub callback: https://EXAMPLE.cloudfront.net/api/auth/callback/github
```

If CloudFormation succeeds but the post-deploy update fails, fix the CLI credentials and run:

```bash
node scripts/set-app-url.mjs
```

The sign-in page will not have usable providers until the next steps are complete.

## 5. Configure Google / Google Workspace sign-in

1. In Google Cloud Console, select/create a project and configure the Google Auth Platform consent settings.
2. For your enterprise Workspace, select the internal audience if available and appropriate for your organization's policy. For an external app in testing, add your permitted test users.
3. Create an OAuth client of type **Web application**.
4. Add the exact deployed Google callback from step 4 as an authorized redirect URI. If the UI asks for an authorized JavaScript origin, use the app origin without a path.
5. In AWS Secrets Manager, open `release-stride/config`, retrieve/edit its value, and set `googleClientId` and `googleClientSecret`. Preserve the other keys, especially `authSecret` and `appUrl`.
6. Ensure `adminEmails` includes the verified email you will use. Set `allowedGoogleDomain` to your Workspace domain, or use `allowedEmails` for individual admissions.

The app asks for `openid email profile`, requires a verified email, and validates the hosted-domain claim for domain-wide admission. A Google Workspace administrator may need to approve the OAuth application. [Auth.js Google setup](https://authjs.dev/reference/core/providers/google).

For real local OAuth development, register `http://localhost:5173/api/auth/callback/google` as an additional redirect URI. The local server uses `.env`'s `APP_URL`; do not replace the deployed `appUrl` with localhost.

## 6. Configure optional GitHub sign-in

1. In GitHub **Settings → Developer settings → OAuth Apps**, create an OAuth App for user sign-in.
2. Set its Homepage URL to the deployed app origin and Authorization callback URL to the GitHub callback from step 4.
3. Store its client ID and client secret as `githubClientId` and `githubClientSecret` in `release-stride/config`.
4. Add developers' verified GitHub email addresses to `allowedEmails`. Admin addresses in `adminEmails` are admitted automatically. GitHub-only users do not gain access through `allowedGoogleDomain`.

This OAuth App requests `read:user user:email`; it does not request repository write access. Use a separate OAuth App for localhost if you need local GitHub authentication with a different callback. Google sign-in alone is sufficient if your team uses Workspace.

## 7. Configure the GitHub App for repositories

Repository access is independent of which provider a user signs in with.

### Guided GitHub App registration

For a new installation, the registration helper prepares the repository permissions, event subscriptions and webhook URL using [GitHub's App manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). Deploy first so the configuration secret contains the deployed `appUrl`. Use the AWS profile and region for that installation:

```bash
export AWS_PROFILE=your-existing-profile
export AWS_REGION=ap-southeast-2
npm run register:github -- --organization YOUR_ORG
npm run register:github -- --apply --organization YOUR_ORG
```

Omit `--organization` for repositories owned by your personal GitHub account. The helper creates a **private** App; register it under the organization that owns your organization repositories. Maintainers can add `--environment dev|qa|stage|prod` to target the corresponding configuration secret; `AWS_REGION` overrides that environment's default region.

The first command reads configuration and prints the actual secret ARN/account, region, deployed origin, intended App owner and requested permissions. Review these before running `--apply`. Existing App IDs or private keys, including incomplete pairs, block registration so the helper cannot replace an existing integration. An initial generated webhook secret alone does not block registration; GitHub's generated webhook secret replaces it when credentials are saved.

With `--apply`, open the printed `http://127.0.0.1:PORT/register/...` link in a browser **on the computer running the command**. Keep the command running. The page submits the manifest to GitHub; review its name and create the App under the intended account. Choose a unique App name if GitHub requests one. The temporary local listener receives the callback, validates its state, and closes after one accepted callback or a ten-minute timeout. Remote shells and headless runners should use the manual procedure below. Cancel with Ctrl+C.

The helper saves `githubAppId`, `githubPrivateKey` and `githubWebhookSecret` directly to Secrets Manager. It does not print credentials, download a key file, or change Google/GitHub sign-in credentials. It requests the permissions listed in the manual procedure, excluding optional Workflows write permission. Repository access remains separate from app sign-in; configure at least one sign-in provider in steps 5–6.

Your AWS operator needs `secretsmanager:GetSecretValue`, `secretsmanager:PutSecretValue` and `secretsmanager:UpdateSecretVersionStage` on the selected secret, plus the applicable KMS permissions if it uses a customer-managed key. No additional application runtime IAM permissions are needed. Credential storage preserves unrelated JSON fields and uses a conditional [version-stage switch](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_UpdateSecretVersionStage.html) to refuse overwriting a concurrent configuration update. Avoid editing configuration while registration runs.

After the terminal confirms storage, follow its GitHub installation link, select only the required repositories, and record the installation ID from the installation settings URL. Allow up to 60 seconds for the application configuration cache to refresh. Continue with step 8, then check **Pipeline details → Check GitHub integration** and **Recent deliveries** as described below. Registration does not install the App, test delivery, change repository merge settings, or bypass reviews and branch protections.

If registration or storage fails, inspect the owner account's GitHub App settings before rerunning; creation may already have succeeded. For an existing App, finish the manual procedure with its App ID, a newly generated key and a webhook secret set identically in GitHub and Secrets Manager. If storage reached the staging step, a `registration-...` labeled secret version retains the generated credentials for recovery. An AWS operator can inspect that version privately and copy only the three GitHub App fields into the current configuration, preserving newer edits; do not promote the whole older version over those edits. Remove the temporary label after recovery. If `AWSCURRENT` switched but its response was lost, inspect the current configuration and App before changing anything. A cleanup-only warning means storage succeeded and only the temporary version label needs removal. Never paste secret versions into issue reports or logs.

### Manual GitHub App registration

Use this procedure for existing Apps, remote/headless setup, or recovery.

1. In GitHub **Settings → Developer settings → GitHub Apps**, create an app. Use the deployed origin as its Homepage URL. You do not need user OAuth or a setup redirect for this repository integration.
2. Enable **Active** webhooks. Set the Webhook URL to `https://YOUR_APP_ORIGIN/api/webhooks/github` (use your deployed hostname), keep SSL verification enabled, and set a strong random webhook secret. Store that exact value as `githubWebhookSecret` in the existing `release-stride/config` Secrets Manager JSON, preserving the other fields. New configuration secrets include a generated value; existing installations must add one. Do not use the OAuth client secret or App private key here. Configuration changes can take up to 60 seconds to refresh.
3. Set repository permissions: **Contents: Read and write**, **Pull requests: Read and write**, and **Administration: Read and write** (for repository collaborator invitations), **Checks: Read-only**, and **Commit statuses: Read-only** (for promotion readiness diagnostics). Approve the updated permissions on each existing app installation before adding pipeline members or viewing live readiness diagnostics. For deployment tracking, also grant **Deployments: Read-only** and **Actions: Read-only** and approve them on existing installations; promotions still work without these two diagnostic permissions. Under **Subscribe to events**, select **Push**, **Pull request**, and **Branch or tag deletion**. **Metadata: Read-only** is automatically included. Do not request organization administration or permission to bypass branch rules.
4. If you intentionally need to promote changes to `.github/workflows`, additionally grant **Workflows: Read and write**. Without it, GitHub can reject those pushes; ordinary application changes need only the preceding permissions.
5. Save the app and note its numeric **App ID**. Set `githubAppId` in Secrets Manager. This is not the client ID or installation ID.
6. Generate/download the app's PEM private key to a private location outside this repository, then run:

   ```bash
   node scripts/set-github-key.mjs /absolute/path/to/downloaded-private-key.pem
   ```

   The helper stores the key as a JSON string in Secrets Manager without printing it. Keep the downloaded key private; do not commit it.

7. Choose **Install App**, select your GitHub account/organization, and grant access only to the repositories you want the pipeline to manage.
8. Note the numeric **installation ID** in the installation settings URL. Pipeline creation can find this ID from owner/repository using **Find App installation**; manual entry remains available.

After deployment, check the GitHub App's **Advanced → Recent deliveries**: a ping should return HTTP 200. Create a work item, fetch/check out its branch in your editor, commit a change and push. Confirm the push delivery returns **202**, then check **Durable webhook deliveries** in integration health for a **processed** receipt and confirm a PR opens into the first stage. A 202 confirms queue acceptance only. Initial branch creation without new commits does not open a PR. The board refreshes automatically; use **View Pull Request** on the card after processing.

The receiver verifies the raw-body HMAC-SHA256 signature before processing push, pull request, and deletion events and matches repository and installation ID. [GitHub webhook signature validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries). Repeated deliveries reuse existing PRs, including closed PRs, and do not reopen them. Inactive pipelines and discarded work are ignored.

Live processing runs asynchronously through the durable FIFO queue and a separate Lambda processor. Failed processing retries up to five queue receives before dead-letter recovery; managers can inspect receipts and request retries from integration health. For receiver failures or uncertain queue acceptance, inspect API logs and **Redeliver** from Recent deliveries after repair. Reprocessing re-discovers a PR created before an interrupted database save. See [durable webhook rollout and recovery](#durable-webhook-processing-and-recovery) for queue configuration, retained receipts, timeout handling and redrive. Payloads above 5 MB are rejected. The credential-free local simulation remains synchronous and does not test AWS queuing.

The worker requests short-lived installation tokens via Octokit. Its Git remote URL does not contain a token; an askpass helper supplies the token only during Git operations. [GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app), [installation repository selection](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party).

## 8. Prepare a repository and create a pipeline

Use a test repository for the first run. For the default stages, ensure the final branch `main` already exists and contains an initial commit. Pipeline creation preserves existing stage branches and creates missing branches in reverse order: `staging` from `main`, `uat` from `staging`, then `integration` from `uat`. Each missing branch uses the current head of its immediately next configured stage. For a different stage order, the same rule applies; the final configured branch must exist. Empty repositories must first be initialized in GitHub.

In repository settings:

- Enable **Allow squash merging**.
- Disable **Allow merge commits** and **Allow rebase merging**. Pipeline creation checks this configuration.
- Protect every stage branch. Require a PR, appropriate reviewers, passing checks, and branches to be up to date before merging; block force pushes and deletion. Configure required checks for every stage, not just `main`. The app leaves these policies to GitHub.
- Keep the GitHub App off bypass lists. It pushes feature/promotion branches and opens PRs; humans merge through normal protections.
- Ensure your GitHub plan supports the rules/checks you need, particularly for private repositories. Configure your repository's CI validation before relying on “ready” cards as a release gate.

Pipeline creation reports recovery steps for repository authentication, installation/repository selection, forbidden or rate-limited access, and failed stage-branch reads before a pipeline exists. A GitHub 404 can hide inaccessible resources; check both the repository spelling and App installation selection. Repository identity and complete squash-only merge settings must be verified before any stage branches are created. Read failures do not trigger branch creation. Keep reviews, checks and protections enabled; never grant bypass access to resolve a setup error.

If branch setup fails partway through (permissions, rules, or timeout), branches already created remain in GitHub. Correct the issue and retry pipeline creation; the app reuses existing branches without resetting them.

Open the app and sign in with your admin email. Allow up to 60 seconds after secret changes. Choose **New pipeline**, enter the repository as `owner/repository`, choose **Find App installation** to fill its installation ID (or enter it manually), then add member emails and stage order. The administrator-only lookup reads the configured repository App installation using [GitHub’s repository installation endpoint](https://docs.github.com/en/rest/apps/apps#get-a-repository-installation-for-the-authenticated-app). For missing access, choose **Need to install or configure repository access?** in New pipeline or the first-run checklist. This reads the authenticated repository App identity and offers **Open GitHub App installation** in a new tab. Select the repository owner and only the required repositories in GitHub; for existing installations use Configure. An organization administrator may need to approve the request. Return to the form and retry **Find App installation** after approval. These helpers do not install the App or change repository access themselves; missing installations, suspended access, credentials and transient failures include recovery guidance. Keep reviews, checks and branch protections enabled. Demo results are labeled simulated. Changing the repository clears the previous ID; pipeline creation still verifies repository identity, squash-only settings and branch access. You can create multiple pipelines, including different installations/repositories.

Before saving, choose **Check repository and stages** to verify repository identity, read access and squash-only settings. Review which stage branches would be kept and which would be created from their next stage. This optional check creates no branches or pipeline records. It does not verify write permissions, branch protections or webhook delivery. **Create pipeline** reads GitHub again because branches and settings can change. Demo and preview assume the final stage branch exists and show a labeled example plan. No new AWS or GitHub permissions are required for the check.

Developers must have their own GitHub access to clone/push branches and resolve conflicts. Google app sign-in alone does not grant GitHub repository access.

## 9. Verify the complete workflow

Administrators can open **First-run checklist** beside **+ New pipeline** or from **User profile options**. It tracks the selected pipeline using configuration and stored records, with **Refresh checklist** to read new progress. Follow the [first release walkthrough](first-release.md) for a disposable example repository, a downloadable minimal CI workflow, and the effect of each action. Recorded credential/PR presence does not verify provider callbacks, permissions, or webhook delivery.

The checklist's **Sign-in setup diagnostics** reports Google and GitHub separately as missing, incomplete, or present, plus whether configured `appUrl` matches the runtime origin used for callback URLs. It provides corrective steps for credentials, callbacks, and verified-email admission without returning credential values, configured URLs, or email lists. A missing optional provider is fine when another is configured. Providers with incomplete or blank credential pairs are omitted from sign-in. Demo diagnostics are labeled simulated. These checks do not contact the provider or validate credentials; test a fresh sign-in after changes and allow up to 60 seconds for configuration caching. If no administrator can sign in, repair configuration using steps 5–6 and the troubleshooting table below; this administrator-only panel cannot recover a locked-out installation.

1. Sign in as a pipeline member. Create a work item, for example `WI-101`, type Feature, title “Add customer preferences”. Confirm its branch exists in GitHub.
2. Make a small change on that branch and push it. Confirm the signed push webhook opens a development PR into the first-stage branch automatically.
3. Confirm the branch name follows `work/000001` (the app assigns the next number) and the card starts in In Progress. Complete the required GitHub reviews/checks, then choose **Promote to next stage** from the card menu or select the card and choose **Promote selected**. Confirm the app squash merges its development PR, moves the card into the first stage (Integration by default), and queues a promotion PR for the next configured stage (UAT by default) in CodeBuild.
4. Sign in as an administrator, open **Manage members**, and assign an existing member as a release manager. As admin or that release manager, open **Promotions** and follow **Review PR** to the prepared next-stage PR. Inspect its diff and complete required GitHub reviews/checks.
5. Choose **Merge & promote** in **Promotions**, or select the complete group on the board and choose **Promote selected**. Confirm the app merges the PR, advances the cards, records Activity history, and prepares the following stage PR. Repeat through the final stage. If GitHub blocks a merge, resolve the missing reviews/checks or conflict and retry. For a PR merged directly in GitHub, use its webhook or **Reconcile GitHub** to recover the state, then Promote to prepare the next PR.
6. To test conflicts, use a disposable repository: make conflicting edits to the same line in the source work item and destination stage. Promote; confirm conflicting paths are displayed. Choose **Request resolution**.
7. Sign in using the affected work item's original provider identity. Confirm the request shows the target stage, branch, remaining commits, and admin instructions. Apply the remaining commits on the promotion branch, resolve locally, push, and choose **Submit resolution**. Review its PR and complete required checks, then choose **Merge & promote** as admin or release manager.
8. With no active promotion, deactivate the pipeline. Confirm users can read its board but cannot create, sync, resolve, or promote changes. Reactivate it when needed.

## 10. Update the app

```bash
export AWS_PROFILE=your-existing-profile
export AWS_REGION=ap-southeast-2
npm ci
npm run typecheck
npm test
npm run build
npm run deploy
```

Secrets are read at runtime and are not embedded in frontend assets or the CloudFormation template. Secret-only changes need no CDK deployment; cached values refresh within 60 seconds. Avoid changing provider registrations during an active sign-in flow.

## Integration health and diagnostic reports

As an administrator or pipeline release manager, open **Pipeline details → Check GitHub integration**. Inactive pipelines can also be inspected. **Refresh integration health** reads a new snapshot; it does not edit settings, create branches, open or merge PRs, acknowledge alerts, or advance work items. Ordinary members cannot access this endpoint or its report.

The checks cover:

- GitHub App credential presence, separately from user OAuth sign-in, and webhook secret presence. Secret presence does not verify its value against GitHub.
- GitHub App webhook configuration: the exact callback URL must match the configured `appUrl` plus `/api/webhooks/github`, payload format must be JSON, and SSL verification must be enabled. These are independent read-only checks using [App JWT authentication](https://docs.github.com/en/rest/apps/webhooks#get-a-webhook-configuration-for-an-app). Missing/invalid `appUrl`, incomplete responses and unavailable reads remain unknown. Returned URLs, masked secrets and raw errors are never included in the panel or report. A passing configuration does not verify delivery or the **Active** toggle, which GitHub does not expose in this response; verify Active manually and send a test push. This App has one webhook URL shared by its installations, so check the intended deployment before editing App settings.
- The configured installation's existence/suspension, approved Contents, Pull requests, Administration, Metadata, Checks and Commit statuses permissions (plus optional Deployments/Actions read access for deployment tracking), and Push/Pull request/Branch or tag deletion subscriptions. Installation metadata is read with App authentication; repository and branch reads use installation authentication ([GitHub installation endpoint](https://docs.github.com/en/rest/apps/apps#get-an-installation-for-the-authenticated-app)).
- GitHub webhook delivery summaries, read using the [App delivery-list endpoint](https://docs.github.com/en/rest/apps/webhooks#list-deliveries-for-an-app-webhook) with App JWT authentication. One request inspects at most 20 recent App-wide attempts and matches the verified repository ID, configured installation and supported event types. The newest matching attempt reports its timestamp and HTTP result with recovery guidance for rejected requests, redirects or connection failures. Unavailable/incomplete reads, ambiguous simultaneous outcomes and no match remain unknown; busy Apps may have matching attempts outside this window. A 2xx response establishes HTTP acceptance only, not signature verification, app processing or complete delivery. The check never requests raw delivery details or triggers redelivery; repair the cause and redeliver manually in GitHub.
- Access to the configured repository, active/squash-only merge settings, and every configured stage branch. Branch numbers follow the board's stage order. Checks use bounded read requests and retain unknown results for unavailable reads; a missing repository does not establish that all its branches were deleted. Grant checks report approved permission levels without trying writes. Optional Workflows permission and the effect of organization policies or branch rules must still be verified for the intended operation.
- Stage protection, using the `protected` flag from the same [branch reads](https://docs.github.com/en/rest/branches/branches#get-a-branch). Each numbered stage reports protected, an unprotected warning, or unknown. Both repository identity and the exact branch name must match before reporting protection; redirects, missing flags, denied reads and transient failures stay unknown. The flag alone does not verify review or CI requirements.
- Stage approving-review counts, named required status checks, code-owner approval, stale-review dismissal, latest-push approval and required conversation resolution from [classic protection](https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection) and [active branch rules](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch). The required workflows result uses active branch rules, which include applicable organization rules and exclude evaluate/disabled rulesets. Passed means a requirement was observed, with the largest observed count shown for approving reviews. Warning means the relevant sources were complete and showed no such requirement. Unknown means the observed evidence was unavailable, malformed or partial. A protection 404 remains ambiguous for reviews, status checks, code-owner approvals, review freshness and required conversation resolution. Missing or malformed review freshness flags remain unknown. Stale-review dismissal removes prior approving reviews after new reviewable commits; latest-push approval requires approval of the most recent reviewable push by someone other than its pusher. Inspect both separately: dismissal alone does not establish a positive approval count, and neither diagnostic proves a current PR has approval. The conversation resolution result describes the stage rule. Check the pull request in GitHub for unresolved conversations. A missing or malformed classic flag or pull-request rule parameter leaves that source unknown. Required workflow results can still be reported from a complete rules response. Each verified stage uses two existing read-only requests, run concurrently with four-second timeouts, and inspects one page of up to 100 rules. A full page or next-page link cannot establish absence. Restore existing Administration read and Metadata read access, check GitHub availability and rate limits, then retry unknown results. Rule/check names, workflow paths and repository IDs, ruleset sources, bypass actors and provider errors are omitted from the API and report.
- The latest recorded matching signed branch Push, Pull request or deletion event and its processing outcome. Recording starts before PR discovery/reconciliation and finishes as processed or failed; incomplete handlers remain unconfirmed. This evidence begins after this version is deployed. Pings, ignored events, invalid signatures, other installations/repositories and inactive pipelines do not establish a matching delivery. This summary retains only the latest observation per pipeline; older handlers cannot overwrite a newer observation's outcome. The separate **Durable webhook deliveries** section shows up to 20 retained processing receipts and their retry controls.
- The timestamp and count of outstanding alerts from existing GitHub reconciliation. Health checks do not run reconciliation or change its snapshot.

Review the target branch’s CODEOWNERS file for file coverage, applicable rulesets for workflow details, and bypass permissions and other merge rules in GitHub. Keep the GitHub App out of bypass lists. Refresh after changes because snapshots can become stale. Demo flags and requirements remain unknown. Mocked API, concurrent-read and UI/report tests cover this behavior. Live GitHub inspection remains unverified.

No matching delivery is **unknown**, rather than proof of a broken webhook: a quiet repository may have no recent events. Push a small test change, refresh health, and inspect **GitHub App settings → Recent deliveries** for the exact callback URL, event, installation/repository selection, response, and secret configuration. A processed receipt proves only that recorded handler finished, not that every event arrived. Manual reconciliation is not webhook evidence. If processing failed, restore GitHub access and inspect processor logs and the delivery history; automatic queue retries may already be pending. Managers can request **Retry failed delivery** after reviewing the receipt. For receiver failures, inspect API logs and redeliver in GitHub after repair. Use **Reconcile GitHub** to recover missed state. An unchanged processing receipt may indicate an interrupted attempt; inspect the queue and dead letters before recovery. The diagnostic checks remain read-only; the separate retry action queues processing as described in [durable webhook recovery](#durable-webhook-processing-and-recovery).

For missing or revoked access, ask the repository/organization administrator to restore installation access or approve updated App permissions. Verify selected repositories and App/installation IDs; check GitHub availability/rate limits for unknown results. Restore missing stage branches from a reviewed baseline. Keep repository reviews, required checks, protections and merge rules enabled; a passing diagnostic snapshot does not authorize bypasses or guarantee that promotion will succeed.

**Download redacted report** saves a versioned JSON file containing fixed check labels/results/guidance, simulation status, timestamps, the latest event type/outcome and reconciliation alert count. It omits repository/branch/pipeline names, installation IDs, people/emails, commit SHAs, PRs, URLs, webhook bodies/headers, raw errors and configuration credentials. Review the report before attaching it to an issue. It is downloaded locally; the app does not upload it or retrieve raw GitHub/AWS logs. Demo reports explicitly say simulated and make no GitHub requests.

Deploy the CDK stack, API, webhook processor and frontend together. The durable queue adds AWS resources and runtime permissions described below; GitHub permissions and configuration secret fields are unchanged. Existing records need no migration, and only new delivery/history rows receive an expiry. Existing installations have no recorded webhook evidence until a matching event arrives after deployment. Diagnostic checks and downloaded reports do not themselves change GitHub settings or release progress.

## Troubleshooting and worker recovery

| Symptom | Check |
| --- | --- |
| No sign-in providers | Client IDs/secrets are populated; wait for the cache to expire |
| Redirect URI mismatch | Exact scheme, domain and callback path in the provider registration; verify `appUrl` |
| Access denied after sign-in | Verified email, `adminEmails` / `allowedEmails`, and Google hosted domain |
| Pipeline missing for developer | Exact email is also in that pipeline's member list |
| Repository validation fails | Correct installation ID, selected repository, existing final branch, squash-only settings |
| Branch creation fails | GitHub App Contents write permission, archive status, branch creation rules |
| Promotion queued | Project runs one worker at a time; inspect the CodeBuild queue |
| Worker failed/timed out | Inspect CodeBuild status and repository; reconcile before canceling |
| Repeated/empty cherry-pick | Change may already be present in target; the worker fails closed |
| Promotion says GitHub access denied for workflow files | Add Workflows permission only if those changes are intended |

Resource names are in `dist/outputs.json`. Use CloudWatch Logs for API failures and the CodeBuild project's build history for worker status. The app deliberately omits Git stderr and credentials from its error messages.

Promotions reserve their selected work items, not a destination stage. A and B can both prepare UAT → Staging PRs and wait for review independently. Only overlapping selections are blocked. Actual app-initiated merges are coordinated per repository branch, including pipelines sharing that repository. If A merges first, B is compared with the latest target before merging; a stale branch is updated and Promote asks the reviewer to wait for fresh checks and any required reviews before retrying. Update conflicts retain the promotion for manual resolution in GitHub. Worker preparation may still queue behind the installation’s CodeBuild concurrency limit; awaiting PR review does not occupy a worker.

Deploy the API, webhook processor, worker and frontend together. Existing promotion-owned pipeline `LOCK` and stage `LOCK#<stageIndex>` records are transferred atomically to `CLAIM#<itemId>` reservations when a promotion operation starts, retaining the original promotion owner and saved item/promotion versions. Do not start new promotions during the coordinated deployment. Unknown legacy operations remain exclusive for investigation. No manual lock deletion or new AWS permissions are required. After reservations are created, do not roll back to a server that only understands pipeline or stage locks: finish or cancel active promotions with this version before a coordinated rollback. Verify upgrade and independent PRs into the same stage in a disposable installation before production rollout.

Open **Promotions → Worker recovery** or **Pipeline details → Inspect lock and worker** as an administrator or pipeline release manager. Choose the promotion to inspect when several PRs are active, including multiple PRs into one stage. The dashboard reads that promotion’s reservation owner (promotion ID), saved promotion state/requester, last app progress, CodeBuild state/phase and timestamps, and a CloudWatch log link when available. Use **Refresh worker status** for a new snapshot. Log links require your AWS console access; the app does not retrieve or display raw build logs or environment variables. Demo results are labeled simulated.

The dashboard reads the existing `codebuild:BatchGetBuilds` permission; no new AWS permission is required. It verifies the returned build ID, configured project, `PIPELINE_ID`, and `PROMOTION_ID`. Termination requires a known terminal build status and `buildComplete=true` ([CodeBuild build fields](https://docs.aws.amazon.com/codebuild/latest/APIReference/API_Build.html)). Missing IDs, missing or mismatched executions, AWS access failures, and incomplete status retain the lock and disable cancellation. For older workers, app progress can be unavailable; after redeployment, new workers record progress at repository preparation, commit application, branch push, and terminal app state. A timestamp is not a heartbeat or proof that a worker stopped.

For queued/running jobs whose verified worker has ended with FAILED, FAULT, STOPPED, or TIMED_OUT, use **Reconcile worker** to record failure while keeping the lock. Inspect the remote promotion branch and PR, then use **Cancel promotion** in the dashboard or **Cancel** in Promotions. The API checks termination again, refuses merged PRs, closes unmerged promotion PRs, resolves open conflict requests, and atomically releases only its item reservations with its saved cancellation. A concurrent edit or changed lock prevents the transaction; refresh and inspect again. Existing promotion actions remain available and enforce the same termination checks.

Short merge/edit locks are separate from durable item reservations and are released in normal success/error paths. A terminated API invocation can leave an operation mutex behind. Inspect the owning API invocation and live GitHub state before operator recovery; never clear an uncertain Git operation merely because a timestamp is old. The worker dashboard recovers CodeBuild-backed promotion reservations, not orphaned API merge mutexes.

If the worker still runs, wait and refresh. An AWS operator can stop a stuck execution in the CodeBuild console, then wait for completion before reconciling; the app does not stop builds or release locks based on age. If a worker succeeded without recording a terminal app state, use the recovery helper below to find/recover its PR instead of marking it failed blindly. Orphaned locks without a saved promotion require operator investigation; the dashboard does not delete them. Inactive pipelines remain inspectable, but must be reactivated before recovery actions.

If CodeBuild started but the start response was lost, or a PR was created before its number could be saved, find the execution in CodeBuild. Match its `PIPELINE_ID` and `PROMOTION_ID` environment overrides to the app's promotion. Inspect the remote promotion branch and PR, then use this recovery helper after the build is terminal:

```bash
export AWS_PROFILE=your-existing-profile
export AWS_REGION=ap-southeast-2
export TABLE_NAME='table-name-from-dist-outputs'
export CONFIG_SECRET_ARN='secret-arn-from-secrets-manager'
node --import tsx scripts/recover.ts --pipeline PIPELINE_ID --promotion PROMOTION_ID --build 'PROJECT_NAME:BUILD_UUID'
```

The helper verifies the build belongs to this promotion and has stopped. It reattaches an existing open/merged PR, or records a terminal failure. It keeps only that promotion’s selected work items reserved until the admin completes or cancels the job in the app. Do not directly delete the DynamoDB lock while a worker may be running.

### Failed work-branch recovery

A feature-branch creation timeout can leave a work item in `creating` or `failed` even if the branch exists remotely. For a `failed`, unmerged item, its owner or a release manager can choose **More actions → Retry branch creation**. Repair repository access/Contents write and Pull requests read grants first, then review the branch name. Retry checks the repository identity, current first-stage baseline, missing branch and absence of any PR history before creating that same branch. A successful retry uses the current baseline and retains the card, owner and dependencies. Creation never overwrites a ref, adopts an existing branch, opens/closes PRs, or bypasses repository review/check requirements. Inspection errors retain the failed card; a create attempt records its actor and outcome atomically with the terminal state. Refresh after errors before retrying with the new saved version.

If the branch or any PR history exists, inspect its commits, authors and PRs privately in GitHub. Do not assume an existing branch belongs to the failed item, even when its head equals the baseline. This version cannot safely attach it automatically. Preserve that branch and history; after confirming there is no merged work, an operator/owner may deliberately discard the failed card and create replacement work, transferring any intended changes through normal reviewed Git work. Do not delete a branch to make retry pass.

If the card remains `creating`, a save response may have been lost or an invocation interrupted. Inspect API invocation/log outcomes and live GitHub state, including the exact saved branch and PR history. The app does not retry `creating` items or release locks based on age. Investigate orphaned development-stage operation locks using the guidance above; do not clear a lock while its invocation or Git request could still run. Operator state repair requires a reviewed recovery procedure and conditional versions; this feature does not provide a force-unlock or force-adopt shortcut.

Deploy API and frontend together through the normal release workflow. This reuses existing DynamoDB transactions, scoped operation locks and GitHub App permissions. No CDK, IAM, secret, queue or schema changes are required. Existing failed records are eligible under the same checks; existing `creating` records and queued/running promotions are left alone. Finish active retry invocations and investigate any `creating` state before a coordinated rollback. Older code can read the unchanged records but will not offer retry.

Live verification remains unverified. After an authorized deployment to **development**, use only a disposable repository and test accounts: cause a work-branch creation failure using a temporary rule scoped to its numbered work branch, restore the rule, then retry as owner and release manager. Confirm the same card/branch/dependencies, current baseline and Activity actor, then push a change and complete its normal reviewed development PR. Confirm another member is denied. Use two sessions on a failed item to verify only one retry succeeds; refresh both. In separate failed items, create the expected branch externally or leave closed/merged PR history and confirm retry refuses without changing GitHub or the card. Rehearse unavailable access, an uncertain create response and interrupted persistence in a controlled disposable installation; verify the branch is retained, duplicate retries do not overwrite it and `creating`/locks require investigation. Never use production data or modify production permissions to induce these failures.

Repeat these checks in **QA** with its separate App, credentials, webhook endpoint and repository before requesting staging approval. After staging deployment, validate the same recovery and normal promotion/check behavior with staging resources; obtain explicit production approval before production rollout, then verify normal creation and diagnostics there without injecting failures. Offline synthesis and mocked/simulated tests do not verify these live steps.

## Costs and cleanup

There are no always-running app servers, database instances, load balancers, or NAT gateways in this stack. Check current [Lambda](https://aws.amazon.com/lambda/pricing/), [DynamoDB](https://aws.amazon.com/dynamodb/pricing/), [CodeBuild](https://aws.amazon.com/codebuild/pricing/), [CloudFront](https://aws.amazon.com/cloudfront/pricing/), [SQS](https://aws.amazon.com/sqs/pricing/), [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/), and [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/) prices for your region and account. Secrets storage, DynamoDB point-in-time recovery/storage, S3 storage, logs, traffic, requests, and build minutes may incur charges. No fixed monthly estimate is promised.

To remove the application infrastructure, inspect the stack/resources and then run:

```bash
npx cdk destroy
```

**The DynamoDB table, frontend S3 bucket and both webhook queues are retained deliberately.** The imported configuration secret and CDK bootstrap resources are also not deleted by this command. Retained resources can continue to cost money; inventory them and remove them separately only when you no longer need their contents. Git branches, PR history, GitHub App installations, OAuth clients, and downloaded PEM keys are outside the CDK stack and need separate cleanup if you retire the app.

## Organization setup and pipeline access

One administrator is sufficient at installation. Sign in and open **Setup** to set the organization name and an optional HTTPS logo URL. Leave the URL blank to use the ReleaseStride symbol. Setup also lists existing signed-in users and lets an administrator grant admin privileges. These grants do not change OAuth admission rules.

All administrators can release any pipeline by default. Open **Manage Pipeline** to select existing users, paste multiple member emails before their first login, and designate pipeline members as release managers. Click **Add emails** then save to grant app sign-in access. Google or GitHub must verify the exact saved email. Members appear immediately as awaiting first sign-in, and approved emails in configuration also appear in the picker. No invitation email is sent: share the app URL. A GitHub username is optional for app sign-in but required to configure repository write access. Release managers can manage membership, delegate release management, promote work, verify releases, and change pipeline activation. They cannot access Setup or grant organization admin privileges. Changes use optimistic version checks; refresh the page before retrying a stale edit.

Existing pipelines need no stage migration. In Progress is a virtual column before the first configured Git stage; existing branch names remain valid. New work items use app-wide automatic branch numbers such as `work/000001`; reference keys may repeat. DynamoDB allocates each number atomically, and failed attempts may leave gaps. Numbers persist across deployments and are never recycled. A pre-existing external branch name collision fails safely. Development discard closes open PRs into the first stage and retains the Git branch. Merged work cannot be discarded through this action.

For failed branch creation, discard retains any existing remote PRs because the branch may belong to another change. The app checks all matching PR pages for merged work before discarding.


## Account access and recovery

Administrators use **Organization setup → App accounts and administrators** to review and confirm disabling/re-enabling an existing account, revoking all sessions for an email, or removing a saved administrator grant. Saved state is checked on authenticated requests; re-enabling requires fresh sign-in. Changes require the saved account version. See [account access behavior and limits](../README.md#account-access-and-session-revocation), including retained work ownership, pipeline release roles and GitHub repository access.

Keep at least one verified recovery administrator in `adminEmails` with working provider configuration. The app cannot disable or demote these configured administrators. An installation operator can add an email to that list to recover access even if its saved account is disabled; use **Enable account** to clear that saved flag before removing the email from recovery configuration. Secret edits refresh within 60 seconds. Session revocation itself reads the user record directly and does not wait for that configuration cache.

Deploy the API and frontend together. The additive `disabled` and `sessionVersion` user fields need no migration or new permissions. Existing JWTs without a generation remain valid at generation zero until an access action advances it. A rollback to older authentication code ignores revocation state; arrange equivalent access enforcement before any such rollback. These controls do not revoke provider or repository credentials, cancel already authorized operations, or reassign work. Verify live provider sign-in, revocation, disabled admission and recovery in a disposable installation before relying on this for offboarding. Local demo role cookies do not test live JWT revocation.

## GitHub reconciliation and drift alerts

For existing GitHub Apps, enable **Push**, **Pull request**, and **Branch or tag deletion** event subscriptions on the same signed webhook endpoint (`/api/webhooks/github`). Keep Contents and Pull requests access configured as above. Deploy the updated app, then choose **Reconcile GitHub** once for each existing pipeline to establish stage head baselines and recover missed external merges.

Verify in a disposable repository: squash merge a development PR directly in GitHub and confirm the card becomes ready; merge a promotion PR and confirm its cards advance. Close an unmerged PR or delete an unmerged work branch and confirm an alert appears; reopen/restore it and reconcile to clear the alert. Push an unrelated commit to a stage branch and confirm the movement alert persists across refreshes until a release manager reviews and acknowledges it. Required GitHub branch protections still apply. Reconciliation never resets branches or reopens PRs.

Accepted live deliveries now retry through the durable queue when GitHub is unavailable or app state changes concurrently. Use the delivery history and recovery steps below; use GitHub redelivery for receiver failures or **Reconcile GitHub** after restoring access. Inactive pipelines are not reconciled by webhooks, but release managers can manually check them. No scheduled polling or external notification channel is configured.

## Hotfix rollout and recovery

Deploy API, webhook processor, CodeBuild worker and frontend together before approving a pipeline hotfix route. The route defaults disabled. Optional pipeline policy, work-item hotfix metadata and backport promotion fields need no migration, CDK/IAM change, new secret, webhook registration or environment configuration. Runtime calls reuse existing repository Contents/Pull requests permissions, DynamoDB transactions and CodeBuild start/recovery permissions. Existing normal jobs retain their normal route; do not interrupt workers during a coordinated release.

Hotfix branch creation records its final-stage baseline before creating the ref. Failed/creating records and orphaned operation locks require operator inspection; normal development retry cannot safely adopt them. Backport worker-start uncertainty retains item reservations. Use the existing matching-build worker recovery, merged-PR reattachment and cancellation procedures above; never release a claim based on age or mark a canceled backport as propagated. Initial and backport Git merges do not establish deployment success or QA acceptance.

Plain rollback to a version without hotfix support is unsupported once hotfix records exist: older code can misread final-stage progress and backport completion. Finish/recover jobs, disable new production actions, retain all metadata and use a rollback build with equivalent hotfix-aware validation, dependency and completion semantics. Do not strip fields or delete locks to force a downgrade. See the [hotfix guide](hotfixes.md#rollout-and-compatibility) for the full workflow and the [development/QA/staging verification sequence](hotfixes.md#live-verification-still-required). Live GitHub/AWS behavior and recovery rehearsals remain unverified.

## Deployment tracking

Deploy the API and frontend together, then open **Pipeline details → Check deployments**. Any pipeline member can inspect a stage's exact current branch commit. Approve **Deployments: Read-only** and **Actions: Read-only** on the GitHub App installation; missing grants show actionable warnings and do not affect promotion. No new AWS resources or data migration are required. GitHub is read on demand without webhook subscription changes or deployment writes.

Configure the repository's delivery workflows or external delivery service to publish GitHub deployment records and statuses for the deployed SHA. Merely passing a workflow or merging into the final branch does not establish deployment success. See [deployment tracking behavior and limits](../README.md#deployment-tracking) for unknown states, partial histories, and the distinction between recorded outcomes and currently serving traffic. Demo results are simulated, including an example failed final-stage deployment.

## Durable webhook processing and recovery

The SQS event source caps webhook processing at two concurrent invocations. The processor uses shared account Lambda concurrency without a reservation, so deployment does not require spare reservable capacity. Other functions can compete for that shared capacity. If an older deployment fails with `Specified ReservedConcurrentExecutions ... below its minimum value`, wait for CloudFormation rollback to complete, then redeploy this updated stack.

Deploy the updated CDK stack, API bundle, webhook processor and frontend together. The stack adds two retained, SQS-managed encrypted FIFO queues, a separate Node.js 26 Lambda processor, an event source mapping, processor logs, and queue-age/dead-letter alarms. Runtime roles are scoped by CDK: API sends to the source queue; the processor consumes it and reads configuration/state, with no CodeBuild start permission. Deployment operators need SQS and CloudWatch alarm provisioning permissions. No GitHub permissions or secret fields change. Existing records need no migration; only new delivery/history rows receive the table's new `expiresAt` TTL.

Integration health checks whether the runtime queue URL is configured without exposing it or probing the queue. Configuration presence alone does not verify queue access or processor execution. The receiver requires the normal raw-body signature and GitHub delivery ID. It returns **202** after queuing every matching active pipeline, with no GitHub processing in that request. Multiple matching pipelines are sent in batches of at most ten; every entry must be accepted before returning 202. Partial failures retain stable deduplication IDs for redelivery. A 202 is not evidence of processing or deployment. Missing queue configuration or an uncertain send returns 503 with recovery guidance; redeliver in GitHub after repair. Repeated sends use the same FIFO deduplication ID and completed processing receipts suppress later duplicates. In local real-integration development, set `WEBHOOK_QUEUE_URL` from the stack output; demo/preview mode neither uses nor verifies a live queue.

The processor handles one event per pipeline at a time. Source and dead-letter queues retain messages for 14 days. Processing has a two-minute timeout and a 12-minute visibility timeout. Up to five receives are allowed before dead-lettering, so retries can take tens of minutes. The visibility timeout follows [AWS Lambda's SQS configuration guidance](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html); do not shorten it below six times the processor timeout. The consumer stops on the first failure and reports unprocessed messages following [AWS FIFO partial-batch guidance](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html).

Open **Pipeline details → Check GitHub integration → Durable webhook deliveries** as administrator or pipeline release manager. Refresh to inspect the latest 20 receipts that began processing: delivery GUID, event type, receive/update times, attempt count and queued/processing/processed/failed/skipped state. A newly accepted event can wait in the queue before its first receipt exists. Receipt/history rows expire after about 30 days from first processing; DynamoDB TTL cleanup is asynchronous. These are operational receipts, not an audit archive or a complete history. App responses and downloaded reports omit raw payloads, stored hints/digests and provider errors; downloaded reports also omit delivery IDs.

For a **failed** receipt, restore credentials, installation access or GitHub availability, then choose **Retry failed delivery**. This uses the reviewed receipt version, records the requesting actor, and queues the retained hints at the tail. Refresh to confirm eventual processing. An automatic retry may already be pending; a later copy observes the completed receipt and performs no further work. A changed receipt returns a conflict rather than overwriting current state. A skipped receipt means the pipeline was inactive, removed or no longer matched when consumed; reconcile the intended pipeline manually after review. The action does not alter GitHub settings, bypass reviews/checks, start a promotion worker or clear promotion locks.

For receipts stuck **processing**, Lambda timeouts, receipts not yet created, malformed messages or exhausted retries:

1. Read `WebhookProcessorFunction`, `WebhookQueueUrl` and `WebhookDeadLetterQueueUrl` from the stack outputs (default deployment: `dist/outputs.json`). In the AWS console inspect the source/dead-letter queue counts, event source mapping, processor throttling and CloudWatch logs. The handler logs a fixed failure message without event bodies or upstream errors. Use the receipt ID/time and manual integration diagnostics to investigate; do not share raw queue contents publicly.
2. Check the **WebhookBacklog** alarm (oldest source message over five minutes) and **WebhookFailures** alarm (visible dead letters). They have no notification destination by default; an installation operator must configure any desired alarm actions. These alarms do not guarantee notification or recovery. Retained queues and alarms add request/storage/monitoring charges.
3. Repair the cause before requesting retries or redrive. Use the SQS console's **Start DLQ redrive** to return reviewed messages to the source queue, with an operator identity allowed to redrive both queues. If a failed receipt is still retained, its app retry can recover that one event without draining the DLQ. Old dead-letter copies can remain after app recovery; inspect them, confirm a processed receipt, and retire them deliberately rather than purging unreviewed messages.
4. Watch processing receipts and queue counts, run **Reconcile GitHub**, and review branch movement alerts. Repeated processing reads live GitHub state and retains version checks, verified PR identity/squash history and matching promotion-lock release. SQS is at-least-once; this is not a claim of exactly-once external GitHub effects.

FIFO preserves the source queue's arrival order per pipeline while a message retries. Dead-lettering lets later events proceed; retries/redrive re-enter later. Neither arrival order nor GitHub redelivery establishes event chronology. This tradeoff is explicit in [AWS dead-letter queue guidance](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html). Reconciliation reads current state, so stale hints must not advance unrelated work or restore an old stage. After queue/receipt retention expires, use GitHub redelivery or manual reconciliation; do not infer that missing receipts prove delivery or success.

Before rollback, pause new webhook intake and promotions, drain/recover pending and dead-letter messages with the current processor, and record the queue/state outcomes. Older APIs process synchronously and do not read durable receipts. Keep retained queues, credentials and state intact; do not delete messages or release promotion locks as an upgrade shortcut. A live disposable-installation rehearsal of signed intake, transient failure, timeout, duplicate redelivery, alarms, DLQ redrive and rollback remains required. Automated tests and offline synthesis do not establish that those live operations succeeded.
