# Contributing to ReleaseStride

ReleaseStride is an MIT-licensed, self-hosted GitHub release management app. Contributions to installation, documentation, usability, tests and release workflows are welcome. The [roadmap](ROADMAP.md) describes planned work; an unchecked item is not an implemented feature or a delivery commitment.

## Start with a problem

Search existing [issues](https://github.com/naveenila-dev/release-stride/issues) before opening a report or proposal. For a larger change, describe the workflow and expected result in an issue before implementing it so maintainers can discuss scope and compatibility.

Useful contributions include:

- Reporting where installation or the first promotion becomes confusing.
- Reproducing a bug with a small example repository and clear steps.
- Improving error messages, accessibility, documentation or the demo.
- Adding regression coverage for a failure in a release workflow.
- Sharing feedback after a real release: what worked, what blocked progress, and whether the team used ReleaseStride again.

Use the bug, installation help, feature proposal or pilot feedback issue form as appropriate. For suspected vulnerabilities, follow [the security reporting policy](SECURITY.md) and keep details out of public issues and pull requests.

## Run locally

Install Node.js 26+, npm and Git, then run:

```bash
npm ci
npm run dev
```

Open **http://localhost:5173**. Local demo mode simulates GitHub and AWS operations and resets its in-memory state when the API restarts. It is useful for UI and workflow development; it does not verify OAuth, webhooks or a live promotion.

Use the [demo guide](docs/demo-guide.md) for a walkthrough and presentation plan.

For a real installation, follow the [AWS deployment guide](docs/aws-deployment.md). Deployment creates cloud resources and can incur charges. Maintainers working across the project's named environments can use the [environment guide](docs/aws-environments.md).

## Make a focused change

Create a branch in your fork or working copy and keep the pull request focused on one problem. Follow the existing TypeScript patterns and keep frontend, API and worker behavior consistent. Explain behavior changes in the documentation that users follow.

When changing release behavior, preserve these boundaries:

- GitHub review, required checks and branch protection remain authoritative.
- Selecting changes does not prove that they are independent; commit groups and dependencies need explicit handling.
- A merged stage branch records Git progress. It does not by itself prove an application deployed successfully.
- Changes to roles, membership, webhooks, locking or Git operations need coverage for denied or failed operations as well as the successful path.

The [architecture guide](docs/architecture.md) explains the data model and promotion workflow. Existing tests are in `tests/`; Git worker code is in `worker/`.

## Verify the change

Run `npm run format` to apply Prettier before committing. Installing dependencies with `npm ci` or `npm install` enables the Git pre-commit hook, which runs `npm run format:check` and blocks commits until formatting passes. The same formatting check runs first in `npm run check` and in CI. Commit the formatting changes alongside your code changes.

Run the same credential-free checks used for every pull request:

```bash
npm run check
```

This runs type checking, application and real-Git workflow tests, deployment-script tests, production builds, and offline CDK synthesis for the standard installation and all four named environments. It stops on the first failure. No AWS credentials or provider registrations are required.

For a focused check while developing, the individual commands remain available:

```bash
npm run typecheck
npm test
npm run test:deployment
npm run build
npm run synth:offline
```

Deployment tests include guided-installer checks with simulated CLI responses. `synth:offline` requires the production build assets, uses a dummy account, disables context lookups, and ignores inherited AWS credentials/profiles and CDK environment variables. Templates are written to `dist/cdk-standard`, `dist/cdk-dev`, `dist/cdk-qa`, `dist/cdk-stage`, and `dist/cdk-prod`. These checks do not create AWS resources.

The **Contributor checks** workflow runs on all pull requests, including forks, with read-only repository permission and no deployment environment, AWS role, or deployment secrets. The separate **AWS environments** workflow reruns the same checks on pushes to release branches before its deployment job can request environment access. Keep the **Checks** status required in branch protection. Live GitHub/AWS verification remains separate; synthesis is not proof that a live integration works. See the [environment guide](docs/aws-environments.md) for deployment and approval requirements.

For a versioned source release, follow the [release checklist](docs/releases.md). The tag workflow checks version agreement and release notes, reruns the full checks from a clean checkout, and prepares a draft for maintainer review. Publication requires the documented live checks and verified private vulnerability reporting route.

For documentation-only changes, check the instructions, commands and relative links you changed; application tests are generally unnecessary. Report the checks you actually ran and any live integration or browser checks still needed. Do not describe a simulated demo as a live GitHub/AWS test.

## Open a pull request

Describe the problem, resulting behavior and verification. Include screenshots for visible UI changes when useful, and note migration or configuration steps. Link the related issue or roadmap item. Follow the existing [development and release workflow](docs/aws-environments.md) when choosing the target branch; maintainers can help route a first contribution.

Keep credentials, session cookies, configuration secrets, GitHub App private keys and customer data out of code, screenshots, logs and issue reports. Use invented repository names, emails and work items in public examples. There is no guaranteed response time for community issues or pull requests.

Contributions are made under the repository's [MIT license](LICENSE). Keep discussion respectful and focus feedback on the work and its effect on users.
