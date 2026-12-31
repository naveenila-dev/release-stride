import { initialStageIndex } from '../shared/hotfix.js';
import { withMergeLock } from './merge-lock.js';
import { Octokit } from '@octokit/rest';
import { createAppAuth } from '@octokit/auth-app';
import { config } from './config.js';
import {
  AppError,
  validatePullRequestBranches,
  verifiedPullRequest,
} from './domain.js';
import type {
  CollaboratorPage,
  MemberCandidate,
  Pipeline,
  RepositoryCollaborator,
  RepositorySetup,
  RepositorySetupPreview,
  WorkItem,
} from '../shared/types.js';
export function repoArgs(pipeline: Pick<Pipeline, 'repository'>) {
  const [owner, repo] = pipeline.repository.split('/');
  return { owner, repo };
}
export async function installation(
  pipeline: Pick<Pipeline, 'installationId'>,
  timeout = 15_000,
) {
  const c = await config();
  if (!c.githubAppId || !c.githubPrivateKey)
    throw new AppError(
      503,
      'Configure githubAppId and githubPrivateKey for the repository GitHub App in AWS Secrets Manager first. OAuth sign-in credentials do not grant repository access.',
    );
  return new Octokit({
    authStrategy: createAppAuth,
    auth: {
      appId: c.githubAppId,
      privateKey: c.githubPrivateKey,
      installationId: pipeline.installationId,
    },
    request: { timeout },
  });
}
const githubStatus = (error: unknown) =>
  typeof error === 'object' && error !== null && 'status' in error
    ? error.status
    : undefined;
// Resolve the configured repository App, never the separate OAuth sign-in App.
export async function appInstallationUrl(): Promise<string> {
  const c = await config();
  if (!c.githubAppId || !c.githubPrivateKey)
    throw new AppError(
      503,
      'Configure githubAppId and githubPrivateKey in Secrets Manager first, or register a new repository App with npm run register:github. GitHub sign-in credentials are separate.',
    );
  try {
    const gh = new Octokit({
      authStrategy: createAppAuth,
      auth: { appId: c.githubAppId, privateKey: c.githubPrivateKey },
      request: { timeout: 5000 },
    });
    const { data } = await gh.apps.getAuthenticated();
    // Construct an allowlisted GitHub URL instead of returning provider URLs.
    if (
      !data ||
      String(data.id) !== c.githubAppId ||
      typeof data.slug !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(data.slug) ||
      data.slug.length > 100
    ) {
      throw new AppError(
        502,
        'GitHub did not return the configured App identity. Verify githubAppId and githubPrivateKey, then retry.',
      );
    }
    return `https://github.com/apps/${data.slug}/installations/new`;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (githubStatus(error) === 401)
      throw new AppError(
        503,
        'GitHub App authentication failed. Verify githubAppId and githubPrivateKey in Secrets Manager, wait up to 60 seconds for configuration refresh, then retry.',
      );
    throw new AppError(
      502,
      'Could not read the configured GitHub App. Check App credentials, GitHub availability and rate limits, then retry.',
    );
  }
}
// This endpoint uses App JWT authentication, without an installation token.
export async function findRepositoryInstallation(
  repository: string,
): Promise<number> {
  const c = await config();
  if (!c.githubAppId || !c.githubPrivateKey)
    throw new AppError(
      503,
      'Configure githubAppId and githubPrivateKey in Secrets Manager. GitHub sign-in credentials are separate from repository access.',
    );
  try {
    const gh = new Octokit({
      authStrategy: createAppAuth,
      auth: { appId: c.githubAppId, privateKey: c.githubPrivateKey },
      request: { timeout: 5000 },
    });
    const [owner, repo] = repository.split('/');
    const { data } = await gh.apps.getRepoInstallation({ owner, repo });
    if (data.suspended_at)
      throw new AppError(
        409,
        'The GitHub App installation is suspended. Ask the repository or organization administrator to restore access, then retry.',
      );
    if (!Number.isSafeInteger(data.id) || data.id <= 0)
      throw new AppError(
        502,
        'GitHub returned an invalid installation ID. Retry the lookup.',
      );
    return data.id;
  } catch (error) {
    if (error instanceof AppError) throw error;
    const status = githubStatus(error);
    if (status === 404)
      throw new AppError(
        404,
        'No installation of the configured GitHub App was found for this repository. Verify owner/repository, install this App on the repository or add it to the selected repositories, and approve any pending organization request. Then retry.',
      );
    if (status === 401)
      throw new AppError(
        503,
        'GitHub App authentication failed. Verify githubAppId and githubPrivateKey in Secrets Manager, wait up to 60 seconds for configuration refresh, then retry.',
      );
    throw new AppError(
      502,
      'Could not look up the GitHub App installation. Check App credentials, organization access restrictions and GitHub availability or rate limits, then retry.',
    );
  }
}
const memberHeaders = {
  accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2026-03-10',
};
const collaboratorProfiles = new Map<
  string,
  { profile: MemberCandidate; expires: number }
>();
export async function listRepositoryCollaborators(
  pipeline: Pipeline,
  page: number,
): Promise<CollaboratorPage> {
  const gh = await installation(pipeline);
  let result;
  try {
    result = await gh.repos.listCollaborators({
      ...repoArgs(pipeline),
      affiliation: 'all',
      per_page: 20,
      page,
      headers: memberHeaders,
      request: { timeout: 5000 },
    });
  } catch {
    throw new AppError(
      502,
      'Could not load GitHub collaborators. Check the GitHub App installation and repository Metadata read permission, then retry.',
    );
  }
  const people = result.data.filter((user) => user.type === 'User');
  const collaborators: RepositoryCollaborator[] = [];
  // Bound profile lookups so each page fits within the API's Lambda timeout.
  for (let offset = 0; offset < people.length; offset += 5) {
    collaborators.push(
      ...(await Promise.all(
        people.slice(offset, offset + 5).map(async (user) => {
          const base = {
            id: user.id,
            repositoryRole: user.role_name ?? 'read',
            githubLogin: user.login,
            name: user.login,
            email: '',
          };
          const key = `${pipeline.installationId}:${user.id}:${user.login.toLowerCase()}`;
          const cached = collaboratorProfiles.get(key);
          if (cached && cached.expires > Date.now())
            return { ...base, ...cached.profile };
          try {
            const { data } = await gh.users.getByUsername({
              username: user.login,
              headers: memberHeaders,
              request: { timeout: 3000 },
            });
            const profile = {
              githubLogin: data.login,
              name: data.name || data.login,
              email: data.email?.trim().toLowerCase() ?? '',
            };
            if (collaboratorProfiles.size >= 1000)
              collaboratorProfiles.delete(
                collaboratorProfiles.keys().next().value!,
              );
            collaboratorProfiles.set(key, {
              profile,
              expires: Date.now() + 5 * 60_000,
            });
            return { ...base, ...profile };
          } catch {
            // A missing/rate-limited public profile must not hide repository access.
            return { ...base, profileUnavailable: true };
          }
        }),
      )),
    );
  }
  return {
    collaborators,
    nextPage: result.data.length === 20 ? page + 1 : null,
  };
}
export async function lookupGithubMember(
  pipeline: Pipeline,
  username: string,
): Promise<MemberCandidate> {
  const gh = await installation(pipeline);
  try {
    const { data } = await gh.users.getByUsername({
      username,
      headers: memberHeaders,
    });
    if (data.type !== 'User')
      throw new AppError(
        400,
        'Enter a personal GitHub username, rather than an organization or bot.',
      );
    return {
      email: data.email ?? '',
      githubLogin: data.login,
      name: data.name || data.login,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (githubStatus(error) === 404)
      throw new AppError(
        404,
        'GitHub user not found. Check the username and try again.',
      );
    throw new AppError(
      502,
      'GitHub lookup is unavailable. Try again, or add the member by email.',
    );
  }
}
async function readRepositorySetup(
  pipeline: RepositorySetup,
  timeout?: number,
) {
  let gh: Awaited<ReturnType<typeof installation>>;
  try {
    gh = await installation(pipeline, timeout);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      503,
      'Could not initialize the repository GitHub App. Check githubAppId and githubPrivateKey in Secrets Manager. OAuth sign-in credentials are separate. Correct the configuration and retry.',
    );
  }
  const repo = repoArgs(pipeline);
  let data;
  try {
    data = (await gh.repos.get(repo)).data;
  } catch (error) {
    throw repositorySetupError(error, 'read repository settings');
  }
  if (data.full_name?.toLowerCase() !== pipeline.repository.toLowerCase())
    throw new AppError(
      409,
      'Repository identity changed. Verify owner/repository in GitHub and update the pipeline form before retrying. No stage branches were created.',
    );
  if (
    data.archived ||
    data.disabled ||
    data.allow_squash_merge === false ||
    data.allow_merge_commit === true ||
    data.allow_rebase_merge === true
  )
    throw new AppError(
      400,
      'Repository must be active and allow only squash merging. Enable squash merging and disable merge commits and rebase merging in GitHub repository settings. Preserve required reviews, checks and branch protections; do not add the App to bypass lists.',
    );
  if (
    data.allow_squash_merge !== true ||
    data.allow_merge_commit !== false ||
    data.allow_rebase_merge !== false
  )
    throw new AppError(
      502,
      'GitHub returned incomplete repository merge settings. Verify squash-only settings in GitHub and retry. No stage branches were created.',
    );
  // Check every branch before writing, so read-access failures cannot create a partial set.
  const heads = await Promise.all(
    pipeline.stages.map(async (stage) => {
      let result;
      try {
        result = await gh.repos.getBranch({ ...repo, branch: stage.branch });
      } catch (error) {
        if (githubStatus(error) === 404) return undefined;
        throw repositorySetupError(
          error,
          `read stage branch "${stage.branch}"`,
        );
      }
      const sha = result.data?.commit?.sha;
      if (typeof sha !== 'string' || !sha.trim())
        throw new AppError(
          502,
          `GitHub returned an incomplete response for stage branch "${stage.branch}". Verify the branch in GitHub and retry. No stage branches were created.`,
        );
      return sha;
    }),
  );
  const final = pipeline.stages.at(-1)!;
  if (!heads.at(-1))
    throw new AppError(
      400,
      `Final stage "${final.name}" needs an existing base branch "${final.branch}" in ${pipeline.repository}. Create it in GitHub or select an existing branch; there is no next stage to copy from.`,
    );
  return { gh, repo, heads };
}

export async function previewRepositorySetup(
  pipeline: RepositorySetup,
  simulated: boolean,
): Promise<RepositorySetupPreview> {
  const heads = simulated
    ? null
    : (await readRepositorySetup(pipeline, 5000)).heads;
  const branches = pipeline.stages.map(({ branch }, index) => ({
    branch,
    sourceBranch: heads?.[index]
      ? null
      : (pipeline.stages[index + 1]?.branch ?? null),
  }));
  return { simulated, branches };
}

export async function prepareRepository(pipeline: Pipeline): Promise<string[]> {
  const { gh, repo, heads } = await readRepositorySetup(pipeline);
  const created: string[] = [];
  // For integration → uat → staging → main, prepare staging, then uat, then integration.
  for (let index = pipeline.stages.length - 2; index >= 0; index--) {
    if (heads[index]) continue;
    const stage = pipeline.stages[index],
      next = pipeline.stages[index + 1];
    try {
      const result = await gh.git.createRef({
        ...repo,
        ref: `refs/heads/${stage.branch}`,
        sha: heads[index + 1]!,
      });
      heads[index] = result.data.object.sha;
      created.push(stage.branch);
    } catch (error) {
      // Another setup request may have created this ref after the preflight lookup.
      if (githubStatus(error) === 422) {
        try {
          heads[index] = (
            await gh.repos.getBranch({ ...repo, branch: stage.branch })
          ).data.commit.sha;
          continue;
        } catch {
          /* Report the creation failure if the branch still cannot be read. */
        }
      }
      throw new AppError(
        githubStatus(error) === 403 ? 403 : 502,
        `Could not create stage branch "${stage.branch}" from "${next.branch}". Check GitHub App Contents write permission and repository branch-creation rules. Any branches already created are retained; retry pipeline creation to continue.`,
      );
    }
  }
  return created;
}

// Setup runs before a pipeline exists, so its later integration-health panel
// cannot help yet. Return recovery steps without forwarding upstream details.
function repositorySetupError(error: unknown, action: string): AppError {
  const status = githubStatus(error);
  const detail =
    status === 401
      ? 'GitHub authentication failed. Verify githubAppId and githubPrivateKey in Secrets Manager belong to the repository App, rather than the OAuth sign-in App.'
      : status === 404
        ? 'Verify owner/repository and the App installation ID. Install the configured GitHub App on this repository, include it in the installation selection, and check whether the installation was removed or suspended. GitHub sign-in alone does not grant repository access.'
        : status === 403
          ? 'Check installation suspension, approved repository permissions (Contents read access is needed), organization access restrictions, and GitHub rate limits. Approve pending App permission changes and retry after any rate limit clears.'
          : 'GitHub may be unavailable or rate limited. Check GitHub availability and installation access, then retry.';
  return new AppError(
    status === 401 || status === 404 ? 400 : 502,
    `Could not ${action}. ${detail} No stage branches were created.`,
  );
}
export async function createBranch(pipeline: Pipeline, branch: string) {
  const gh = await installation(pipeline),
    repo = repoArgs(pipeline);
  const { data } = await gh.repos.getBranch({
    ...repo,
    branch: pipeline.stages[0].branch,
  });
  await gh.git.createRef({
    ...repo,
    ref: `refs/heads/${branch}`,
    sha: data.commit.sha,
  });
  return `https://github.com/${pipeline.repository}/tree/${branch}`;
}
// Save the exact production baseline before any ref creation is attempted.
export async function createHotfixBranch(
  pipeline: Pipeline,
  branch: string,
  beforeCreate: (sha: string) => Promise<void>,
) {
  const gh = await installation(pipeline, 4000),
    repo = repoArgs(pipeline);
  const { data: repository } = await gh.repos.get(repo);
  if (
    repository.full_name?.toLowerCase() !== pipeline.repository.toLowerCase() ||
    repository.archived ||
    repository.disabled
  )
    throw new AppError(
      409,
      'Verify repository access and active status before creating a hotfix.',
    );
  const production = pipeline.stages.at(-1)!.branch;
  const { data: base } = await gh.repos.getBranch({
    ...repo,
    branch: production,
  });
  if (
    base.name !== production ||
    !/^[a-f0-9]{40}$/.test(base.commit?.sha ?? '')
  )
    throw new AppError(409, 'Could not verify the production branch baseline.');
  await beforeCreate(base.commit.sha);
  await gh.git.createRef({
    ...repo,
    ref: `refs/heads/${branch}`,
    sha: base.commit.sha,
  });
  return `https://github.com/${pipeline.repository}/tree/${branch}`;
}

// Retry only a confirmed missing branch. Never adopt an existing ref after an
// uncertain response or a name collision: its ownership cannot be established.
export async function retryMissingBranch(
  pipeline: Pipeline,
  branch: string,
  beforeCreate: () => Promise<void>,
) {
  const gh = await installation(pipeline),
    repo = repoArgs(pipeline);
  // Six sequential GitHub requests must leave room for persistence within the
  // hosted API's 29-second invocation limit.
  const request = { timeout: 3000 };
  let sha: string;
  try {
    const { data: repository } = await gh.repos.get({ ...repo, request });
    if (
      !Number.isSafeInteger(repository.id) ||
      repository.id <= 0 ||
      repository.full_name?.toLowerCase() !==
        pipeline.repository.toLowerCase() ||
      repository.archived ||
      repository.disabled
    )
      throw new AppError(
        409,
        'Verify the configured repository is accessible and active before retrying.',
      );
    const { data: base } = await gh.repos.getBranch({
      ...repo,
      branch: pipeline.stages[0].branch,
      request,
    });
    if (base.name !== pipeline.stages[0].branch || !base.commit?.sha)
      throw new AppError(
        409,
        'Could not verify the development branch baseline. Check integration health before retrying.',
      );
    sha = base.commit.sha;
    try {
      await gh.repos.getBranch({ ...repo, branch, request });
    } catch (error) {
      if (githubStatus(error) !== 404) throw error;
      // Verify repository access again before treating a 404 as a missing ref.
      const { data: current } = await gh.repos.get({ ...repo, request });
      if (
        current.id !== repository.id ||
        current.full_name?.toLowerCase() !== pipeline.repository.toLowerCase()
      )
        throw new AppError(
          409,
          'Repository access changed. Refresh integration health before retrying.',
        );
      const { data: prs } = await gh.pulls.list({
        ...repo,
        head: `${repo.owner}:${branch}`,
        state: 'all',
        per_page: 1,
        page: 1,
        request,
      });
      if (!Array.isArray(prs) || prs.length)
        throw new AppError(
          409,
          'A pull request may already use this branch. Ask an installation operator to inspect its history; branch creation was not retried.',
        );
      await beforeCreate();
      // createRef is create-only: a concurrent external creation fails safely.
      await gh.git.createRef({
        ...repo,
        ref: `refs/heads/${branch}`,
        sha,
        request,
      });
      return `https://github.com/${pipeline.repository}/tree/${branch}`;
    }
    throw new AppError(
      409,
      'The branch already exists. Creation may have succeeded despite the earlier failure, or the name may belong to other work. Ask an installation operator to inspect it; it was not adopted or changed.',
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      502,
      'Could not verify or create the missing branch. Check GitHub integration health, repository access, Contents write and Pull requests read permissions, branch rules and rate limits, then retry.',
    );
  }
}

export async function mergedCommit(
  pipeline: Pipeline,
  prNumber: number,
  base: string,
  head: string,
) {
  const gh = await installation(pipeline),
    repo = repoArgs(pipeline);
  const { data: pr } = await gh.pulls.get({ ...repo, pull_number: prNumber });
  const sha = verifiedPullRequest(pr, pipeline.repository, base, head);
  const { data: commit } = await gh.repos.getCommit({ ...repo, ref: sha });
  if (commit.parents.length !== 1)
    throw new AppError(
      409,
      'This PR was not squash merged. Exactly one parent is required.',
    );
  const { data: comparison } = await gh.repos.compareCommitsWithBasehead({
    ...repo,
    basehead: `${sha}...${base}`,
  });
  if (!['ahead', 'identical'].includes(comparison.status))
    throw new AppError(
      409,
      'The merged commit is no longer on the stage branch.',
    );
  return sha;
}

export async function mergePullRequest(
  pipeline: Pipeline,
  prNumber: number,
  base: string,
  head: string,
) {
  return withMergeLock(pipeline.repository, base, async () => {
    const gh = await installation(pipeline),
      repo = repoArgs(pipeline);
    const { data: pr } = await gh.pulls.get({ ...repo, pull_number: prNumber });
    // Validate before merging: a supplied PR number must never merge unrelated work.
    validatePullRequestBranches(pr, pipeline.repository, base, head);
    if (!pr.merged) {
      if (pr.state !== 'open' || pr.draft)
        throw new AppError(
          409,
          'The PR must be open and ready for review before promotion.',
        );
      const target = (await gh.repos.getBranch({ ...repo, branch: base })).data
        .commit.sha;
      const comparison = (
        await gh.repos.compareCommitsWithBasehead({
          ...repo,
          basehead: `${target}...${pr.head.sha}`,
        })
      ).data;
      if (['behind', 'diverged'].includes(comparison.status)) {
        try {
          const update = await gh.pulls.updateBranch({
            ...repo,
            pull_number: prNumber,
            expected_head_sha: pr.head.sha,
          });
          if (update.status !== 202)
            throw new AppError(
              502,
              'GitHub did not confirm the PR branch update. Refresh the PR before retrying.',
            );
        } catch (error) {
          if (error instanceof AppError) throw error;
          if ([403, 409, 422].includes(Number(githubStatus(error))))
            throw new AppError(
              409,
              `PR #${prNumber} needs the latest ${base} changes. Resolve conflicts or update its branch in GitHub, complete required reviews and checks, then retry Promote.`,
            );
          throw error;
        }
        // Never reuse approvals/checks from the old head or merge in the update request.
        throw new AppError(
          409,
          `Updated PR #${prNumber} with the latest ${base} changes. Wait for fresh checks and any required reviews, then retry Promote.`,
        );
      }
      if (!['ahead', 'identical'].includes(comparison.status))
        throw new AppError(
          409,
          'Could not verify the PR against the current target branch. Refresh and retry.',
        );
      const currentTarget = (
        await gh.repos.getBranch({ ...repo, branch: base })
      ).data.commit.sha;
      if (currentTarget !== target)
        throw new AppError(
          409,
          'The target branch changed during validation. Retry Promote against the latest branch.',
        );
      try {
        const result = await gh.pulls.merge({
          ...repo,
          pull_number: prNumber,
          merge_method: 'squash',
          sha: pr.head.sha,
        });
        if (!result.data.merged)
          throw new AppError(
            409,
            `GitHub could not merge PR #${prNumber}. ${result.data.message}`,
          );
      } catch (error) {
        if (error instanceof AppError) throw error;
        if ([403, 405, 409, 422].includes(Number(githubStatus(error))))
          throw new AppError(
            409,
            `GitHub blocked PR #${prNumber}. Complete required reviews and checks, resolve conflicts, and retry Promote.`,
          );
        throw error;
      }
    }
    // Already merged PRs are safe to retry if saving app state previously failed.
    return mergedCommit(pipeline, prNumber, base, head);
  });
}

export async function closeDevelopmentPullRequests(
  pipeline: Pipeline,
  item: WorkItem,
) {
  const gh = await installation(pipeline),
    repo = repoArgs(pipeline);
  const prs = await gh.paginate(gh.pulls.list, {
    ...repo,
    state: 'all',
    head: `${repo.owner}:${item.branch}`,
    base: pipeline.stages[initialStageIndex(pipeline, item)].branch,
    per_page: 100,
  });
  if (prs.some((pr) => pr.merged_at))
    throw new AppError(
      409,
      'This work item is already merged. Sync its PR instead.',
    );
  // Failed creation can mean the branch already belonged to someone else.
  for (const pr of prs.filter(
    (pr) => item.status === 'in_progress' && pr.state === 'open',
  )) {
    await gh.pulls.update({ ...repo, pull_number: pr.number, state: 'closed' });
  }
  if (item.hotfix) {
    for (const summary of prs) {
      const { data: pr } = await gh.pulls.get({
        ...repo,
        pull_number: summary.number,
      });
      validatePullRequestBranches(
        pr,
        pipeline.repository,
        pipeline.stages.at(-1)!.branch,
        item.branch,
      );
      if (pr.merged)
        throw new AppError(
          409,
          'This hotfix PR was merged. Reconcile GitHub instead of discarding.',
        );
    }
  }
}

// Reuse closed/merged PRs too: a later push must not undo a human decision to close one.
export async function ensureDevelopmentPullRequest(
  pipeline: Pipeline,
  item: WorkItem,
) {
  const gh = await installation(pipeline),
    repo = repoArgs(pipeline);
  const query = {
    ...repo,
    state: 'all' as const,
    head: `${repo.owner}:${item.branch}`,
    base: pipeline.stages[initialStageIndex(pipeline, item)].branch,
    per_page: 100,
  };
  const existing = (await gh.paginate(gh.pulls.list, query))[0];
  if (existing) return existing.number;
  const { data: comparison } = await gh.repos.compareCommitsWithBasehead({
    ...repo,
    basehead: `${pipeline.stages[initialStageIndex(pipeline, item)].branch}...${item.branch}`,
  });
  if (comparison.ahead_by === 0) return undefined; // Initial branch creation has no development commits.
  try {
    return (
      await gh.pulls.create({
        ...repo,
        head: item.branch,
        base: pipeline.stages[initialStageIndex(pipeline, item)].branch,
        title: `${item.key}: ${item.title}`,
        body: `${item.hotfix ? `HOTFIX: ${item.hotfix.reason}\nApproved route by ${item.hotfix.policyApprovedBy} at ${item.hotfix.policyApprovedAt}. Production baseline: ${item.hotfix.baselineSha}. Required GitHub reviews/checks and environment deployment approvals still apply. Earlier-stage propagation remains required after merge.\n\n` : ''}Work item: ${item.key}\nOwner: ${item.ownerEmail}\n\n${item.hotfix ? 'Review this PR, then use Merge hotfix in ReleaseStride. No earlier-stage acceptance or deployment success is inferred.' : `Review this PR, then choose Promote in ReleaseStride to squash merge into ${pipeline.stages[0].branch} and prepare the next stage PR.`}`,
      })
    ).data.number;
  } catch (error) {
    // Concurrent deliveries may race between the lookup and creation.
    if (githubStatus(error) === 422) {
      const concurrent = (await gh.paginate(gh.pulls.list, query))[0];
      if (concurrent) return concurrent.number;
    }
    throw error;
  }
}

// Preserve existing write/admin access instead of changing a collaborator's role.
export async function ensureRepositoryCollaborator(
  pipeline: Pipeline,
  username: string,
): Promise<'active' | 'invited'> {
  const gh = await installation(pipeline),
    repo = repoArgs(pipeline);
  try {
    try {
      const { data } = await gh.repos.getCollaboratorPermissionLevel({
        ...repo,
        username,
      });
      if (['admin', 'write', 'maintain'].includes(data.permission))
        return 'active';
    } catch (error) {
      if (githubStatus(error) !== 404) throw error;
    }
    const result = await gh.repos.addCollaborator({
      ...repo,
      username,
      permission: 'push',
    });
    return result.status === 201 ? 'invited' : 'active';
  } catch (error) {
    const status = githubStatus(error);
    throw new AppError(
      status === 403 ? 403 : 502,
      `Could not grant @${username} write access to ${pipeline.repository}. Check the GitHub username, GitHub App Administration write permission and installation approval, and organization collaborator policies. Membership was not saved. Any invitations already sent are retained; retry saving to continue.`,
    );
  }
}
