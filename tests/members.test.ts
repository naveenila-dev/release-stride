import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pipeline } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({
  listRepositoryCollaborators: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  save: vi.fn(),
  ensureRepositoryCollaborator: vi.fn(),
  lookupGithubMember: vi.fn(),
  currentUser: vi.fn(),
}));
vi.mock('../src/server/config.js', () => ({ demo: false }));
vi.mock('../src/server/auth.js', () => ({
  authRoute: vi.fn(),
  currentUser: mocks.currentUser,
}));
vi.mock('../src/server/store.js', () => ({
  ...mocks,
  lock: vi.fn(),
  unlock: vi.fn(),
  writeAll: vi.fn(),
  nextWorkItemNumber: vi.fn(),
}));
vi.mock('../src/server/github.js', () => ({
  listRepositoryCollaborators: mocks.listRepositoryCollaborators,
  ensureRepositoryCollaborator: mocks.ensureRepositoryCollaborator,
  lookupGithubMember: mocks.lookupGithubMember,
}));
import { api } from '../src/server/api.js';
import { AppError } from '../src/server/domain.js';
const pipeline: Pipeline = {
  id: 'members',
  name: 'Members',
  repository: 'owner/repo',
  installationId: 1,
  stages: [
    { name: 'Dev', branch: 'dev' },
    { name: 'Prod', branch: 'main' },
  ],
  members: ['dev@example.com'],
  active: true,
  version: 1,
  createdAt: '',
};
async function update(extra: Record<string, unknown> = {}) {
  return api(
    new Request('http://localhost:5173/api/pipelines/members/members', {
      method: 'POST',
      headers: {
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        members: [...pipeline.members, 'new@example.com'],
        releaseManagers: [],
        version: 1,
        ...extra,
      }),
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.currentUser.mockResolvedValue({
    id: 'admin',
    email: 'admin@example.com',
    role: 'admin',
  });
  mocks.get.mockResolvedValue(pipeline);
  mocks.list.mockResolvedValue([{ email: 'new@example.com' }]);
  mocks.save.mockResolvedValue(undefined);
  mocks.ensureRepositoryCollaborator.mockResolvedValue('invited');
});
async function lookup(identifier: string) {
  return api(
    new Request('http://localhost:5173/api/pipelines/members/members/lookup', {
      method: 'POST',
      headers: {
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ identifier }),
    }),
  );
}
describe('member lookup before granting access', () => {
  it('normalizes an email and returns the known member details without granting access', async () => {
    mocks.get.mockImplementation(async (_pk, sk) =>
      sk === 'PIPELINE#members' ? pipeline : { name: 'New member' },
    );
    const response = await lookup(' NEW@example.com ');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      email: 'new@example.com',
      name: 'New member',
      githubLogin: '',
    });
    expect(mocks.lookupGithubMember).not.toHaveBeenCalled();
    expect(mocks.ensureRepositoryCollaborator).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('looks up a GitHub username and returns public details for review', async () => {
    mocks.lookupGithubMember.mockResolvedValue({
      email: 'new@example.com',
      githubLogin: 'octocat',
      name: 'New member',
    });
    const response = await lookup('@octocat');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      email: 'new@example.com',
      githubLogin: 'octocat',
      name: 'New member',
    });
    expect(mocks.lookupGithubMember).toHaveBeenCalledExactlyOnceWith(
      pipeline,
      'octocat',
    );
    expect(mocks.ensureRepositoryCollaborator).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('leaves private email blank for the manager to enter', async () => {
    mocks.lookupGithubMember.mockResolvedValue({
      email: '',
      githubLogin: 'octocat',
      name: 'Octocat',
    });
    expect(await (await lookup('octocat')).json()).toMatchObject({
      email: '',
      githubLogin: 'octocat',
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('uses an existing linked sign-in email instead of a different public email', async () => {
    mocks.get.mockResolvedValue({
      ...pipeline,
      memberGithubLogins: { 'dev@example.com': 'Octocat' },
    });
    mocks.lookupGithubMember.mockResolvedValue({
      email: 'public@example.com',
      githubLogin: 'octocat',
      name: 'Octocat',
    });
    expect(await (await lookup('octocat')).json()).toMatchObject({
      email: 'dev@example.com',
    });
  });
  it.each(['not an email', 'user@example', 'https://github.com/octocat', '@'])(
    'rejects an invalid identifier: %s',
    async (identifier) => {
      expect((await lookup(identifier)).status).toBe(400);
      expect(mocks.lookupGithubMember).not.toHaveBeenCalled();
    },
  );
  it('requires release-manager access even when the caller is a member', async () => {
    mocks.currentUser.mockResolvedValue({
      id: 'dev',
      email: 'dev@example.com',
      role: 'developer',
    });
    expect((await lookup('octocat')).status).toBe(403);
    expect(mocks.lookupGithubMember).not.toHaveBeenCalled();
  });
  it('reports missing GitHub users without saving membership', async () => {
    mocks.lookupGithubMember.mockRejectedValue(
      new AppError(404, 'GitHub user not found.'),
    );
    expect((await lookup('missing-user')).status).toBe(404);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
describe('real repository membership synchronization', () => {
  it('preserves existing username links when no replacement mapping is supplied', async () => {
    mocks.get.mockResolvedValue({
      ...pipeline,
      memberGithubLogins: { 'dev@example.com': 'dev-login' },
    });
    expect((await update()).status).toBe(200);
    expect(mocks.ensureRepositoryCollaborator).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'dev-login',
    );
  });
  it('allows clearing a username link without restoring its old value', async () => {
    mocks.get.mockResolvedValue({
      ...pipeline,
      memberGithubLogins: { 'dev@example.com': 'dev-login' },
    });
    const response = await update({ memberGithubLogins: {} });
    expect(response.status).toBe(200);
    expect(mocks.ensureRepositoryCollaborator).not.toHaveBeenCalled();
    expect(mocks.save).toHaveBeenCalledWith(
      'ORG',
      'PIPELINE#members',
      expect.objectContaining({ memberGithubLogins: {} }),
      1,
    );
  });
  it('rejects duplicate GitHub identities before granting repository access', async () => {
    const response = await update({
      memberGithubLogins: {
        'dev@example.com': 'Octocat',
        'new@example.com': 'octocat',
      },
    });
    expect(response.status).toBe(400);
    expect(mocks.ensureRepositoryCollaborator).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('allows email-only members and reports pending repository setup', async () => {
    const result = await update();
    expect(result.status).toBe(200);
    expect((await result.json()).repositoryAccess['new@example.com']).toBe(
      'needs_github_username',
    );
    expect(mocks.ensureRepositoryCollaborator).not.toHaveBeenCalled();
    expect(mocks.save).toHaveBeenCalled();
  });
  it('grants repository access before persisting the member', async () => {
    const result = await update({
      memberGithubLogins: { 'new@example.com': 'octocat' },
    });
    expect(result.status).toBe(200);
    expect(mocks.ensureRepositoryCollaborator).toHaveBeenCalledExactlyOnceWith(
      pipeline,
      'octocat',
    );
    expect(mocks.save).toHaveBeenCalledWith(
      'ORG',
      'PIPELINE#members',
      expect.objectContaining({
        members: ['dev@example.com', 'new@example.com'],
        memberGithubLogins: { 'new@example.com': 'octocat' },
        version: 2,
      }),
      1,
    );
    expect(
      mocks.ensureRepositoryCollaborator.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.save.mock.invocationCallOrder[0]);
  });
  it('does not persist membership when GitHub rejects the invitation', async () => {
    mocks.ensureRepositoryCollaborator.mockRejectedValue(
      new AppError(403, 'GitHub denied invitation'),
    );
    expect(
      (await update({ memberGithubLogins: { 'new@example.com': 'octocat' } }))
        .status,
    ).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('rejects stale updates before granting repository access', async () => {
    expect(
      (
        await update({
          version: 2,
          memberGithubLogins: { 'new@example.com': 'octocat' },
        })
      ).status,
    ).toBe(409);
    expect(mocks.ensureRepositoryCollaborator).not.toHaveBeenCalled();
  });
});

describe('read-only repository member discovery', () => {
  const discover = (page = '1') =>
    api(
      new Request(
        `http://localhost:5173/api/pipelines/members/members/github?page=${page}`,
      ),
    );
  it('returns a paginated directory for review without changing access', async () => {
    const directory = {
      collaborators: [
        {
          id: 1,
          name: 'Collaborator',
          githubLogin: 'octocat',
          email: 'public@example.com',
          repositoryRole: 'admin',
        },
      ],
      nextPage: 2,
    };
    mocks.listRepositoryCollaborators.mockResolvedValue(directory);
    const response = await discover();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(directory);
    expect(mocks.listRepositoryCollaborators).toHaveBeenCalledExactlyOnceWith(
      pipeline,
      1,
    );
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.ensureRepositoryCollaborator).not.toHaveBeenCalled();
  });
  it('allows release managers to read the directory', async () => {
    mocks.currentUser.mockResolvedValue({
      id: 'dev',
      email: 'dev@example.com',
      role: 'developer',
    });
    mocks.get.mockResolvedValue({
      ...pipeline,
      releaseManagers: ['dev@example.com'],
    });
    mocks.listRepositoryCollaborators.mockResolvedValue({
      collaborators: [],
      nextPage: null,
    });
    expect((await discover('2')).status).toBe(200);
    expect(mocks.listRepositoryCollaborators).toHaveBeenCalledWith(
      expect.anything(),
      2,
    );
  });
  it('does not expose the directory to ordinary members', async () => {
    mocks.currentUser.mockResolvedValue({
      id: 'dev',
      email: 'dev@example.com',
      role: 'developer',
    });
    expect((await discover()).status).toBe(403);
    expect(mocks.listRepositoryCollaborators).not.toHaveBeenCalled();
  });
  it.each(['0', '-1', '1.5', 'bad', '1001'])(
    'rejects invalid page %s',
    async (page) => {
      expect((await discover(page)).status).toBe(400);
      expect(mocks.listRepositoryCollaborators).not.toHaveBeenCalled();
    },
  );
});
