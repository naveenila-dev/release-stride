import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeBuildClient, type Build } from '@aws-sdk/client-codebuild';
import type { Pipeline, Promotion } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  list: vi.fn(),
  owner: vi.fn(),
  save: vi.fn(),
  writeAll: vi.fn(),
  unlock: vi.fn(),
  paginate: vi.fn(),
  pullGet: vi.fn(),
  pullUpdate: vi.fn(),
  role: 'admin',
}));
vi.mock('../src/server/config.js', () => ({
  demo: false,
  config: async () => ({}),
}));
vi.mock('../src/server/store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/server/store.js')>()),
  get: mocks.get,
  list: mocks.list,
  lockOwner: mocks.owner,
  promotionOwner: mocks.owner,
  migratePromotionLocks: vi.fn(),
  save: mocks.save,
  writeAll: mocks.writeAll,
  unlock: mocks.unlock,
}));
vi.mock('../src/server/auth.js', () => ({
  currentUser: async () => ({
    id: 'user',
    email: 'user@example.com',
    role: mocks.role,
  }),
  authRoute: vi.fn(),
}));
vi.mock('../src/server/github.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/server/github.js')>()),
  installation: async () => ({
    paginate: mocks.paginate,
    pulls: { list: vi.fn(), get: mocks.pullGet, update: mocks.pullUpdate },
  }),
  repoArgs: () => ({ owner: 'example', repo: 'repo' }),
}));
import {
  stoppedWorker,
  workerRecovery,
  safeLogsUrl,
} from '../src/server/worker-recovery.js';
import { api } from '../src/server/api.js';
const pipeline: Pipeline = {
  id: 'pipeline',
  name: 'Pipeline',
  repository: 'example/repo',
  installationId: 1,
  stages: [
    { name: 'Dev', branch: 'dev' },
    { name: 'Prod', branch: 'main' },
  ],
  members: ['user@example.com'],
  active: true,
  createdAt: '',
  version: 1,
};
let job: Promotion;
let build: Build;
let send: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  process.env.WORKER_PROJECT = 'worker-project';
  mocks.role = 'admin';
  job = {
    id: 'job',
    pipelineId: pipeline.id,
    itemIds: ['item'],
    targetIndex: 1,
    status: 'failed',
    requestedBy: 'user@example.com',
    branch: 'promotion/job',
    createdAt: '2026-01-01T00:00:00Z',
    version: 2,
    buildId: 'worker-project:build-id',
    progress: 'Applying selected commits',
    lastProgressAt: '2026-01-01T00:01:00Z',
  };
  build = {
    id: job.buildId,
    projectName: 'worker-project',
    buildStatus: 'TIMED_OUT',
    buildComplete: true,
    currentPhase: 'COMPLETED',
    environment: {
      type: 'LINUX_CONTAINER',
      image: 'example-image',
      computeType: 'BUILD_GENERAL1_SMALL',
      environmentVariables: [
        { name: 'PIPELINE_ID', value: pipeline.id },
        { name: 'PROMOTION_ID', value: job.id },
        { name: 'PRIVATE_KEY', value: 'private-credential' },
      ],
    },
    logs: {
      deepLink:
        'https://console.aws.amazon.com/cloudwatch/home?region=us-east-1#logsV2:log-groups',
    },
    phases: [{ phaseType: 'BUILD', endTime: new Date('2026-01-01T00:02:00Z') }],
  };
  send = vi
    .spyOn(CodeBuildClient.prototype, 'send')
    .mockImplementation(async () => ({ builds: [build] })) as typeof send;
  mocks.get.mockImplementation(async (pk: string, sk: string) =>
    sk === 'PIPELINE#pipeline'
      ? pipeline
      : sk === 'PROMO#job'
        ? job
        : sk === 'ITEM#item'
          ? { id: 'item', pipelineId: 'pipeline' }
          : undefined,
  );
  mocks.owner.mockResolvedValue('job');
  mocks.list.mockResolvedValue([]);
  mocks.save.mockResolvedValue(undefined);
  mocks.paginate.mockResolvedValue([]);
  mocks.pullUpdate.mockResolvedValue({});
});

it('reports the lock, bounded worker metadata, progress, and logs without exposing environment secrets', async () => {
  const result = await workerRecovery(pipeline);
  expect(result).toMatchObject({
    lockOwner: 'job',
    canCancel: true,
    canReconcile: false,
    promotion: { lastProgressAt: job.lastProgressAt },
    worker: {
      state: 'TIMED_OUT',
      terminal: true,
      lastUpdateAt: '2026-01-01T00:02:00.000Z',
    },
  });
  expect(result.worker.logsUrl).toContain('console.aws.amazon.com');
  expect(JSON.stringify(result)).not.toContain('private-credential');
  expect(JSON.stringify(result)).not.toContain('PRIVATE_KEY');
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.writeAll).not.toHaveBeenCalled();
});

for (const state of [
  'FAILED',
  'FAULT',
  'STOPPED',
  'TIMED_OUT',
  'SUCCEEDED',
] as const) {
  it(`confirms ${state} only when CodeBuild reports completion`, async () => {
    build.buildStatus = state;
    expect((await stoppedWorker(job)).terminal).toBe(true);
    build.buildComplete = false;
    await expect(stoppedWorker(job)).rejects.toMatchObject({ status: 409 });
    delete build.buildComplete;
    await expect(stoppedWorker(job)).rejects.toMatchObject({ status: 409 });
  });
}
for (const failure of [
  'running',
  'missing',
  'permissions',
  'wrong-pipeline',
  'wrong-promotion',
  'wrong-project',
  'duplicate-variable',
  'unknown-status',
] as const) {
  it(`retains an uncertain lock for ${failure}`, async () => {
    if (failure === 'running') build.buildStatus = 'IN_PROGRESS';
    if (failure === 'missing') send.mockResolvedValue({ builds: [] });
    if (failure === 'permissions')
      send.mockRejectedValue(new Error('private-credential denied'));
    if (failure === 'wrong-pipeline')
      build.environment!.environmentVariables![0].value = 'another';
    if (failure === 'wrong-promotion')
      build.environment!.environmentVariables![1].value = 'another';
    if (failure === 'wrong-project') build.projectName = 'another';
    if (failure === 'duplicate-variable')
      build.environment!.environmentVariables!.push({
        name: 'PIPELINE_ID',
        value: pipeline.id,
      });
    if (failure === 'unknown-status')
      build.buildStatus = 'UNKNOWN' as Build['buildStatus'];
    const result = await workerRecovery(pipeline);
    expect(result.canCancel).toBe(false);
    expect(result.worker.terminal).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private-credential');
    await expect(stoppedWorker(job)).rejects.toMatchObject({ status: 409 });
  });
}
it('handles missing build IDs, orphaned locks, and unlocked pipelines without guessing a worker', async () => {
  job.buildId = undefined;
  expect((await workerRecovery(pipeline)).guidance.join(' ')).toContain(
    'Build ID is unavailable',
  );
  expect(send).not.toHaveBeenCalled();
  mocks.get.mockResolvedValue(undefined);
  expect((await workerRecovery(pipeline)).guidance.join(' ')).toContain(
    'no saved promotion',
  );
  mocks.owner.mockResolvedValue(undefined);
  expect(await workerRecovery(pipeline)).toMatchObject({
    lockOwner: null,
    worker: { state: 'NO_LOCK' },
    canCancel: false,
  });
});
it('allows reconciliation only for verified terminal failures and disables actions on inactive pipelines', async () => {
  job.status = 'running';
  expect((await workerRecovery(pipeline)).canReconcile).toBe(true);
  build.buildStatus = 'SUCCEEDED';
  const succeeded = await workerRecovery(pipeline);
  expect(succeeded.canReconcile).toBe(false);
  expect(succeeded.guidance.join(' ')).toContain('recovery helper');
  job.status = 'failed';
  expect((await workerRecovery({ ...pipeline, active: false })).canCancel).toBe(
    false,
  );
});
it('rejects non-console, executable and credential-bearing log links', () => {
  for (const url of [
    'javascript:alert(1)',
    'https://console.aws.amazon.com.evil.example/cloudwatch/home',
    'https://user:secret@console.aws.amazon.com/cloudwatch/home',
    'https://console.aws.amazon.com/other',
    'http://console.aws.amazon.com/cloudwatch/home',
  ])
    expect(safeLogsUrl(url)).toBeUndefined();
});

async function call(tail: string, method = 'POST') {
  return api(
    new Request(`http://localhost:5173/api/pipelines/pipeline${tail}`, {
      method,
      headers: {
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
      },
      ...(method === 'POST' ? { body: '{}' } : {}),
    }),
  );
}
describe('worker recovery API actions', () => {
  it('scopes diagnostics to administrators and pipeline release managers', async () => {
    expect((await call('/worker-recovery', 'GET')).status).toBe(200);
    mocks.role = 'developer';
    expect((await call('/worker-recovery', 'GET')).status).toBe(403);
    pipeline.releaseManagers = ['user@example.com'];
    expect((await call('/worker-recovery', 'GET')).status).toBe(200);
    delete pipeline.releaseManagers;
  });
  it('blocks cancellation before any GitHub or persistence action if termination is uncertain', async () => {
    build.buildComplete = false;
    expect((await call('/promotions/job/cancel')).status).toBe(409);
    expect(mocks.paginate).not.toHaveBeenCalled();
    expect(mocks.writeAll).not.toHaveBeenCalled();
  });
  it('checks the current lock owner and does not release another promotion’s lock', async () => {
    mocks.owner.mockResolvedValue('other-job');
    expect((await call('/promotions/job/cancel')).status).toBe(409);
    expect(mocks.writeAll).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('cancels with an atomic matching-owner transaction after verifying worker termination', async () => {
    expect((await call('/promotions/job/cancel')).status).toBe(200);
    expect(mocks.writeAll).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          expected: 2,
          entity: expect.objectContaining({
            error: 'Canceled by administrator.',
          }),
        }),
      ]),
      undefined,
      [],
      {
        release: [
          { pk: 'P#pipeline', sk: 'CLAIM#item', owner: 'job', scope: 1 },
        ],
      },
    );
    expect(mocks.unlock).not.toHaveBeenCalled();
  });
  it('retains the lock and state if cancellation persistence conflicts', async () => {
    mocks.writeAll.mockRejectedValueOnce({
      name: 'TransactionCanceledException',
    });
    expect((await call('/promotions/job/cancel')).status).toBe(500);
    expect(mocks.unlock).not.toHaveBeenCalled();
  });
  it('checks every discovered PR and refuses a merged promotion', async () => {
    mocks.paginate.mockResolvedValue([{ number: 1 }, { number: 2 }]);
    mocks.pullGet.mockImplementation(async ({ pull_number }) => ({
      data: { merged: pull_number === 2, state: 'closed' },
    }));
    expect((await call('/promotions/job/cancel')).status).toBe(409);
    expect(mocks.pullGet).toHaveBeenCalledTimes(2);
    expect(mocks.writeAll).not.toHaveBeenCalled();
  });
  it('reconciles a terminal failure while preserving the lock and rejects successful-but-unrecorded workers', async () => {
    job.status = 'running';
    expect((await call('/promotions/job/reconcile')).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(
      'P#pipeline',
      'PROMO#job',
      expect.objectContaining({ status: 'failed' }),
      2,
    );
    expect(mocks.writeAll).not.toHaveBeenCalled();
    expect(mocks.unlock).not.toHaveBeenCalled();
    build.buildStatus = 'SUCCEEDED';
    expect((await call('/promotions/job/reconcile')).status).toBe(409);
  });
});
