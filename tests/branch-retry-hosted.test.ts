import { beforeEach, expect, it, vi } from 'vitest';
import type { Pipeline, WorkItem } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  lock: vi.fn(),
  unlock: vi.fn(),
  save: vi.fn(),
  writeAll: vi.fn(),
  itemClaimOwner: vi.fn(),
  retryMissingBranch: vi.fn(),
}));
vi.mock('../src/server/config.js', () => ({ demo: false }));
vi.mock('../src/server/store.js', () => mocks);
vi.mock('../src/server/github.js', () => ({
  retryMissingBranch: mocks.retryMissingBranch,
}));
import { retryWorkBranch } from '../src/server/branch-retry.js';
import { AppError } from '../src/server/domain.js';
const pipeline: Pipeline = {
  id: 'test',
  name: 'Test',
  repository: 'example/repo',
  installationId: 12,
  stages: [
    { name: 'Dev', branch: 'dev' },
    { name: 'Prod', branch: 'main' },
  ],
  active: true,
  members: ['owner@example.com'],
  version: 3,
  createdAt: '',
};
const item: WorkItem = {
  id: 'item',
  pipelineId: 'test',
  key: 'FIX',
  title: 'Fix',
  type: 'bug',
  ownerId: 'user',
  ownerEmail: 'owner@example.com',
  branch: 'work/000042',
  status: 'failed',
  stageIndex: 0,
  version: 2,
  createdAt: '',
  dependencyIds: ['previous'],
  error: 'failed',
};
const actor = {
  id: 'user',
  email: item.ownerEmail,
  name: 'Owner',
  role: 'developer' as const,
};
const retry = () => retryWorkBranch('test', 'item', actor, 2);
beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockImplementation(async (_pk, sk) =>
    sk === 'PIPELINE#test' ? pipeline : item,
  );
  mocks.retryMissingBranch.mockImplementation(
    async (_pipeline, _branch, begin) => {
      await begin();
      return 'https://github.com/example/repo/tree/work/000042';
    },
  );
});
it('runs live branch verification/creation and uses conditional terminal writes with atomic activity', async () => {
  await expect(retry()).resolves.toEqual({ ok: true, simulated: false });
  expect(mocks.retryMissingBranch).toHaveBeenCalledExactlyOnceWith(
    pipeline,
    item.branch,
    expect.any(Function),
  );
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
    'P#test',
    'ITEM#item',
    { ...item, status: 'creating', error: undefined, version: 3 },
    2,
  );
  expect(mocks.writeAll).toHaveBeenCalledExactlyOnceWith(
    [
      {
        pk: 'P#test',
        sk: 'ITEM#item',
        expected: 3,
        entity: {
          ...item,
          status: 'in_progress',
          error: undefined,
          branchUrl: 'https://github.com/example/repo/tree/work/000042',
          version: 4,
        },
      },
      expect.objectContaining({
        pk: 'P#test',
        entity: expect.objectContaining({
          actor: actor.email,
          message: 'FIX: branch creation retry created work/000042.',
        }),
      }),
    ],
    undefined,
    [
      { pk: 'ORG', sk: 'PIPELINE#test', expected: 3 },
      { pk: 'P#test', sk: 'LOCK#0', owner: expect.any(String) },
    ],
  );
  expect(mocks.unlock).toHaveBeenCalledWith('P#test', expect.any(String), 0);
});
it('leaves saved failed state intact when remote inspection fails', async () => {
  mocks.retryMissingBranch.mockRejectedValue(
    new AppError(409, 'branch already exists'),
  );
  await expect(retry()).rejects.toMatchObject({ status: 409 });
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.writeAll).not.toHaveBeenCalled();
  expect(mocks.unlock).toHaveBeenCalledOnce();
});
it('records uncertain create failures without exposing upstream errors and requires a fresh inspection on the next retry', async () => {
  mocks.retryMissingBranch.mockImplementation(
    async (_pipeline, _branch, begin) => {
      await begin();
      throw new Error('private-provider-error');
    },
  );
  await expect(retry()).rejects.toMatchObject({
    status: 502,
    message: expect.stringContaining('Could not confirm branch creation'),
  });
  const writes = mocks.writeAll.mock.calls[0][0];
  expect(writes[0]).toMatchObject({
    expected: 3,
    entity: { status: 'failed', version: 4, dependencyIds: ['previous'] },
  });
  expect(JSON.stringify(writes)).not.toContain('private-provider-error');
  expect(mocks.unlock).toHaveBeenCalledOnce();
});
it('does not replace uncertain database outcomes with a guessed failed status', async () => {
  mocks.writeAll.mockRejectedValue(new AppError(409, 'Data changed'));
  await expect(retry()).rejects.toMatchObject({ status: 409 });
  expect(mocks.writeAll).toHaveBeenCalledOnce();
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.unlock).toHaveBeenCalledOnce();
});
it('does not call GitHub for an item from another pipeline', async () => {
  mocks.get.mockImplementation(async (_pk, sk) =>
    sk === 'PIPELINE#test' ? pipeline : { ...item, pipelineId: 'other' },
  );
  await expect(retry()).rejects.toMatchObject({ status: 404 });
  expect(mocks.retryMissingBranch).not.toHaveBeenCalled();
});
