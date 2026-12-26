# Preparing a source release

ReleaseStride is installed from source. The **Prepare release** workflow validates a stable `vMAJOR.MINOR.PATCH` tag, runs the full contributor checks from a clean checkout, and prepares a GitHub draft release with the matching versioned notes. It never deploys AWS resources or publishes the draft. GitHub supplies source archives for a published tag; `dist/`, credentials and installation-specific CDK output are not release assets.

## Supported runtimes

| Component | Runtime checked by this repository |
| --- | --- |
| Local demo, builds and CI | Node.js 26, npm 11+, Git 2+ |
| AWS installation tooling | Above, plus AWS CLI v2 |
| API Lambda | Node.js 26 |
| CodeBuild Git worker | Node.js 22, configured independently in the build specification |

The package engine currently permits Node.js 26 and newer. CI verifies major version 26; a newer major is not verified merely because npm accepts it. Runtime updates must change infrastructure and checks together. See the [AWS guide](aws-deployment.md) for installation prerequisites and the [environment guide](aws-environments.md) for repository deployment approvals.

## Prepare and check the version

1. Choose a stable version. Update `package.json` and the root versions in `package-lock.json` together, for example with `npm version 1.0.1 --no-git-tag-version`. Prerelease/build-metadata tags are not supported by this workflow yet.
2. Write `docs/releases/vVERSION.md`, starting with `# ReleaseStride vVERSION`. Include nonempty **Changes**, **Compatibility**, **Upgrade**, **Recovery** and **Verification** sections. Record data/configuration changes and the previous versions actually tested; do not imply every untagged installation can upgrade safely.
3. Run `npm run release:check -- vVERSION` and `npm run check`. Metadata validation checks tag/package/lock agreement and note structure; it cannot establish that prose or a live installation is correct.
4. Merge the reviewed change through the project's normal branch protections. Tag the reviewed production commit, then push that tag. Configure a repository tag ruleset restricting creation of `v*` tags to release maintainers and preventing updates/deletion. Treat published tags as immutable.

For example, after the release commit is reviewed and checked out:

```bash
npm run release:check -- v1.0.0
git tag -a v1.0.0 -m 'ReleaseStride v1.0.0'
git push origin v1.0.0
```

The workflow uses read-only permission for dependency installation and checks. A separate job receives Contents write permission only after checks pass, checks out the exact checked commit, verifies the remote tag still resolves to it, and creates a draft using [`gh release create --verify-tag --draft`](https://cli.github.com/manual/gh_release_create). It uses no deployment environment, AWS credentials or provider secrets. An existing release causes creation to fail without overwriting its notes or publication state. Rerun a failed workflow after correcting a transient failure; for changed code/notes, use a new version/tag instead of moving a published tag.

## Before publishing the draft

Record these observations in the draft release notes, with the checked tag/commit, dates and remaining blockers:

- Confirm **Prepare release** passed for the exact tag. From another clean checkout of that tag, run `npm ci` and `npm run dev`; follow the [credential-free demo](demo-guide.md). Record the install time and any manual corrections.
- Follow the [AWS guide](aws-deployment.md) and [first release guide](first-release.md) in a disposable installation/repository. Verify real sign-in, a signed webhook delivery, required GitHub reviews/checks, promotion and worker recovery. Record actual setup time and remaining manual steps. Local simulation and offline synthesis are not evidence of this live check.
- Rehearse any claimed upgrade from each supported previous release against disposable retained state. Record configuration/data changes, recovery results and limitations. If no upgrade was tested, say so explicitly.
- Enable GitHub private vulnerability reporting in repository settings and verify the **Report a vulnerability** route is available to a non-maintainer account. Check the link from [SECURITY.md](../SECURITY.md). Do not send a real vulnerability or sensitive details through a public issue. This repository's files do not enable the setting.
- Verify the [contribution guide](../CONTRIBUTING.md), issue forms, [installation help](https://github.com/naveenila-dev/release-stride/issues/new?template=installation_help.yml), [bug report](https://github.com/naveenila-dev/release-stride/issues/new?template=bug_report.yml) and private security reporting links as a visitor. Label a few bounded contributor tasks with reproduction/acceptance criteria.
- Review the draft's version, source tag, compatibility/upgrade notes and known limitations. Publish manually only after the required observations are recorded and blockers resolved. Do not describe an unverified candidate as a completed public release.

The initial [v1.0.0 notes](releases/v1.0.0.md) are a candidate baseline, not evidence of publication. [The roadmap](../ROADMAP.md) keeps the full release checklist open until the live and repository-administration steps have been completed.
