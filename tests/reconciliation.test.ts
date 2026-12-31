import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  GithubState,
  Pipeline,
  Promotion,
  WorkItem,
} from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  getBranch: vi.fn(),
  compare: vi.fn(),
  paginate: vi.fn(),
  merged: vi.fn(),
}));
vi.mock('../src/server/config.js', () => ({ demo: true }));
vi.mock('../src/server/github.js', () => ({
  installation: async () => ({
    pulls: { get: mocks.get, list: vi.fn() },
    repos: {
      getBranch: mocks.getBranch,
      compareCommitsWithBasehead: mocks.compare,
    },
    paginate: mocks.paginate,
  }),
  repoArgs: () => ({ owner: 'owner', repo: 'repo' }),
  mergedCommit: mocks.merged,
}));
import { reconcileGithub } from '../src/server/reconciliation.js';
import { AppError } from '../src/server/domain.js';
import { get, list, lock, save } from '../src/server/store.js';
let pipeline: Pipeline;
let item: WorkItem;
let heads: Record<string, string>;
const a = 'a'.repeat(40),
  b = 'b'.repeat(40),
  c = 'c'.repeat(40);
function pr(
  merged = false,
  state = 'open',
  base = 'integration',
  head = 'work/1',
) {
  return {
    data: {
      merged,
      state,
      base: { ref: base, repo: { full_name: 'owner/repo' } },
      head: { ref: head, repo: { full_name: 'owner/repo' } },
    },
  };
}
beforeEach(async () => {
  vi.resetAllMocks();
  pipeline = {
    id: randomUUID(),
    name: 'Test',
    repository: 'owner/repo',
    installationId: 1,
    stages: [
      { name: 'Integration', branch: 'integration' },
      { name: 'Production', branch: 'main' },
    ],
    members: [],
    active: true,
    version: 1,
    createdAt: '',
  };
  item = {
    id: 'item',
    pipelineId: pipeline.id,
    key: 'TASK-1',
    title: 'Feature',
    type: 'feature',
    ownerId: 'dev',
    ownerEmail: 'dev@example.com',
    branch: 'work/1',
    sourcePr: 10,
    stageIndex: 0,
    status: 'in_progress',
    version: 1,
    createdAt: '',
  };
  heads = { integration: a, main: a, 'work/1': b };
  mocks.getBranch.mockImplementation(async ({ branch }) => {
    if (!heads[branch]) throw { status: 404 };
    return { data: { commit: { sha: heads[branch] } } };
  });
  mocks.get.mockResolvedValue(pr());
  mocks.paginate.mockResolvedValue([]);
  mocks.merged.mockResolvedValue(b);
  mocks.compare.mockResolvedValue({
    data: { status: 'ahead', total_commits: 1, commits: [{ sha: c }] },
  });
  await save(`P#${pipeline.id}`, 'ITEM#item', item);
});
describe('GitHub reconciliation', () => {
  it('verifies external development merges and is idempotent on redelivery', async () => {
    mocks.get.mockResolvedValue(pr(true, 'closed'));
    delete heads['work/1'];
    await reconcileGithub(pipeline);
    await reconcileGithub(pipeline);
    expect(await get(`P#${pipeline.id}`, 'ITEM#item')).toMatchObject({
      status: 'ready',
      commitSha: b,
      version: 2,
    });
    expect(await list(`P#${pipeline.id}`, 'EVENT#')).toHaveLength(1);
    expect(
      (await get<GithubState>(`P#${pipeline.id}`, 'GITHUB'))?.alerts,
    ).toEqual([]);
  });
  it('discovers an externally merged PR when the push delivery was missed', async () => {
    await save(
      `P#${pipeline.id}`,
      'ITEM#item',
      { ...item, sourcePr: undefined, version: 2 },
      1,
    );
    mocks.paginate.mockResolvedValue([{ number: 11 }]);
    mocks.get.mockResolvedValue(pr(true, 'closed'));
    await reconcileGithub(pipeline);
    expect(await get(`P#${pipeline.id}`, 'ITEM#item')).toMatchObject({
      sourcePr: 11,
      status: 'ready',
      commitSha: b,
    });
  });
  it('alerts on closure and deletion, then clears alerts when restored', async () => {
    mocks.get.mockResolvedValue(pr(false, 'closed'));
    delete heads['work/1'];
    const state = await reconcileGithub(pipeline);
    expect(state.alerts.map((a) => a.kind)).toEqual([
      'pr_closed',
      'branch_deleted',
    ]);
    expect(await get(`P#${pipeline.id}`, 'ITEM#item')).toMatchObject({
      status: 'in_progress',
    });
    mocks.get.mockResolvedValue(pr());
    heads['work/1'] = b;
    expect((await reconcileGithub(pipeline)).alerts).toEqual([]);
  });
  it('records externally merged promotions atomically and releases their lock', async () => {
    await save(
      `P#${pipeline.id}`,
      'ITEM#item',
      { ...item, status: 'ready', commitSha: b, version: 2 },
      1,
    );
    const job: Promotion = {
      id: 'job',
      pipelineId: pipeline.id,
      itemIds: [item.id],
      targetIndex: 1,
      requestedBy: 'manager',
      branch: 'promotion/job',
      status: 'awaiting_merge',
      prNumber: 20,
      version: 1,
      createdAt: '',
    };
    await lock(`P#${pipeline.id}`, job.id);
    await save(`P#${pipeline.id}`, 'PROMO#job', job);
    mocks.get.mockImplementation(async ({ pull_number }) =>
      pull_number === 20
        ? pr(true, 'closed', 'main', job.branch)
        : pr(true, 'closed'),
    );
    await reconcileGithub(pipeline);
    expect(await get(`P#${pipeline.id}`, 'PROMO#job')).toMatchObject({
      status: 'completed',
    });
    expect(await get(`P#${pipeline.id}`, 'ITEM#item')).toMatchObject({
      stageIndex: 1,
    });
    await expect(lock(`P#${pipeline.id}`, 'next')).resolves.toBeUndefined();
    await reconcileGithub(pipeline);
    expect(
      (await get<GithubState>(`P#${pipeline.id}`, 'GITHUB'))?.alerts,
    ).toEqual([]);
  });
  it('retains and deduplicates unexpected movement until acknowledged', async () => {
    await reconcileGithub(pipeline);
    heads.main = c;
    const state = await reconcileGithub(pipeline);
    expect(state.alerts).toHaveLength(1);
    expect(state.alerts[0].kind).toBe('branch_moved');
    expect((await reconcileGithub(pipeline)).alerts).toEqual(state.alerts);
  });
  it('retains the stage baseline across deletion and detects a different restored head', async () => {
    await reconcileGithub(pipeline);
    delete heads.main;
    const deleted = await reconcileGithub(pipeline);
    expect(deleted.alerts[0].kind).toBe('branch_deleted');
    expect(deleted.heads.main).toBe(a);
    heads.main = c;
    expect((await reconcileGithub(pipeline)).alerts.map((a) => a.kind)).toEqual(
      ['branch_moved'],
    );
  });
  it('preserves movement acknowledgement during later checks', async () => {
    await reconcileGithub(pipeline);
    heads.main = c;
    const state = await reconcileGithub(pipeline);
    await save(
      `P#${pipeline.id}`,
      'GITHUB',
      {
        ...state,
        version: state.version + 1,
        alerts: state.alerts.map((a) => ({ ...a, acknowledgedAt: 'reviewed' })),
      },
      state.version,
    );
    expect((await reconcileGithub(pipeline)).alerts[0].acknowledgedAt).toBe(
      'reviewed',
    );
  });
  it('keeps cards unchanged when a merged commit fails squash or ancestry verification', async () => {
    mocks.get.mockResolvedValue(pr(true, 'closed'));
    mocks.merged.mockRejectedValue(
      new AppError(409, 'The merged commit is no longer on the stage branch.'),
    );
    expect((await reconcileGithub(pipeline)).alerts[0].kind).toBe('pr_invalid');
    expect(await get(`P#${pipeline.id}`, 'ITEM#item')).toMatchObject({
      status: 'in_progress',
      version: 1,
    });
  });
  it('uses a first webhook before SHA to detect movement before a baseline exists', async () => {
    heads.main = c;
    expect(
      (await reconcileGithub(pipeline, { branch: 'main', before: a })).alerts[0]
        .kind,
    ).toBe('branch_moved');
  });
  it('recognizes tracked squash merges but alerts on force pushes and unknown intervening commits', async () => {
    await reconcileGithub(pipeline);
    heads.integration = b;
    mocks.get.mockResolvedValue(pr(true, 'closed'));
    mocks.compare.mockResolvedValue({
      data: { status: 'ahead', total_commits: 1, commits: [{ sha: b }] },
    });
    expect((await reconcileGithub(pipeline)).alerts).toEqual([]);
    heads.integration = c;
    expect(
      (await reconcileGithub(pipeline, { branch: 'integration', forced: true }))
        .alerts[0].kind,
    ).toBe('branch_moved');
  });
  it('never advances unverified merges or treats access failures as deleted branches', async () => {
    mocks.get.mockResolvedValue(pr(true, 'closed', 'wrong'));
    expect((await reconcileGithub(pipeline)).alerts[0].kind).toBe('pr_invalid');
    expect(await get(`P#${pipeline.id}`, 'ITEM#item')).toMatchObject({
      status: 'in_progress',
    });
    mocks.get.mockRejectedValue({ status: 403 });
    await expect(reconcileGithub(pipeline)).rejects.toEqual({ status: 403 });
    mocks.get.mockResolvedValue(pr());
    mocks.getBranch.mockRejectedValue({ status: 500 });
    await expect(reconcileGithub(pipeline)).rejects.toEqual({ status: 500 });
  });
  it('does not swallow concurrent work item updates as invalid PR alerts', async () => {
    mocks.get.mockResolvedValue(pr(true, 'closed'));
    mocks.merged.mockImplementation(async () => {
      await save(
        `P#${pipeline.id}`,
        'ITEM#item',
        { ...item, status: 'discarded', version: 2 },
        1,
      );
      return b;
    });
    await expect(reconcileGithub(pipeline)).rejects.toBeInstanceOf(AppError);
    expect(await get(`P#${pipeline.id}`, 'ITEM#item')).toMatchObject({
      status: 'discarded',
      version: 2,
    });
  });
});

it('reconciles an external production hotfix merge without advancing earlier stages and remains idempotent', async () => {
  const hotfix: WorkItem = {
    ...item,
    stageIndex: 1,
    hotfix: {
      reason: 'Production invoice incident',
      requestedBy: 'manager@example.com',
      policyApprovedBy: 'manager@example.com',
      policyApprovedAt: '',
      baselineSha: a,
      appliedStages: {},
    },
  };
  await save(`P#${pipeline.id}`, 'ITEM#item', { ...hotfix, version: 2 }, 1);
  mocks.get.mockResolvedValue(pr(true, 'closed', 'main'));
  await reconcileGithub(pipeline);
  await reconcileGithub(pipeline);
  const saved = (await get<WorkItem>(`P#${pipeline.id}`, 'ITEM#item'))!;
  expect(saved).toMatchObject({
    stageIndex: 1,
    status: 'ready',
    commitSha: b,
    hotfix: {
      productionSha: b,
      appliedStages: { '1': { sha: b, prNumber: 10 } },
    },
  });
  expect(saved.hotfix!.appliedStages['0']).toBeUndefined();
  expect(mocks.merged).toHaveBeenCalledWith(pipeline, 10, 'main', 'work/1');
  expect(saved.version).toBe(3);
});

it('discovers a hotfix PR at the production base when a merge arrives before push processing', async () => {
  await save(
    `P#${pipeline.id}`,
    'ITEM#item',
    {
      ...item,
      sourcePr: undefined,
      stageIndex: 1,
      hotfix: {
        reason: 'Production invoice incident',
        requestedBy: 'manager@example.com',
        policyApprovedBy: 'manager@example.com',
        policyApprovedAt: '',
        baselineSha: a,
        appliedStages: {},
      },
      version: 2,
    },
    1,
  );
  mocks.paginate.mockResolvedValue([{ number: 10 }]);
  mocks.get.mockResolvedValue(pr(true, 'closed', 'main'));
  await reconcileGithub(pipeline);
  expect(mocks.paginate).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ base: 'main' }),
  );
  expect(await get(`P#${pipeline.id}`, 'ITEM#item')).toMatchObject({
    hotfix: { productionSha: b },
    sourcePr: 10,
  });
});
