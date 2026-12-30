import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  getBranch: vi.fn(),
  listDeployments: vi.fn(),
  listDeploymentStatuses: vi.fn(),
  listWorkflowRunsForRepo: vi.fn(),
}));
vi.mock('../src/server/github.js', () => ({
  installation: async () => ({ repos: mocks, actions: mocks }),
  repoArgs: () => ({ owner: 'team', repo: 'repo' }),
}));
import {
  deploymentState,
  deploymentTracking,
} from '../src/server/deployments.js';
import type { Pipeline } from '../src/shared/types.js';
const pipeline: Pipeline = {
  id: 'p',
  name: 'Pipeline',
  repository: 'team/repo',
  installationId: 1,
  stages: [
    { name: 'Test', branch: 'test' },
    { name: 'Production', branch: 'main' },
  ],
  members: [],
  active: true,
  version: 1,
  createdAt: '',
};
const deployment = (
  id: number,
  environment = 'production',
  sha = 'exact-sha',
) => ({ id, environment, sha, created_at: '2026-12-24T00:00:00Z' });
const run = (id: number, sha = 'exact-sha', branch = 'main') => ({
  id,
  name: 'Release',
  head_sha: sha,
  head_branch: branch,
  status: 'completed',
  conclusion: 'success',
  html_url: `https://github.com/team/repo/actions/runs/${id}`,
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.getBranch.mockResolvedValue({ data: { commit: { sha: 'exact-sha' } } });
  mocks.listDeployments.mockResolvedValue({ data: [] });
  mocks.listDeploymentStatuses.mockResolvedValue({ data: [] });
  mocks.listWorkflowRunsForRepo.mockResolvedValue({
    data: { total_count: 0, workflow_runs: [] },
  });
});
describe('deployment tracking', () => {
  it.each([
    ['success', 'deployed'],
    ['failure', 'deployment_failed'],
    ['error', 'deployment_failed'],
    ['pending', 'deploying'],
    ['queued', 'deploying'],
    ['in_progress', 'deploying'],
    ['inactive', 'inactive'],
    ['unexpected', 'unknown'],
    [undefined, 'unknown'],
  ])('maps %s to %s without inventing success', (raw, state) =>
    expect(deploymentState(raw)).toBe(state),
  );

  it('links exact commits, environments, logs and workflows, ignoring unrelated evidence', async () => {
    mocks.listDeployments.mockResolvedValue({
      data: [
        deployment(4),
        deployment(3, 'test'),
        deployment(2, 'other', 'old-sha'),
      ],
    });
    mocks.listDeploymentStatuses.mockImplementation(
      async ({ deployment_id }) => ({
        data: [
          {
            state: deployment_id === 4 ? 'failure' : 'success',
            log_url: 'https://logs.example/run',
            environment_url: 'https://app.example',
          },
        ],
      }),
    );
    mocks.listWorkflowRunsForRepo.mockResolvedValue({
      data: {
        total_count: 3,
        workflow_runs: [
          run(1),
          run(2, 'old-sha'),
          run(3, 'exact-sha', 'other'),
        ],
      },
    });
    const result = await deploymentTracking(pipeline, 1);
    expect(mocks.listDeployments).toHaveBeenCalledWith(
      expect.objectContaining({ sha: 'exact-sha', per_page: 11 }),
    );
    expect(mocks.listWorkflowRunsForRepo).toHaveBeenCalledWith(
      expect.objectContaining({ head_sha: 'exact-sha', branch: 'main' }),
    );
    expect(result).toMatchObject({
      headSha: 'exact-sha',
      commitUrl: 'https://github.com/team/repo/commit/exact-sha',
      partial: false,
    });
    expect(result.deployments).toHaveLength(2);
    expect(result.deployments[0]).toMatchObject({
      environment: 'production',
      sha: 'exact-sha',
      state: 'deployment_failed',
      logUrl: 'https://logs.example/run',
      environmentUrl: 'https://app.example',
    });
    expect(result.deployments[1].state).toBe('deployed');
    expect(result.workflows).toHaveLength(1);
    expect(result.workflows[0].sha).toBe('exact-sha');
    expect(mocks.getBranch).toHaveBeenCalledTimes(2);
  });

  it('does not let an earlier success mask the latest failed attempt in an environment', async () => {
    mocks.listDeployments.mockResolvedValue({
      data: [deployment(1), deployment(2)],
    });
    mocks.listDeploymentStatuses.mockResolvedValue({
      data: [{ state: 'failure' }],
    });
    const result = await deploymentTracking(pipeline, 1);
    expect(result.deployments).toHaveLength(1);
    expect(result.deployments[0]).toMatchObject({
      id: 2,
      state: 'deployment_failed',
    });
    expect(mocks.listDeploymentStatuses).toHaveBeenCalledTimes(1);
  });

  it('keeps missing deployment evidence unknown even with a successful workflow', async () => {
    mocks.listWorkflowRunsForRepo.mockResolvedValue({
      data: { total_count: 1, workflow_runs: [run(1)] },
    });
    const result = await deploymentTracking(pipeline, 1);
    expect(result.deployments).toEqual([]);
    expect(result.workflows[0].state).toBe('success');
  });

  it('retains unknown records for missing statuses or status read failures', async () => {
    mocks.listDeployments.mockResolvedValue({
      data: [deployment(2), deployment(1, 'test')],
    });
    mocks.listDeploymentStatuses
      .mockRejectedValueOnce(new Error('secret-token'))
      .mockResolvedValueOnce({ data: [] });
    const result = await deploymentTracking(pipeline, 1);
    expect(result.deployments.map((d) => d.state)).toEqual([
      'unknown',
      'unknown',
    ]);
    expect(result.warnings.join(' ')).toContain('Deployments read permission');
    expect(JSON.stringify(result)).not.toContain('secret-token');
  });

  it('reports independent permission failures without upstream secrets', async () => {
    mocks.listDeployments.mockRejectedValue(new Error('private-token'));
    mocks.listWorkflowRunsForRepo.mockRejectedValue(new Error('private-token'));
    const result = await deploymentTracking(pipeline, 1);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings.join(' ')).toContain('Actions read permission');
    expect(JSON.stringify(result)).not.toContain('private-token');
  });

  it('bounds large histories and marks results partial', async () => {
    mocks.listDeployments.mockResolvedValue({
      data: Array.from({ length: 11 }, (_, i) => deployment(i + 1, `env-${i}`)),
    });
    mocks.listWorkflowRunsForRepo.mockResolvedValue({
      data: { total_count: 21, workflow_runs: [run(1)] },
    });
    const result = await deploymentTracking(pipeline, 1);
    expect(result.partial).toBe(true);
    expect(result.deployments).toHaveLength(10);
    expect(mocks.listDeploymentStatuses).toHaveBeenCalledTimes(10);
  });

  it('rejects a stale snapshot when the branch changes, including force pushes', async () => {
    mocks.getBranch
      .mockResolvedValueOnce({ data: { commit: { sha: 'exact-sha' } } })
      .mockResolvedValueOnce({ data: { commit: { sha: 'new-head' } } });
    await expect(deploymentTracking(pipeline, 1)).rejects.toMatchObject({
      status: 409,
    });
  });

  it('reports unreadable or deleted branches without upstream details', async () => {
    mocks.getBranch.mockRejectedValue(new Error('private-token'));
    await expect(deploymentTracking(pipeline, 1)).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining('Contents read access'),
    });
    expect(mocks.listDeployments).not.toHaveBeenCalled();
  });
});
