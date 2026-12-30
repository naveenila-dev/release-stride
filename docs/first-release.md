# Your first reviewed release

Use a disposable repository with invented data to verify the complete workflow.
The administrator's **First-run checklist** is available beside **+ New pipeline**
and in **User profile options**. It follows the pipeline selected on the board;
close it to select a different pipeline. Use **Refresh checklist** after each action.
It reads configuration and app records without creating resources or contacting
GitHub. “Recorded” is evidence in ReleaseStride, not proof of provider health or a
deployed application. Demo progress is labeled **SIMULATED**.

## 1. Configure providers

First install ReleaseStride using the [guided AWS installation](aws-deployment.md#guided-installation-recommended).
`install:aws --apply` creates AWS resources and may incur charges; see its costs and
cleanup instructions. The local demo needs no provider setup and cannot verify a
real installation.

Complete [Google/GitHub sign-in and GitHub App setup](aws-deployment.md#5-configure-google--google-workspace-sign-in).
Sign-in and repository access use separate registrations. Put credentials only in
Secrets Manager, preserve the session secret, and keep your bootstrap administrator.
Use the checklist's callback URLs for the app origin. Manually verify callbacks,
consent/audience settings, and your verified, admitted sign-in email. Test a fresh
sign-in. Credential presence alone does not validate provider-console settings.

Failed sign-ins that reach ReleaseStride show a public recovery screen with a
retry action. Access-denied guidance covers verified admitted emails (including
private GitHub addresses), disabled accounts and canceled consent. Callback and
configuration guidance covers cookies, OAuth credentials, callback registration
and provider restrictions. If no OAuth credential pair is complete, sign-in opens
setup recovery instead of an empty provider list. Guidance describes possible
causes; it does not disclose or verify account state. Share the recovery code and
attempt time with your administrator, keeping credentials, cookies and callback
URLs containing codes private. Provider errors shown before returning to the app,
unreadable/invalid installation secrets and unavailable API/static hosting still
require operator recovery. Test a fresh live sign-in after repair; the local demo
bypasses OAuth.

Install the repository GitHub App on the disposable repository created below.
Confirm the repository permissions and Push, Pull request, and Branch or tag
deletion subscriptions from the installation guide. Record the installation ID;
it differs from the App ID and OAuth client ID.

## 2. Prepare the disposable example

From the ReleaseStride checkout, copy the [example repository](../examples/first-release),
including its `.github` directory, to a new local directory. Choose a destination
that does not already exist:

```bash
cp -R examples/first-release /tmp/release-stride-first-release
cd /tmp/release-stride-first-release
npm test
git init --initial-branch=main
git add .
git commit -m "Initialize disposable release example"
```

Create an empty private GitHub repository in your own account (no README or license
initialization). This creates a real GitHub repository. Replace `YOUR_OWNER` below
with its owner, and replace the repository name if you chose a different one:

```bash
git remote add origin https://github.com/YOUR_OWNER/release-stride-first-release.git
git push -u origin main
```

The push creates the remote `main` branch and runs **Example CI**, which executes
Node's built-in tests with no dependencies or secrets. The example does not deploy
anything. The app also offers **Download minimal CI workflow** for another disposable
repository; save it as `.github/workflows/ci.yml` and ensure that repository has a
working `npm test`. This workflow uses Node.js 26 and runs on every PR and push.
GitHub Actions usage may count against your account's quota or incur charges.

Allow squash merging only. Require PR reviews, block force pushes/deletion, and
require **Example tests** on every stage branch once the check has run. Do not grant
the GitHub App a bypass. Keep these protections during the exercise; ask another
reviewer to approve where required. Install the GitHub App on this selected repository.

## 3. Create the pipeline

As administrator, choose **+ New pipeline**. Enter the disposable `owner/repository`,
then choose **Find App installation** to fill the installation ID (or enter it manually). If the App is not installed or the repository is not selected, choose **Need to install or configure repository access?** to open the configured App’s installation page. Review access and any organization approval in GitHub, then return and retry lookup.
Add your verified member email and ordered stages, for example
`integration → uat → main`. The final `main` branch already exists from step 2.
Choose **Check repository and stages** to verify read access and squash-only settings
and see which branches would be kept or created. The check makes no changes.
Resolve any setup errors, then choose **Create pipeline** to recheck GitHub and save.
Saving creates missing stage branches in GitHub and records the pipeline in AWS;
it preserves existing branches and their protections. Configure reviews and the
required CI check on all newly created stage branches before promoting. Use **Pipeline details → Check GitHub integration** to inspect the configured requirements for each stage. If your repository uses code-owner approvals or required workflows, check the target branch’s CODEOWNERS coverage and the applicable GitHub rulesets before the first promotion. If the stage requires conversation resolution, check the pull request in GitHub for unresolved conversations before promoting.

**Manage members** opens after creation. Verify membership and repository access;
these are separate. Return to **Pipeline board**. The checklist now records this
selected pipeline. If inactive, use **Pipeline details → Reactivate** to continue.

## 4. Create work and push a change

Choose **+ New work item**, reference `FIRST-1`, title “Welcome the release team”,
type Feature, and an owner. **Create work item & branch** creates a real GitHub
branch from the first stage. Use **Copy** beside the card's generated branch name.
In the disposable local repository, replace `work/000001` with the copied name:

```bash
git fetch origin
git switch --track origin/work/000001
```

Replace `Hello` with `Welcome` in `src/greeting.mjs` and both expected strings in
`tests/greeting.test.mjs`, then run:

```bash
npm test
git add src/greeting.mjs tests/greeting.test.mjs
git commit -m "Welcome the release team"
git push
```

This push changes the remote repository. In GitHub App **Advanced → Recent deliveries**,
verify the signed push delivery returned **202** in a live installation. This confirms
queue acceptance only. Open **Pipeline details → Check GitHub integration → Durable
webhook deliveries** and confirm the processing receipt reaches **processed**.
Confirm a development PR opens into
`integration`. Use **View Pull Request** on the card to inspect it. The checklist
records a development PR once its number is saved. A PR discovered through
reconciliation can also satisfy this observation; the checklist does not prove
webhook delivery. If necessary, inspect the failed delivery and redeliver or use
**Pipeline details → Reconcile GitHub** after correcting the configuration.

## 5. Review and promote

Complete required reviews and **Example tests** in GitHub. On the development card,
choose **Promote to next stage**, or select it and choose **Promote selected**.
This squash merges into Integration and runs a chargeable AWS Git worker to prepare
the UAT promotion PR. Use **Check promotion readiness** on development work, or
**Check readiness** in Promotions, for diagnostics. GitHub enforces the merge rules.

Open **Promotions**. Review the UAT PR, complete reviews/checks, then as administrator
or release manager choose **Merge & promote**. Confirm the card reached UAT and
**Activity history** records the advancement. This records the first stage promotion
in the checklist. A following stage PR is prepared automatically; repeat the review
and merge into `main` if desired. Independent work can prepare and review other PRs into the same destination while this PR awaits review. Only overlapping work item selections are blocked; actual merges are coordinated.

A completed promotion means Git changes reached the branch. Application deployment,
environment approvals, and deployment success must be verified separately in the
connected repository's deployment workflows.

## 6. Finish or retire the example

Complete the release or safely cancel its active promotion before deactivating the
pipeline in **Pipeline details**. Never release a running worker's lock manually.
Remove the GitHub App's repository access when no longer needed. Archive or delete
the disposable repository in GitHub only after deciding its data can be retired;
this is separate from the app's retained history. Pipeline deletion is not available.

Retiring this repository does not remove AWS resources. If retiring the whole app,
follow [costs and cleanup](aws-deployment.md#costs-and-cleanup); DynamoDB, frontend S3,
the configuration secret, and CDK bootstrap resources remain after stack destruction.
