import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pipeline, WorkItem } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  listCollaborators: vi.fn(),
  getByUsername: vi.fn(),
  get: vi.fn(),
  getCommit: vi.fn(),
  merge: vi.fn(),
  updateBranch: vi.fn(),
  getCollaboratorPermissionLevel: vi.fn(),
  addCollaborator: vi.fn(),
  getBranch: vi.fn(),
  paginate: vi.fn(),
  list: vi.fn(),
  update: vi.fn(),
  createRef: vi.fn(),
  create: vi.fn(),
  compareCommitsWithBasehead: vi.fn(),
}));
vi.mock('../src/server/config.js', () => ({ config: mocks.config }));
vi.mock('@octokit/rest', () => ({
  Octokit: class {
    users = { getByUsername: mocks.getByUsername };
    repos = mocks;
    git = { createRef: mocks.createRef };
    paginate = mocks.paginate;
    pulls = {
      get: mocks.get,
      merge: mocks.merge,
      updateBranch: mocks.updateBranch,
      list: mocks.list,
      update: mocks.update,
      create: mocks.create,
    };
  },
}));
vi.mock('../src/server/merge-lock.js', () => ({
  withMergeLock: async (
    _repo: string,
    _branch: string,
    operation: () => Promise<unknown>,
  ) => operation(),
}));
import {
  createHotfixBranch,
  retryMissingBranch,
  findRepositoryInstallation,
  listRepositoryCollaborators,
  lookupGithubMember,
  ensureRepositoryCollaborator,
  closeDevelopmentPullRequests,
  prepareRepository,
  ensureDevelopmentPullRequest,
  mergePullRequest,
} from '../src/server/github.js';
const pipeline: Pipeline = {
  id: 'test',
  name: 'Test',
  repository: 'owner/repo',
  installationId: 1,
  stages: [
    { name: 'Integration', branch: 'integration' },
    { name: 'Production', branch: 'main' },
  ],
  members: ['developer@example.com'],
  active: true,
  version: 1,
  createdAt: '',
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.config.mockResolvedValue({
    githubAppId: 'test-app',
    githubPrivateKey: 'test-key',
  });
  mocks.get.mockResolvedValue({
    data: {
      full_name: 'owner/repo',
      archived: false,
      allow_squash_merge: true,
      allow_merge_commit: false,
      allow_rebase_merge: false,
    },
  });
});
describe('GitHub member lookup', () => {
  it('returns public email and the canonical username', async () => {
    mocks.getByUsername.mockResolvedValue({
      data: {
        login: 'octocat',
        name: 'Octocat',
        type: 'User',
        email: 'octocat@example.com',
      },
    });
    await expect(lookupGithubMember(pipeline, 'Octocat')).resolves.toEqual({
      email: 'octocat@example.com',
      githubLogin: 'octocat',
      name: 'Octocat',
    });
    expect(mocks.addCollaborator).not.toHaveBeenCalled();
  });
  it('does not invent an email when the profile email is private', async () => {
    mocks.getByUsername.mockResolvedValue({
      data: { login: 'octocat', type: 'User', email: null, name: null },
    });
    await expect(lookupGithubMember(pipeline, 'octocat')).resolves.toEqual({
      email: '',
      githubLogin: 'octocat',
      name: 'octocat',
    });
  });
  it.each(['Organization', 'Bot'])('rejects a %s account', async (type) => {
    mocks.getByUsername.mockResolvedValue({ data: { type } });
    await expect(lookupGithubMember(pipeline, 'octocat')).rejects.toMatchObject(
      { status: 400 },
    );
  });
  it.each([
    [404, 404],
    [403, 502],
    [500, 502],
  ])('handles GitHub errors: %s', async (status, expected) => {
    mocks.getByUsername.mockRejectedValue({ status });
    await expect(lookupGithubMember(pipeline, 'octocat')).rejects.toMatchObject(
      { status: expected },
    );
  });
});
describe('repository stage preparation', () => {
  const sha = (letter: string) => letter.repeat(40);
  const stages = [
    { name: 'Integration', branch: 'integration' },
    { name: 'UAT', branch: 'uat' },
    { name: 'Staging', branch: 'staging' },
    { name: 'Production', branch: 'main' },
  ];
  function repository(heads: Record<string, string>) {
    mocks.getBranch.mockImplementation(async ({ branch }) => {
      if (!heads[branch]) throw { status: 404 };
      return { data: { commit: { sha: heads[branch] } } };
    });
    mocks.createRef.mockImplementation(async ({ ref, sha }) => {
      heads[ref.replace('refs/heads/', '')] = sha;
      return { data: { object: { sha } } };
    });
  }
  it.each([
    [401, 400, 'authentication failed'],
    [404, 400, 'App installation ID'],
    [403, 502, 'rate limits'],
    [429, 502, 'Check GitHub availability'],
    [503, 502, 'Check GitHub availability'],
    [undefined, 502, 'Check GitHub availability'],
  ])(
    'explains repository read failure %s without exposing upstream details or creating branches',
    async (status, expected, guidance) => {
      mocks.get.mockRejectedValue({
        status,
        message: 'private-token',
        response: { data: 'private-payload' },
      });
      const error = await prepareRepository(pipeline).catch((error) => error);
      expect(error).toMatchObject({
        status: expected,
        message: expect.stringContaining(guidance!),
      });
      expect(error.message).toContain('No stage branches were created');
      expect(error.message).not.toContain('private-');
      expect(mocks.getBranch).not.toHaveBeenCalled();
      expect(mocks.createRef).not.toHaveBeenCalled();
    },
  );
  it('explains missing repository App credentials before contacting GitHub', async () => {
    mocks.config.mockResolvedValue({
      githubClientId: 'oauth',
      githubClientSecret: 'private-oauth',
    });
    await expect(prepareRepository(pipeline)).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('Secrets Manager'),
    });
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it('redacts initialization failures and provides credential recovery', async () => {
    mocks.config.mockRejectedValue(new Error('private-secret'));
    await expect(prepareRepository(pipeline)).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining(
        'OAuth sign-in credentials are separate',
      ),
    });
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it.each([
    { full_name: 'renamed/repo' },
    { full_name: undefined },
    { disabled: true },
    { allow_merge_commit: undefined },
    { allow_rebase_merge: undefined },
    { allow_squash_merge: undefined },
  ])(
    'stops before branch reads for unverifiable or incompatible repository settings %j',
    async (patch) => {
      mocks.get.mockResolvedValue({
        data: {
          full_name: 'owner/repo',
          allow_squash_merge: true,
          allow_merge_commit: false,
          allow_rebase_merge: false,
          ...patch,
        },
      });
      await expect(prepareRepository(pipeline)).rejects.toThrow();
      expect(mocks.getBranch).not.toHaveBeenCalled();
      expect(mocks.createRef).not.toHaveBeenCalled();
    },
  );
  it('accepts a case-only repository name difference', async () => {
    mocks.get.mockResolvedValue({
      data: {
        full_name: 'OWNER/Repo',
        allow_squash_merge: true,
        allow_merge_commit: false,
        allow_rebase_merge: false,
      },
    });
    repository({ integration: sha('b'), main: sha('a') });
    await expect(prepareRepository(pipeline)).resolves.toEqual([]);
  });
  it.each([401, 403, 429, 500])(
    'explains stage read failure %s and never treats it as a missing branch',
    async (status) => {
      mocks.getBranch.mockImplementation(async ({ branch }) => {
        if (branch === 'main') throw { status, message: 'private-secret' };
        throw { status: 404 };
      });
      const error = await prepareRepository(pipeline).catch((error) => error);
      expect(error.message).toContain('Could not read stage branch "main"');
      expect(error.message).not.toContain('private-secret');
      expect(mocks.createRef).not.toHaveBeenCalled();
    },
  );
  it('creates missing stages backward, using the immediately next stage', async () => {
    repository({ main: sha('a') });
    await expect(prepareRepository({ ...pipeline, stages })).resolves.toEqual([
      'staging',
      'uat',
      'integration',
    ]);
    expect(mocks.createRef.mock.calls.map(([args]) => args)).toEqual(
      ['staging', 'uat', 'integration'].map((branch) => ({
        owner: 'owner',
        repo: 'repo',
        ref: `refs/heads/${branch}`,
        sha: sha('a'),
      })),
    );
  });
  it('preserves existing stage heads and uses each immediate neighbor as the base', async () => {
    repository({ main: sha('a'), uat: sha('b') });
    await expect(prepareRepository({ ...pipeline, stages })).resolves.toEqual([
      'staging',
      'integration',
    ]);
    expect(mocks.createRef).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ ref: 'refs/heads/staging', sha: sha('a') }),
    );
    expect(mocks.createRef).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ ref: 'refs/heads/integration', sha: sha('b') }),
    );
  });
  it('requires the final base branch before creating any branches', async () => {
    repository({ integration: sha('b') });
    await expect(prepareRepository(pipeline)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining(
        'Final stage "Production" needs an existing base branch "main"',
      ),
    });
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it('leaves already configured branches untouched', async () => {
    repository({ integration: sha('b'), main: sha('a') });
    await expect(prepareRepository(pipeline)).resolves.toEqual([]);
    expect(mocks.getBranch).toHaveBeenCalledTimes(2);
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it('does not create branches when reading any stage is forbidden', async () => {
    const denied = { status: 403 };
    mocks.getBranch.mockImplementation(async ({ branch }) => {
      if (branch === 'integration') throw denied;
      return { data: { commit: { sha: sha('a') } } };
    });
    await expect(prepareRepository(pipeline)).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining('Could not read stage branch'),
    });
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it('reuses a concurrently created branch and its actual head', async () => {
    repository({ main: sha('a') });
    mocks.createRef.mockImplementationOnce(async () => {
      mocks.getBranch.mockResolvedValue({
        data: { commit: { sha: sha('b') } },
      });
      throw { status: 422 };
    });
    await expect(
      prepareRepository({
        ...pipeline,
        stages: [stages[0], stages[2], stages[3]],
      }),
    ).resolves.toEqual(['integration']);
    expect(mocks.createRef).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ ref: 'refs/heads/integration', sha: sha('b') }),
    );
  });
  it('keeps completed branch creation retryable after a partial failure', async () => {
    repository({ main: sha('a') });
    mocks.createRef
      .mockImplementationOnce(async ({ ref, sha }) => {
        mocks.getBranch.mockImplementation(async ({ branch }) => {
          if (branch === 'main' || branch === 'staging')
            return { data: { commit: { sha } } };
          throw { status: 404 };
        });
        return { data: { object: { sha } } };
      })
      .mockRejectedValueOnce({ status: 403 });
    await expect(
      prepareRepository({ ...pipeline, stages }),
    ).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining(
        'Any branches already created are retained',
      ),
    });
    mocks.createRef.mockClear();
    await expect(prepareRepository({ ...pipeline, stages })).resolves.toEqual([
      'uat',
      'integration',
    ]);
    expect(mocks.createRef.mock.calls.map(([args]) => args.ref)).toEqual([
      'refs/heads/uat',
      'refs/heads/integration',
    ]);
  });
  it('reports validation failures when the ref was not concurrently created', async () => {
    repository({ main: sha('a') });
    mocks.createRef.mockRejectedValue({ status: 422 });
    await expect(prepareRepository(pipeline)).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining(
        'Could not create stage branch "integration" from "main"',
      ),
    });
  });
  it('validates repository merge settings before creating branches', async () => {
    mocks.get.mockResolvedValue({
      data: { full_name: 'owner/repo', archived: true },
    });
    await expect(prepareRepository(pipeline)).rejects.toMatchObject({
      status: 400,
    });
    expect(mocks.getBranch).not.toHaveBeenCalled();
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
});

describe('development pull request discard', () => {
  const item = { branch: 'WI-123', status: 'in_progress' } as WorkItem;
  it('checks every page and refuses merged work before closing anything', async () => {
    mocks.paginate.mockResolvedValue([
      { number: 1, state: 'open' },
      { number: 2, merged_at: '2026-12-20' },
    ]);
    await expect(
      closeDevelopmentPullRequests(pipeline, item),
    ).rejects.toMatchObject({ status: 409 });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.paginate).toHaveBeenCalledWith(
      mocks.list,
      expect.objectContaining({
        head: 'owner:WI-123',
        base: 'integration',
        state: 'all',
      }),
    );
  });
  it('closes open matching PRs while preserving already closed PRs', async () => {
    mocks.paginate.mockResolvedValue([
      { number: 1, state: 'open' },
      { number: 2, state: 'closed' },
    ]);
    await closeDevelopmentPullRequests(pipeline, item);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
      owner: 'owner',
      repo: 'repo',
      pull_number: 1,
      state: 'closed',
    });
  });
  it('does not close existing PRs when branch creation failed or collided', async () => {
    mocks.paginate.mockResolvedValue([{ number: 1, state: 'open' }]);
    await closeDevelopmentPullRequests(pipeline, { ...item, status: 'failed' });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});

describe('automatic development PRs', () => {
  const item = {
    branch: 'work/000123',
    key: 'TASK-1',
    title: 'Build feature',
    ownerEmail: 'dev@example.com',
  } as WorkItem;
  it('opens a PR into the first stage once commits are pushed', async () => {
    mocks.paginate.mockResolvedValue([]);
    mocks.compareCommitsWithBasehead.mockResolvedValue({
      data: { ahead_by: 1 },
    });
    mocks.create.mockResolvedValue({ data: { number: 27 } });
    expect(await ensureDevelopmentPullRequest(pipeline, item)).toBe(27);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        head: item.branch,
        base: 'integration',
        title: 'TASK-1: Build feature',
      }),
    );
  });
  it('ignores initial branch creation without new commits', async () => {
    mocks.paginate.mockResolvedValue([]);
    mocks.compareCommitsWithBasehead.mockResolvedValue({
      data: { ahead_by: 0 },
    });
    expect(await ensureDevelopmentPullRequest(pipeline, item)).toBeUndefined();
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(['open', 'closed'])(
    'reuses an existing %s PR on later pushes or redelivery',
    async (state) => {
      mocks.paginate.mockResolvedValue([{ number: 27, state }]);
      expect(await ensureDevelopmentPullRequest(pipeline, item)).toBe(27);
      expect(mocks.create).not.toHaveBeenCalled();
    },
  );
  it('recovers a concurrent creation without duplicating the PR', async () => {
    mocks.paginate
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ number: 28 }]);
    mocks.compareCommitsWithBasehead.mockResolvedValue({
      data: { ahead_by: 1 },
    });
    mocks.create.mockRejectedValue({ status: 422 });
    expect(await ensureDevelopmentPullRequest(pipeline, item)).toBe(28);
  });
  it('reports other creation failures for redelivery', async () => {
    mocks.paginate.mockResolvedValue([]);
    mocks.compareCommitsWithBasehead.mockResolvedValue({
      data: { ahead_by: 1 },
    });
    mocks.create.mockRejectedValue({ status: 403 });
    await expect(
      ensureDevelopmentPullRequest(pipeline, item),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('repository collaborator access', () => {
  it.each(['admin', 'write', 'maintain'])(
    'preserves existing %s access',
    async (permission) => {
      mocks.getCollaboratorPermissionLevel.mockResolvedValue({
        data: { permission },
      });
      expect(await ensureRepositoryCollaborator(pipeline, 'octocat')).toBe(
        'active',
      );
      expect(mocks.addCollaborator).not.toHaveBeenCalled();
    },
  );
  it('invites a new collaborator with write permission', async () => {
    mocks.getCollaboratorPermissionLevel.mockRejectedValue({ status: 404 });
    mocks.addCollaborator.mockResolvedValue({ status: 201 });
    expect(await ensureRepositoryCollaborator(pipeline, 'octocat')).toBe(
      'invited',
    );
    expect(mocks.addCollaborator).toHaveBeenCalledExactlyOnceWith({
      owner: 'owner',
      repo: 'repo',
      username: 'octocat',
      permission: 'push',
    });
  });
  it('upgrades read access and recognizes immediately active access', async () => {
    mocks.getCollaboratorPermissionLevel.mockResolvedValue({
      data: { permission: 'read' },
    });
    mocks.addCollaborator.mockResolvedValue({ status: 204 });
    expect(await ensureRepositoryCollaborator(pipeline, 'octocat')).toBe(
      'active',
    );
  });
  it.each([403, 404, 422])(
    'explains a failed invitation (%s)',
    async (status) => {
      mocks.getCollaboratorPermissionLevel.mockRejectedValue({ status: 404 });
      mocks.addCollaborator.mockRejectedValue({ status });
      await expect(
        ensureRepositoryCollaborator(pipeline, 'octocat'),
      ).rejects.toMatchObject({
        message: expect.stringContaining('Membership was not saved'),
      });
    },
  );
  it('does not grant access if the permissions lookup fails', async () => {
    mocks.getCollaboratorPermissionLevel.mockRejectedValue({ status: 403 });
    await expect(
      ensureRepositoryCollaborator(pipeline, 'octocat'),
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.addCollaborator).not.toHaveBeenCalled();
  });
});

describe('merge on promotion', () => {
  const head = 'a'.repeat(40),
    merged = 'b'.repeat(40);
  const pr = {
    merged: false,
    state: 'open',
    draft: false,
    base: { ref: 'integration', repo: { full_name: 'owner/repo' } },
    head: { ref: 'work/000123', sha: head, repo: { full_name: 'owner/repo' } },
    merge_commit_sha: null as string | null,
  };
  beforeEach(() => {
    mocks.get.mockResolvedValueOnce({ data: pr }).mockResolvedValue({
      data: { ...pr, merged: true, merge_commit_sha: merged },
    });
    mocks.merge.mockResolvedValue({ data: { merged: true } });
    mocks.getBranch.mockResolvedValue({
      data: { commit: { sha: 'c'.repeat(40) } },
    });
    mocks.updateBranch.mockResolvedValue({ status: 202 });
    mocks.getCommit.mockResolvedValue({ data: { parents: [{ sha: head }] } });
    mocks.compareCommitsWithBasehead.mockResolvedValue({
      data: { status: 'ahead' },
    });
  });
  it('squash merges an open PR with a head SHA guard before verifying it', async () => {
    expect(
      await mergePullRequest(pipeline, 27, 'integration', 'work/000123'),
    ).toBe(merged);
    expect(mocks.merge).toHaveBeenCalledExactlyOnceWith({
      owner: 'owner',
      repo: 'repo',
      pull_number: 27,
      merge_method: 'squash',
      sha: head,
    });
  });
  it('accepts an already merged PR without merging it twice', async () => {
    mocks.get.mockReset().mockResolvedValue({
      data: { ...pr, merged: true, merge_commit_sha: merged },
    });
    expect(
      await mergePullRequest(pipeline, 27, 'integration', 'work/000123'),
    ).toBe(merged);
    expect(mocks.merge).not.toHaveBeenCalled();
  });
  it.each([
    { base: { ...pr.base, ref: 'main' } },
    { head: { ...pr.head, ref: 'unrelated' } },
    { head: { ...pr.head, repo: { full_name: 'fork/repo' } } },
    { base: { ...pr.base, repo: { full_name: 'other/repo' } } },
    { state: 'closed' },
    { draft: true },
  ])(
    'refuses unrelated, closed or draft PRs before making any changes (%j)',
    async (patch) => {
      mocks.get.mockReset().mockResolvedValue({ data: { ...pr, ...patch } });
      await expect(
        mergePullRequest(pipeline, 27, 'integration', 'work/000123'),
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.merge).not.toHaveBeenCalled();
    },
  );
  it.each([403, 405, 409, 422])(
    'explains a blocked merge without marking it complete (%s)',
    async (status) => {
      mocks.merge.mockRejectedValue({ status });
      await expect(
        mergePullRequest(pipeline, 27, 'integration', 'work/000123'),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining(
          'Complete required reviews and checks',
        ),
      });
      expect(mocks.getCommit).not.toHaveBeenCalled();
    },
  );
  it('checks the merge response and still requires a squash commit on the target', async () => {
    mocks.merge.mockResolvedValue({
      data: { merged: false, message: 'Checks pending' },
    });
    await expect(
      mergePullRequest(pipeline, 27, 'integration', 'work/000123'),
    ).rejects.toThrow('Checks pending');
    mocks.get.mockReset().mockResolvedValue({
      data: { ...pr, merged: true, merge_commit_sha: merged },
    });
    mocks.getCommit.mockResolvedValue({ data: { parents: [{}, {}] } });
    await expect(
      mergePullRequest(pipeline, 27, 'integration', 'work/000123'),
    ).rejects.toThrow('not squash merged');
  });
});

describe('repository collaborator discovery', () => {
  let installationId = 100;
  const directoryPipeline = () => ({
    ...pipeline,
    installationId: ++installationId,
  });
  it('enriches collaborators with profile names and public emails and leaves private emails empty', async () => {
    mocks.listCollaborators.mockResolvedValue({
      data: [
        { id: 1, login: 'public-user', type: 'User', role_name: 'admin' },
        { id: 2, login: 'private-user', type: 'User', role_name: 'read' },
        { id: 3, login: 'robot', type: 'Bot' },
      ],
    });
    mocks.getByUsername.mockImplementation(async ({ username }) => ({
      data: {
        login: username,
        name: username === 'public-user' ? 'Public Person' : null,
        email: username === 'public-user' ? 'PERSON@Example.com' : null,
      },
    }));
    const result = await listRepositoryCollaborators(directoryPipeline(), 1);
    expect(result).toEqual({
      collaborators: [
        {
          id: 1,
          githubLogin: 'public-user',
          name: 'Public Person',
          email: 'person@example.com',
          repositoryRole: 'admin',
        },
        {
          id: 2,
          githubLogin: 'private-user',
          name: 'private-user',
          email: '',
          repositoryRole: 'read',
        },
      ],
      nextPage: null,
    });
    expect(mocks.getByUsername).toHaveBeenCalledTimes(2);
    expect(mocks.getByUsername).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: {
          accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
        },
      }),
    );
    expect(mocks.addCollaborator).not.toHaveBeenCalled();
  });
  it('paginates the original list even when a page includes bots', async () => {
    mocks.listCollaborators.mockResolvedValue({
      data: Array.from({ length: 20 }, (_, id) => ({
        id,
        login: `bot-${id}`,
        type: 'Bot',
      })),
    });
    expect(await listRepositoryCollaborators(directoryPipeline(), 3)).toEqual({
      collaborators: [],
      nextPage: 4,
    });
    expect(mocks.listCollaborators).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'owner',
        repo: 'repo',
        affiliation: 'all',
        page: 3,
        per_page: 20,
      }),
    );
    expect(mocks.getByUsername).not.toHaveBeenCalled();
  });
  it('keeps a collaborator visible when the profile request fails', async () => {
    mocks.listCollaborators.mockResolvedValue({
      data: [{ id: 4, login: 'unavailable', type: 'User', role_name: 'write' }],
    });
    mocks.getByUsername.mockRejectedValue({ status: 429 });
    expect(
      (await listRepositoryCollaborators(directoryPipeline(), 1)).collaborators,
    ).toEqual([
      {
        id: 4,
        githubLogin: 'unavailable',
        name: 'unavailable',
        email: '',
        repositoryRole: 'write',
        profileUnavailable: true,
      },
    ]);
  });
  it('caches public profiles but checks current repository access on every sync', async () => {
    const repo = directoryPipeline();
    mocks.listCollaborators.mockResolvedValue({
      data: [{ id: 5, login: 'cached-user', type: 'User', role_name: 'write' }],
    });
    mocks.getByUsername.mockResolvedValue({
      data: {
        login: 'cached-user',
        name: 'Cached',
        email: 'cached@example.com',
      },
    });
    await listRepositoryCollaborators(repo, 1);
    mocks.listCollaborators.mockResolvedValue({ data: [] });
    expect(await listRepositoryCollaborators(repo, 1)).toEqual({
      collaborators: [],
      nextPage: null,
    });
    mocks.listCollaborators.mockResolvedValue({
      data: [{ id: 5, login: 'cached-user', type: 'User', role_name: 'read' }],
    });
    expect(
      (await listRepositoryCollaborators(repo, 1)).collaborators[0]
        .repositoryRole,
    ).toBe('read');
    expect(mocks.getByUsername).toHaveBeenCalledTimes(1);
    expect(mocks.listCollaborators).toHaveBeenCalledTimes(3);
  });
  it('limits concurrent profile requests to five', async () => {
    const people = Array.from({ length: 12 }, (_, id) => ({
      id,
      login: `concurrent-${id}`,
      type: 'User',
    }));
    mocks.listCollaborators.mockResolvedValue({ data: people });
    let active = 0,
      maximum = 0;
    mocks.getByUsername.mockImplementation(async ({ username }) => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 0));
      active--;
      return { data: { login: username, name: null, email: null } };
    });
    expect(
      (await listRepositoryCollaborators(directoryPipeline(), 1)).collaborators,
    ).toHaveLength(12);
    expect(maximum).toBeLessThanOrEqual(5);
  });
  it('reports list failures without representing them as an empty repository', async () => {
    mocks.listCollaborators.mockRejectedValue({ status: 403 });
    await expect(
      listRepositoryCollaborators(directoryPipeline(), 1),
    ).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining('Could not load GitHub collaborators'),
    });
  });
});

it('explains missing App credentials before attempting installation discovery', async () => {
  mocks.config.mockResolvedValue({ githubAppId: '', githubPrivateKey: '' });
  await expect(findRepositoryInstallation('owner/repo')).rejects.toMatchObject({
    status: 503,
    message: expect.stringContaining('Secrets Manager'),
  });
});

it('updates a stale PR against the latest target and waits for new checks instead of merging', async () => {
  const head = 'a'.repeat(40),
    target = 'b'.repeat(40);
  mocks.get.mockResolvedValue({
    data: {
      merged: false,
      state: 'open',
      draft: false,
      base: { ref: 'integration', repo: { full_name: 'owner/repo' } },
      head: {
        ref: 'work/000123',
        sha: head,
        repo: { full_name: 'owner/repo' },
      },
    },
  });
  mocks.getBranch.mockResolvedValue({ data: { commit: { sha: target } } });
  mocks.compareCommitsWithBasehead.mockResolvedValue({
    data: { status: 'diverged' },
  });
  mocks.updateBranch.mockResolvedValue({ status: 202 });
  await expect(
    mergePullRequest(pipeline, 27, 'integration', 'work/000123'),
  ).rejects.toMatchObject({
    status: 409,
    message: expect.stringContaining('Wait for fresh checks'),
  });
  expect(mocks.updateBranch).toHaveBeenCalledExactlyOnceWith({
    owner: 'owner',
    repo: 'repo',
    pull_number: 27,
    expected_head_sha: head,
  });
  expect(mocks.merge).not.toHaveBeenCalled();
});

it.each([403, 409, 422])(
  'retains a stale promotion for manual conflict resolution when updating is blocked (%s)',
  async (status) => {
    mocks.get.mockResolvedValue({
      data: {
        merged: false,
        state: 'open',
        draft: false,
        base: { ref: 'integration', repo: { full_name: 'owner/repo' } },
        head: {
          ref: 'work/000123',
          sha: 'a'.repeat(40),
          repo: { full_name: 'owner/repo' },
        },
      },
    });
    mocks.getBranch.mockResolvedValue({
      data: { commit: { sha: 'b'.repeat(40) } },
    });
    mocks.compareCommitsWithBasehead.mockResolvedValue({
      data: { status: 'diverged' },
    });
    mocks.updateBranch.mockRejectedValue({ status });
    await expect(
      mergePullRequest(pipeline, 27, 'integration', 'work/000123'),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Resolve conflicts'),
    });
    expect(mocks.merge).not.toHaveBeenCalled();
  },
);

it('refuses a merge if the target advances during live validation', async () => {
  mocks.get.mockResolvedValue({
    data: {
      merged: false,
      state: 'open',
      draft: false,
      base: { ref: 'integration', repo: { full_name: 'owner/repo' } },
      head: {
        ref: 'work/000123',
        sha: 'a'.repeat(40),
        repo: { full_name: 'owner/repo' },
      },
    },
  });
  mocks.getBranch
    .mockResolvedValueOnce({ data: { commit: { sha: 'b'.repeat(40) } } })
    .mockResolvedValueOnce({ data: { commit: { sha: 'c'.repeat(40) } } });
  mocks.compareCommitsWithBasehead.mockResolvedValue({
    data: { status: 'ahead' },
  });
  await expect(
    mergePullRequest(pipeline, 27, 'integration', 'work/000123'),
  ).rejects.toMatchObject({
    status: 409,
    message: expect.stringContaining('target branch changed'),
  });
  expect(mocks.merge).not.toHaveBeenCalled();
});

describe('safe retry of missing work branches', () => {
  const begin = vi.fn();
  beforeEach(() => {
    begin.mockReset();
    mocks.get.mockResolvedValue({
      data: {
        id: 42,
        full_name: pipeline.repository,
        archived: false,
        disabled: false,
      },
    });
    mocks.getBranch.mockImplementation(async ({ branch }) => {
      if (branch === pipeline.stages[0].branch)
        return { data: { name: branch, commit: { sha: 'current-base' } } };
      throw { status: 404 };
    });
    mocks.list.mockResolvedValue({ data: [] });
    mocks.createRef.mockResolvedValue({});
  });
  it('verifies access, baseline and absent ref/PR history before persisting intent and creating only the same branch', async () => {
    begin.mockImplementation(() => {
      expect(mocks.get).toHaveBeenCalledTimes(2);
      expect(mocks.list).toHaveBeenCalledWith(
        expect.objectContaining({
          head: 'owner:work/000001',
          state: 'all',
          per_page: 1,
          page: 1,
        }),
      );
      expect(mocks.createRef).not.toHaveBeenCalled();
    });
    await expect(
      retryMissingBranch(pipeline, 'work/000001', begin),
    ).resolves.toBe('https://github.com/owner/repo/tree/work/000001');
    expect(begin).toHaveBeenCalledOnce();
    expect(mocks.createRef).toHaveBeenCalledExactlyOnceWith({
      owner: 'owner',
      repo: 'repo',
      ref: 'refs/heads/work/000001',
      sha: 'current-base',
      request: { timeout: 3000 },
    });
  });
  it('never adopts an existing branch even if its head equals the baseline', async () => {
    mocks.getBranch.mockResolvedValue({
      data: { name: 'integration', commit: { sha: 'current-base' } },
    });
    await expect(
      retryMissingBranch(pipeline, 'work/000001', begin),
    ).rejects.toThrow('branch already exists');
    expect(begin).not.toHaveBeenCalled();
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it.each(['open', 'closed', 'merged'])(
    'refuses a missing branch with %s PR history',
    async (state) => {
      mocks.list.mockResolvedValue({ data: [{ state, body: 'private-body' }] });
      await expect(
        retryMissingBranch(pipeline, 'work/000001', begin),
      ).rejects.toThrow('pull request may already use this branch');
      expect(begin).not.toHaveBeenCalled();
      expect(mocks.createRef).not.toHaveBeenCalled();
    },
  );
  it.each([401, 403, 429, 500])(
    'does not interpret branch read failure %s as absence',
    async (status) => {
      mocks.getBranch.mockImplementation(async ({ branch }) => {
        if (branch === 'integration')
          return { data: { name: branch, commit: { sha: 'base' } } };
        throw { status, message: 'private-provider-error' };
      });
      await expect(
        retryMissingBranch(pipeline, 'work/000001', begin),
      ).rejects.toThrow('Check GitHub integration health');
      expect(begin).not.toHaveBeenCalled();
      expect(mocks.createRef).not.toHaveBeenCalled();
    },
  );
  it('refuses loss of repository access following a branch 404', async () => {
    mocks.get.mockRejectedValueOnce({ status: 404 });
    await expect(
      retryMissingBranch(pipeline, 'work/000001', begin),
    ).rejects.toThrow('Check GitHub integration health');
    expect(mocks.getBranch).not.toHaveBeenCalled();
    mocks.get
      .mockResolvedValueOnce({
        data: { id: 42, full_name: pipeline.repository },
      })
      .mockRejectedValueOnce({ status: 404 });
    await expect(
      retryMissingBranch(pipeline, 'work/000001', begin),
    ).rejects.toThrow('Check GitHub integration health');
    expect(begin).not.toHaveBeenCalled();
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it.each([
    { id: 99, full_name: pipeline.repository },
    { id: 42, full_name: 'other/repo' },
    { full_name: pipeline.repository },
  ])('rejects mismatched repository identity %j', async (data) => {
    mocks.get
      .mockResolvedValueOnce({
        data: { id: 42, full_name: pipeline.repository },
      })
      .mockResolvedValueOnce({ data });
    await expect(
      retryMissingBranch(pipeline, 'work/000001', begin),
    ).rejects.toThrow('Repository access changed');
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it.each([
    { id: 42, full_name: pipeline.repository, archived: true },
    { id: 42, full_name: 'other/repo' },
    { full_name: pipeline.repository },
  ])(
    'does not create in an inactive or unverified repository %j',
    async (data) => {
      mocks.get.mockResolvedValue({ data });
      await expect(
        retryMissingBranch(pipeline, 'work/000001', begin),
      ).rejects.toThrow('accessible and active');
      expect(begin).not.toHaveBeenCalled();
      expect(mocks.createRef).not.toHaveBeenCalled();
    },
  );
  it.each([
    {},
    { name: 'redirected', commit: { sha: 'base' } },
    { name: 'integration', commit: {} },
  ])('refuses an unverified baseline %j', async (data) => {
    mocks.getBranch.mockResolvedValue({ data });
    await expect(
      retryMissingBranch(pipeline, 'work/000001', begin),
    ).rejects.toThrow('development branch baseline');
    expect(begin).not.toHaveBeenCalled();
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it('refuses malformed PR evidence', async () => {
    mocks.list.mockResolvedValue({ data: {} });
    await expect(
      retryMissingBranch(pipeline, 'work/000001', begin),
    ).rejects.toThrow('pull request may already use this branch');
    expect(begin).not.toHaveBeenCalled();
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it('refuses unavailable PR evidence and does not leak provider messages', async () => {
    mocks.list.mockRejectedValue({
      status: 403,
      message: 'private-provider-error',
    });
    await expect(
      retryMissingBranch(pipeline, 'work/000001', begin),
    ).rejects.toThrow('Check GitHub integration health');
    expect(begin).not.toHaveBeenCalled();
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it('does not create when saving intent conflicts', async () => {
    begin.mockRejectedValue(new Error('save failed'));
    await expect(
      retryMissingBranch(pipeline, 'work/000001', begin),
    ).rejects.toThrow('Check GitHub integration health');
    expect(mocks.createRef).not.toHaveBeenCalled();
  });
  it.each([422, 500])(
    'does not overwrite a ref after a concurrent creation or uncertain create response (%s)',
    async (status) => {
      mocks.createRef.mockRejectedValue({
        status,
        message: 'private-provider-error',
      });
      await expect(
        retryMissingBranch(pipeline, 'work/000001', begin),
      ).rejects.toThrow('Check GitHub integration health');
      expect(begin).toHaveBeenCalledOnce();
      expect(mocks.createRef).toHaveBeenCalledOnce();
      expect(mocks.updateBranch).not.toHaveBeenCalled();
    },
  );
});

describe('production hotfix GitHub operations', () => {
  const begin = vi.fn();
  const hotfixItem: WorkItem = {
    id: 'hotfix',
    pipelineId: pipeline.id,
    key: 'INCIDENT',
    title: 'Fix production',
    type: 'bug',
    ownerId: 'owner',
    ownerEmail: 'owner@example.com',
    branch: 'work/000099',
    stageIndex: 1,
    status: 'in_progress',
    version: 1,
    createdAt: '',
    hotfix: {
      reason: 'Production invoice creation fails',
      requestedBy: 'manager@example.com',
      policyApprovedBy: 'manager@example.com',
      policyApprovedAt: '2026-12-31T00:00:00Z',
      baselineSha: 'a'.repeat(40),
      appliedStages: {},
    },
  };
  beforeEach(() => {
    begin.mockReset();
  });
  it('saves the exact final-stage baseline before create-only branch creation', async () => {
    mocks.getBranch.mockResolvedValue({
      data: { name: 'main', commit: { sha: 'a'.repeat(40) } },
    });
    begin.mockImplementation(() => {
      expect(mocks.createRef).not.toHaveBeenCalled();
    });
    await expect(
      createHotfixBranch(pipeline, hotfixItem.branch, begin),
    ).resolves.toBe('https://github.com/owner/repo/tree/work/000099');
    expect(mocks.getBranch).toHaveBeenCalledExactlyOnceWith({
      owner: 'owner',
      repo: 'repo',
      branch: 'main',
    });
    expect(begin).toHaveBeenCalledExactlyOnceWith('a'.repeat(40));
    expect(mocks.createRef).toHaveBeenCalledExactlyOnceWith({
      owner: 'owner',
      repo: 'repo',
      ref: 'refs/heads/work/000099',
      sha: 'a'.repeat(40),
    });
  });
  it.each([403, 404, 500])(
    'does not create if the production baseline is unavailable (%s)',
    async (status) => {
      mocks.getBranch.mockRejectedValue({ status });
      await expect(
        createHotfixBranch(pipeline, hotfixItem.branch, begin),
      ).rejects.toMatchObject({ status });
      expect(begin).not.toHaveBeenCalled();
      expect(mocks.createRef).not.toHaveBeenCalled();
    },
  );
  it('does not create when persisting the baseline fails, or reset a colliding ref', async () => {
    mocks.getBranch.mockResolvedValue({
      data: { name: 'main', commit: { sha: 'a'.repeat(40) } },
    });
    begin.mockRejectedValueOnce(new Error('database conflict'));
    await expect(
      createHotfixBranch(pipeline, hotfixItem.branch, begin),
    ).rejects.toThrow('database conflict');
    expect(mocks.createRef).not.toHaveBeenCalled();
    mocks.createRef.mockRejectedValue({ status: 422 });
    await expect(
      createHotfixBranch(pipeline, hotfixItem.branch, begin),
    ).rejects.toMatchObject({ status: 422 });
    expect(mocks.createRef).toHaveBeenCalledOnce();
    expect(mocks.updateBranch).not.toHaveBeenCalled();
  });
  it('targets production rather than development for automatic hotfix PRs and preserves its recorded reason', async () => {
    mocks.paginate.mockResolvedValue([]);
    mocks.compareCommitsWithBasehead.mockResolvedValue({
      data: { ahead_by: 1 },
    });
    mocks.create.mockResolvedValue({ data: { number: 92 } });
    expect(await ensureDevelopmentPullRequest(pipeline, hotfixItem)).toBe(92);
    expect(mocks.compareCommitsWithBasehead).toHaveBeenCalledWith({
      owner: 'owner',
      repo: 'repo',
      basehead: 'main...work/000099',
    });
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        base: 'main',
        head: 'work/000099',
        body: expect.stringContaining(
          'HOTFIX: Production invoice creation fails',
        ),
      }),
    );
    expect(mocks.create.mock.calls[0][0].body).toContain(
      'environment deployment approvals still apply',
    );
  });
  it('rediscovers an existing production PR without creating another', async () => {
    mocks.paginate.mockResolvedValue([{ number: 92 }]);
    expect(await ensureDevelopmentPullRequest(pipeline, hotfixItem)).toBe(92);
    expect(mocks.paginate).toHaveBeenCalledWith(
      mocks.list,
      expect.objectContaining({ base: 'main', state: 'all' }),
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('refuses to discard a hotfix PR merged during closure', async () => {
    mocks.paginate.mockResolvedValue([
      { number: 92, state: 'open', merged_at: null },
    ]);
    mocks.get.mockResolvedValue({
      data: {
        number: 92,
        merged: true,
        base: { ref: 'main', repo: { full_name: pipeline.repository } },
        head: {
          ref: hotfixItem.branch,
          repo: { full_name: pipeline.repository },
        },
      },
    });
    await expect(
      closeDevelopmentPullRequests(pipeline, hotfixItem),
    ).rejects.toThrow('hotfix PR was merged');
    expect(mocks.update).toHaveBeenCalledWith({
      owner: 'owner',
      repo: 'repo',
      pull_number: 92,
      state: 'closed',
    });
  });
});
