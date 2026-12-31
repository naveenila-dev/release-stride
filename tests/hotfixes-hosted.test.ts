import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Pipeline, WorkItem } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  list: vi.fn(),
  lock: vi.fn(),
  unlock: vi.fn(),
  save: vi.fn(),
  writeAll: vi.fn(),
  itemClaimOwner: vi.fn(),
  nextWorkItemNumber: vi.fn(),
  migratePromotionLocks: vi.fn(),
  create: vi.fn(),
  ensure: vi.fn(),
  merge: vi.fn(),
  send: vi.fn(),
}));
vi.mock('../src/server/config.js', () => ({ demo: false }));
vi.mock('../src/server/store.js', async (original) => ({
  ...(await original<typeof import('../src/server/store.js')>()),
  ...mocks,
}));
vi.mock('../src/server/github.js', () => ({
  createHotfixBranch: mocks.create,
  ensureDevelopmentPullRequest: mocks.ensure,
  mergePullRequest: mocks.merge,
}));
vi.mock('@aws-sdk/client-codebuild', async (original) => ({
  ...(await original<typeof import('@aws-sdk/client-codebuild')>()),
  CodeBuildClient: class {
    send = mocks.send;
  },
}));
import {
  createHotfix,
  mergeHotfix,
  backportHotfix,
} from '../src/server/hotfixes.js';
import { AppError } from '../src/server/domain.js';
const pipeline: Pipeline = {
  id: 'p',
  name: 'Pipeline',
  repository: 'example/repo',
  installationId: 12,
  stages: ['dev', 'qa', 'main'].map((branch) => ({ name: branch, branch })),
  active: true,
  members: ['owner@example.com', 'manager@example.com'],
  releaseManagers: ['manager@example.com'],
  version: 2,
  createdAt: '',
  hotfixPolicy: {
    enabled: true,
    approvedBy: 'manager@example.com',
    approvedAt: '2026-12-31T00:00:00Z',
    reason: 'Incident policy approved',
  },
};
const actor = {
  id: 'manager',
  email: 'manager@example.com',
  name: 'Manager',
  role: 'developer' as const,
};
let records: Map<string, any>;
const current = (id: string) => records.get(`ITEM#${id}`) as WorkItem;
const request = () => ({
  requestId: randomUUID(),
  key: 'INCIDENT',
  title: 'Restore invoices',
  type: 'bug' as const,
  ownerEmail: 'owner@example.com',
  reason: 'Production invoices are failing',
});
beforeEach(() => {
  vi.resetAllMocks();
  records = new Map();
  mocks.get.mockImplementation(async (_pk, sk) =>
    sk === 'PIPELINE#p' ? pipeline : records.get(sk),
  );
  mocks.list.mockImplementation(async (_pk, prefix) =>
    [...records.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, value]) => structuredClone(value)),
  );
  mocks.nextWorkItemNumber.mockResolvedValue(44);
  mocks.save.mockImplementation(async (_pk, sk, entity) => {
    records.set(sk, structuredClone(entity));
  });
  mocks.writeAll.mockImplementation(async (writes) => {
    for (const write of writes)
      records.set(write.sk, structuredClone(write.entity));
  });
  mocks.create.mockImplementation(async (_pipeline, _branch, saveBaseline) => {
    await saveBaseline('a'.repeat(40));
    return 'https://github.com/example/repo/tree/work/000044';
  });
  mocks.ensure.mockResolvedValue(92);
  mocks.merge.mockResolvedValue('b'.repeat(40));
  mocks.send.mockResolvedValue({ build: { id: 'worker:build' } });
});
it('uses live branch creation and records the baseline before accepting a production PR', async () => {
  const item = await createHotfix('p', actor, request());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(
    pipeline,
    'work/000044',
    expect.any(Function),
  );
  expect(item).toMatchObject({
    status: 'in_progress',
    hotfix: { baselineSha: 'a'.repeat(40) },
  });
  expect(mocks.writeAll.mock.calls[0][2]).toContainEqual({
    pk: 'ORG',
    sk: 'PIPELINE#p',
    expected: 2,
  });
  await expect(mergeHotfix('p', item.id, actor, item.version)).resolves.toEqual(
    { ok: true, simulated: false },
  );
  expect(mocks.merge).toHaveBeenCalledExactlyOnceWith(
    pipeline,
    92,
    'main',
    item.branch,
  );
  expect(current(item.id)).toMatchObject({
    commitSha: 'b'.repeat(40),
    hotfix: {
      productionSha: 'b'.repeat(40),
      appliedStages: { '2': { sha: 'b'.repeat(40), prNumber: 92 } },
    },
  });
});
it('records an uncertain creation failure once and never silently recreates on the same request ID', async () => {
  const data = request();
  mocks.create.mockRejectedValue(new Error('private-provider-message'));
  await expect(createHotfix('p', actor, data)).rejects.toMatchObject({
    status: 502,
  });
  expect(current(data.requestId)).toMatchObject({ status: 'failed' });
  expect(JSON.stringify(current(data.requestId))).not.toContain(
    'private-provider-message',
  );
  await createHotfix('p', actor, data);
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.unlock).toHaveBeenCalledTimes(2);
});
it('retains the hotfix state when GitHub blocks production reviews/checks or an invocation must be retried', async () => {
  const item = await createHotfix('p', actor, request()),
    before = structuredClone(current(item.id));
  mocks.merge.mockRejectedValue(
    new AppError(409, 'GitHub blocked the required reviews/checks'),
  );
  await expect(
    mergeHotfix('p', item.id, actor, item.version),
  ).rejects.toMatchObject({ status: 409 });
  expect(current(item.id)).toEqual(before);
  mocks.merge.mockResolvedValue('b'.repeat(40));
  await mergeHotfix('p', item.id, actor, item.version);
  expect(current(item.id).hotfix!.productionSha).toBe('b'.repeat(40));
});
it('starts the existing CodeBuild worker with only pipeline/promotion IDs and a stable idempotency token', async () => {
  const item = await createHotfix('p', actor, request());
  await mergeHotfix('p', item.id, actor, item.version);
  const latest = current(item.id),
    job = await backportHotfix('p', item.id, actor, 0, latest.version);
  expect(job).toMatchObject({
    kind: 'hotfix_backport',
    sourceSha: 'b'.repeat(40),
    targetIndex: 0,
    status: 'queued',
  });
  expect(mocks.send.mock.calls[0][0].input).toMatchObject({
    idempotencyToken: job.id,
    environmentVariablesOverride: [
      { name: 'PIPELINE_ID', value: 'p' },
      { name: 'PROMOTION_ID', value: job.id },
    ],
  });
  const reserved = mocks.writeAll.mock.calls.find((call) => call[3]?.acquire);
  expect(reserved?.[3]).toEqual({
    acquire: [{ pk: 'P#p', sk: `CLAIM#${item.id}`, owner: job.id, scope: 0 }],
  });
  expect(records.get(`PROMO#${job.id}`).buildId).toBe('worker:build');
});
it('retains reservations after an uncertain CodeBuild start and never records propagation', async () => {
  const item = await createHotfix('p', actor, request());
  await mergeHotfix('p', item.id, actor, item.version);
  mocks.send.mockRejectedValue(new Error('start response lost'));
  await expect(
    backportHotfix('p', item.id, actor, 0, current(item.id).version),
  ).rejects.toMatchObject({ status: 503 });
  expect(current(item.id).hotfix!.appliedStages['0']).toBeUndefined();
  expect(
    mocks.writeAll.mock.calls.filter((call) => call[3]?.release),
  ).toHaveLength(0);
  const job = [...records.values()].find(
    (value) => value.kind === 'hotfix_backport',
  );
  expect(job.status).toBe('queued');
});
