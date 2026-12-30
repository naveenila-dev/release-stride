import { describe, expect, it } from 'vitest';
import { admission } from '../src/server/auth.js';
import { config } from '../src/server/config.js';
import {
  branchSchema,
  branchFor,
  pipelineSchema,
  validateSelection,
  verifiedPullRequest,
  requireMember,
  requireAdmin,
} from '../src/server/domain.js';
import type { Pipeline, User, WorkItem } from '../src/shared/types.js';
const pipeline: Pipeline = {
  id: 'x',
  name: 'Test',
  repository: 'org/repo',
  stages: [
    { name: 'Dev', branch: 'dev' },
    { name: 'Prod', branch: 'main' },
  ],
  members: ['dev@example.com'],
  active: true,
  installationId: 1,
  version: 1,
  createdAt: '',
};
const dev: User = {
  id: 'dev',
  email: 'dev@example.com',
  name: 'Dev',
  role: 'developer',
};
describe('authorization and input rules', () => {
  it('requires explicit membership and admin permission', () => {
    expect(() => requireMember(dev, pipeline)).not.toThrow();
    expect(() =>
      requireMember({ ...dev, email: 'outsider@example.com' }, pipeline),
    ).toThrow();
    expect(() => requireAdmin(dev)).toThrow();
  });
  it('only admits verified Workspace claims or explicit allowed emails', async () => {
    const c = { ...(await config()), allowedGoogleDomain: 'example.org' };
    expect(admission(c, 'person@example.org', 'google', 'example.org')).toBe(
      true,
    );
    expect(admission(c, 'person@example.org', 'google')).toBe(false);
    expect(admission(c, 'person@example.org', 'github', 'example.org')).toBe(
      false,
    );
    expect(
      admission(c, 'person@example.org.evil.com', 'google', 'example.org'),
    ).toBe(false);
  });
  it.each([
    '--upload-pack=evil',
    'main..other',
    'bad.lock',
    'stage/.hidden',
    'stage/',
    'bad//branch',
    'bad branch',
    'main@{0}',
    'branch.',
  ])('rejects invalid branch %s', (branch) =>
    expect(branchSchema.safeParse(branch).success).toBe(false),
  );
  it('accepts legitimate branch names and generates short numbered task branches', () => {
    expect(branchSchema.parse('release/2026.12')).toBe('release/2026.12');
    expect(branchFor(123)).toBe('work/000123');
    expect(branchFor(1_000_000)).toBe('work/1000000');
    expect(
      pipelineSchema.safeParse({
        ...pipeline,
        stages: [
          { name: 'One', branch: 'main' },
          { name: 'Two', branch: 'main' },
        ],
      }).success,
    ).toBe(false);
  });
});
describe('promotion invariants', () => {
  const item = {
    id: '1',
    status: 'ready',
    stageIndex: 0,
    commitSha: 'a'.repeat(40),
  } as WorkItem;
  it('requires every selected item to be ready in the preceding stage', () => {
    expect(() => validateSelection([item], 1, pipeline)).not.toThrow();
    expect(() =>
      validateSelection([{ ...item, stageIndex: 1 }], 1, pipeline),
    ).toThrow();
    expect(() =>
      validateSelection([{ ...item, status: 'in_progress' }], 1, pipeline),
    ).toThrow();
    expect(() => validateSelection([item, item], 1, pipeline)).toThrow();
    expect(() => validateSelection([item], 0, pipeline)).toThrow();
  });
  it('cannot accept a PR from another repository or branch', () => {
    const pr = {
      merged: true,
      base: { ref: 'main', repo: { full_name: 'org/repo' } },
      head: { ref: 'feature/wi', repo: { full_name: 'org/repo' } },
      merge_commit_sha: 'a'.repeat(40),
    };
    expect(verifiedPullRequest(pr, 'org/repo', 'main', 'feature/wi')).toBe(
      pr.merge_commit_sha,
    );
    expect(() =>
      verifiedPullRequest(
        { ...pr, merged: false },
        'org/repo',
        'main',
        'feature/wi',
      ),
    ).toThrow();
    expect(() =>
      verifiedPullRequest(pr, 'org/other', 'main', 'feature/wi'),
    ).toThrow();
    expect(() =>
      verifiedPullRequest(pr, 'org/repo', 'uat', 'feature/wi'),
    ).toThrow();
    expect(() =>
      verifiedPullRequest(
        { ...pr, head: { ...pr.head, repo: { full_name: 'fork/repo' } } },
        'org/repo',
        'main',
        'feature/wi',
      ),
    ).toThrow();
  });
});
