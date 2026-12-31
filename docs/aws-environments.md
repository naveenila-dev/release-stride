# ReleaseStride development and release environments

This guide is for contributors and maintainers developing, testing, and releasing the ReleaseStride codebase through `dev → qa → stage → main`.

For a team installing ReleaseStride to manage its own repositories, follow the [product installation guide](aws-deployment.md). That guide sets up one instance of ReleaseStride, where you configure pipelines and stage branches for your connected repositories.

The development and release workflow deploys four independent copies of ReleaseStride. Each has its own CloudFormation stack, DynamoDB table, S3 bucket, CloudFront URL, API, worker, configuration secret, and CDK bootstrap assets/roles. The branch mapping below belongs to the ReleaseStride source repository.

| Branch | Script argument | GitHub environment | AWS stack | Deployment |
| --- | --- | --- | --- | --- |
| `dev` | `dev` | `development` | `ReleaseStride-dev` | Automatic after push/merge and checks |
| `qa` | `qa` | `qa` | `ReleaseStride-qa` | Automatic after promotion and checks |
| `stage` | `stage` | `staging` | `ReleaseStride-stage` | Required QA reviewer approval |
| `main` | `prod` | `production` | `ReleaseStride-prod` | Staging validation and explicit release approval |

Mappings and default regions live in [deployment/environments.json](../deployment/environments.json). Accounts and credentials are supplied at setup time. You can use one AWS account or different accounts/profiles for each environment. Separate accounts provide a stronger production security boundary: CDK's bootstrap CloudFormation execution role has broad deployment permissions within its account.

## One-time setup

Use Node.js 26+, npm, AWS CLI v2, and GitHub CLI. Run `npm ci` and `gh auth login`. The GitHub login needs repository administration and variable write access. AWS setup needs permissions to bootstrap CDK, create IAM/OIDC access, deploy CloudFormation, and create Secrets Manager configuration. Setup creates billable resources; building/testing alone does not.

For each environment, select an existing AWS profile for its intended account. Replace `your-existing-profile` with that local profile name, along with the example account, email, and repository. Profile names are independent of the ReleaseStride stack names:

```bash
export AWS_PROFILE=your-existing-profile
export AWS_ACCOUNT_ID=123456789012
export AWS_REGION=ap-southeast-2

bash scripts/bootstrap-aws.sh dev --repository naveenila-dev/release-stride --admin-email you@example.com
bash scripts/bootstrap-aws.sh qa --repository naveenila-dev/release-stride --admin-email you@example.com
bash scripts/bootstrap-aws.sh stage --repository naveenila-dev/release-stride --admin-email you@example.com
bash scripts/bootstrap-aws.sh prod --repository naveenila-dev/release-stride --admin-email you@example.com
```

Change `AWS_PROFILE`, `AWS_ACCOUNT_ID`, and `AWS_REGION` between commands when using different accounts or regions. Add `--google-domain company.com` for Workspace domain admission. Existing secrets are preserved. Secrets are named `release-stride/dev/config`, `release-stride/qa/config`, `release-stride/stage/config`, and `release-stride/prod/config`.

Bootstrap creates a dedicated CDK toolkit stack and deployment role per environment. The GitHub OIDC provider is reused if present, otherwise created once per account. The role trusts exactly the repository and its GitHub environment. No AWS access keys are stored in GitHub. The provider is retained on stack deletion.

GitHub repositories using immutable OIDC subjects need `--oidc-repository 'owner@OWNER_ID/repo@REPO_ID'` on each bootstrap command; check your repository's OIDC settings. Older default subjects use `owner/repo`. You can also supply the complete environment subject: for QA, `--oidc-repository 'owner@123/repo@456'` and `--oidc-repository 'repo:owner@123/repo@456:environment:qa'` produce the same trust policy. Replace the example IDs with the actual values from your workflow's OIDC metadata.

A complete subject must match the selected GitHub environment: `development` for `dev`, `qa` for `qa`, `staging` for `stage`, and `production` for `prod`. Other subject formats, including custom OIDC subject templates, are not supported by this helper. See [GitHub's OIDC subject reference](https://docs.github.com/en/actions/reference/security/oidc).

Configure GitHub environments from the generated `.local/deployment/<environment>.json` settings:

```bash
node scripts/setup-github-environments.mjs dev --repository naveenila-dev/release-stride
node scripts/setup-github-environments.mjs qa --repository naveenila-dev/release-stride
node scripts/setup-github-environments.mjs stage --repository naveenila-dev/release-stride --reviewers qa-reviewer-login
node scripts/setup-github-environments.mjs prod --repository naveenila-dev/release-stride --reviewers release-approver-login
```

Reviewer lists accept comma-separated logins and `team:organization/team-slug`. At least one listed reviewer must approve. Add `--prevent-self-review` to require another person. The helper manages reviewer settings and replaces deployment branch policies with exactly the mapped branch; review these changes when rerunning against existing GitHub environments. In GitHub environment settings, disable administrator bypass of protection rules and confirm the reviewer teams are correct.

The script sets environment variables `AWS_ACCOUNT_ID`, `AWS_REGION`, and `AWS_DEPLOY_ROLE_ARN`. Required reviewers must be supported by your repository's GitHub plan and visibility. Setup and deployment fail if staging/production approval rules are absent. See [GitHub environment availability](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).

## Branch protection and release process

### GitHub HTTP 422 when configuring reviewers

Required environment reviewers on private/internal repositories require GitHub Enterprise. GitHub Free, Pro, and Team support required environment reviewers only on public repositories. Upgrading a private repository to Pro/Team alone does not enable this feature. If setup returns a billing-plan HTTP 422, keep staging/production blocked until a supported plan or another approval mechanism is configured. Development and QA do not request reviewer or wait-timer features, but private environment access still requires a supporting plan.

To keep the repository private without Enterprise, the pipeline needs a different approval mechanism, such as AWS CodePipeline manual approvals. That requires additional infrastructure and a workflow change; it is not enabled by this setup. Changing repository visibility is a separate decision because it exposes repository contents. See [GitHub's plan restrictions](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).

Protect all four branches: require pull requests and the **Checks** status, block direct pushes/force pushes/deletion, and restrict bypasses. The **Contributor checks** workflow runs `npm run check` on every PR, including forks and PRs targeting other branches, with read-only repository permission and no deployment access. The separate **AWS environments** workflow reruns that command on pushes to the four release branches; only its dependent deployment job can request an environment and AWS OIDC role. The shared command includes offline synthesis of the standard installation and all four named environments. Deployments run on a push after checks, so branch protection is what ensures that push came from an approved merge. Promote selected work from `dev` to `qa`, then `stage`, then `main` through ReleaseStride or reviewed pull requests. Cherry-pick promotions are supported; Git ancestry is not used as proof of QA validation.

Before approving **staging**, the QA reviewer confirms the selected changes passed in QA. Before approving **production**, the release approver confirms staging deployment and validation succeeded. These are human approval responsibilities; the workflow does not automatically certify application acceptance tests or verify that cherry-picked commits were deployed upstream.

Merge the workflow and deployment files into each branch before relying on deployment automation. A run checks the event's exact commit and refuses an obsolete approved run if the branch has already advanced. Deployments are serialized per environment and active deployments are not canceled. GitHub concurrency may replace a pending run with a newer one.

## First deployment and credentials

After setup, a merge/push to each branch starts its deployment; staging and production wait for approval in Actions → Review deployments. Each deploy builds the API, webhook processor, Git worker and frontend together, deploys its stack, saves `dist/outputs/<environment>.json`, and updates only that environment's configuration `appUrl`. Deployment logs print its CloudFront URL and OAuth callback URLs.

Complete the provider setup in [the product installation guide](aws-deployment.md#5-configure-google--google-workspace-sign-in) separately for each environment, using its secret name and callback URLs. Use separate GitHub OAuth Apps and GitHub Apps/webhook registrations per environment to isolate access and deliveries. Do not copy production sessions or database contents into lower environments.

Helpers accept an explicit environment:

```bash
npm run configure -- --environment qa --admin-email you@example.com
node scripts/set-github-key.mjs /private/path/app.pem --environment qa
node scripts/set-app-url.mjs --environment qa
```

Local deployment is available for development and QA from a clean checkout of the corresponding branch:

```bash
git switch dev
AWS_PROFILE=your-existing-profile AWS_ACCOUNT_ID=123456789012 bash scripts/deploy.sh dev
```

Local deployments run checks and build first. Staging/production use the approved GitHub workflow. `--ci` is reserved for that workflow, which validates branch, commit, account, and approval configuration before deploying.

## Existing installation and recovery

### OIDC role assumption denied

If AWS returns `Not authorized to perform sts:AssumeRoleWithWebIdentity`, inspect the workflow's **Show OIDC identity metadata** step. It prints the subject/audience and selected role, never the token. Compare them with the role's IAM trust policy, including the provider account and environment name. For development the environment is `development`, not `dev`.

Repositories using immutable subjects include numeric IDs in the repository segment. If the diagnostic subject is `repo:owner@123/repo@456:environment:development`, rerun the original development bootstrap command with `--oidc-repository 'owner@123/repo@456'` or the complete diagnostic subject to update its deployment access stack. Use the actual values from the diagnostic. If the helper reports an environment mismatch, check the selected bootstrap target and use the subject from a workflow for that environment. Do not broaden the trust with wildcards. Also confirm the GitHub environment's `AWS_DEPLOY_ROLE_ARN` points to that account's `ReleaseStride-dev-GitHubDeploy` role. Custom subject templates require a matching explicit IAM trust policy.

Standard product installations use `npm run deploy` and CDK commands without environment context, targeting `ReleaseStride` / `release-stride/config`. The four development and release stacks have separate resources and configuration. Maintain each installation independently.

For manual template review, build and synthesize the selected environment:

```bash
npm run build
CDK_DEFAULT_ACCOUNT=111111111111 CDK_DEFAULT_REGION=ap-southeast-2 npx cdk synth -c environment=qa --no-lookups --quiet
```

If deployment succeeds but updating the URL fails, use `node scripts/set-app-url.mjs --environment qa` with that environment's credentials and saved outputs. Retry the latest workflow after other failures; inspect CloudFormation events first. No automatic rollback of application data is performed.

To remove an environment, inspect it and explicitly select its stack:

```bash
npx cdk destroy ReleaseStride-qa -c environment=qa
```

The table, web bucket, and configuration secret are retained. Deployment access/toolkit stacks and retained OIDC provider have separate lifecycles; inventory resources before cleanup. Four environments incur separate AWS usage and storage costs.

## Durable webhook rollout

Each named installation has separate encrypted source/dead-letter FIFO queues, a processor, retained delivery receipts, and backlog/dead-letter alarms. Deploy the full stack and all bundles together; an API-only upload cannot provision the queue or processor. Keep GitHub App installations and webhook endpoints separate across environments. Integration health reports missing runtime queue configuration and distinguishes HTTP 202 acceptance from completed processing. Alarm actions and live timeout/redrive rehearsal remain operator work; see [durable webhook rollout and recovery](aws-deployment.md#durable-webhook-processing-and-recovery). Queue retention, rollback and cleanup requirements apply to each environment independently.

## Hotfix feature validation

The product's optional pipeline hotfix route does not change this repository's development PR target (`dev`), `dev → qa → stage → main` release process or environment approval gates. Roll out API, webhook processor, worker and frontend together through that process. Approve a hotfix route only for a disposable validation pipeline with its own environment-specific test App/repository until the [development → QA → staging verification](hotfixes.md#live-verification-still-required) is recorded. No new AWS resources, permissions, secrets or environment mappings are added. Do not copy production records or credentials into lower environments. Once hotfix records exist, plain downgrade to code without hotfix-aware validation/dependency/completion handling is unsupported; follow the [compatibility guidance](hotfixes.md#rollout-and-compatibility). These live validation steps remain unverified.
