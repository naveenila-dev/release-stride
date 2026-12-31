import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Pipeline,
  WorkItem,
  WebhookObservation,
} from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({
  reconcile: vi.fn(),
  ensure: vi.fn(),
  config: vi.fn(),
}));
vi.mock('../src/server/config.js', () => ({
  demo: true,
  config: mocks.config,
}));
vi.mock('../src/server/github.js', () => ({
  ensureDevelopmentPullRequest: mocks.ensure,
}));
vi.mock('../src/server/reconciliation.js', () => ({
  reconcileGithub: mocks.reconcile,
}));
import { githubWebhook } from '../src/server/webhook.js';
import { get, save } from '../src/server/store.js';
const secret = 'test-webhook-secret';
const pipeline: Pipeline = {
  id: 'webhook',
  name: 'Test',
  repository: 'owner/repo',
  installationId: 123,
  stages: [
    { name: 'Integration', branch: 'integration' },
    { name: 'Production', branch: 'main' },
  ],
  members: [],
  active: true,
  version: 1,
  createdAt: '',
};
const item: WorkItem = {
  id: 'item',
  pipelineId: pipeline.id,
  key: 'TASK-1',
  title: 'Feature',
  type: 'feature',
  ownerId: 'dev',
  ownerEmail: 'dev@example.com',
  branch: 'work/000001',
  stageIndex: 0,
  status: 'in_progress',
  version: 1,
  createdAt: '',
};
const payload = {
  ref: 'refs/heads/work/000001',
  deleted: false,
  repository: { full_name: 'owner/repo' },
  installation: { id: 123 },
};
function delivery(
  value: unknown = payload,
  event = 'push',
  signingSecret = secret,
) {
  const raw = JSON.stringify(value);
  return new Request('https://app.example/api/webhooks/github', {
    method: 'POST',
    headers: {
      'x-github-event': event,
      'x-hub-signature-256': `sha256=${createHmac('sha256', signingSecret).update(raw).digest('hex')}`,
    },
    body: raw,
  });
}
beforeEach(async () => {
  vi.resetAllMocks();
  mocks.config.mockResolvedValue({ githubWebhookSecret: secret });
  mocks.ensure.mockResolvedValue(42);
  const oldPipeline = await get<Pipeline>('ORG', 'PIPELINE#webhook');
  await save('ORG', 'PIPELINE#webhook', pipeline, oldPipeline?.version);
  const oldItem = await get<WorkItem>('P#webhook', 'ITEM#item');
  await save('P#webhook', 'ITEM#item', item, oldItem?.version);
});
describe('signed push webhook', () => {
  it('accepts a signed delivery without browser session or origin and saves the PR', async () => {
    expect((await githubWebhook(delivery())).status).toBe(200);
    expect(mocks.ensure).toHaveBeenCalledWith(pipeline, item);
    expect(await get<WorkItem>('P#webhook', 'ITEM#item')).toMatchObject({
      sourcePr: 42,
      status: 'in_progress',
      version: 2,
    });
    await githubWebhook(delivery());
    expect((await get<WorkItem>('P#webhook', 'ITEM#item'))?.version).toBe(2);
    expect(await get<WebhookObservation>('P#webhook', 'WEBHOOK')).toMatchObject(
      { event: 'push', outcome: 'processed', finishedAt: expect.any(String) },
    );
  });
  it('rejects forged signatures before accessing GitHub', async () => {
    const before = await get('P#webhook', 'WEBHOOK');
    await expect(
      githubWebhook(delivery(payload, 'push', 'wrong')),
    ).rejects.toMatchObject({ status: 401 });
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(await get('P#webhook', 'WEBHOOK')).toEqual(before);
  });
  it('fails closed when no secret is configured', async () => {
    mocks.config.mockResolvedValue({ githubWebhookSecret: '' });
    await expect(githubWebhook(delivery())).rejects.toMatchObject({
      status: 503,
    });
  });
  it('rejects a payload changed after signing', async () => {
    const request = delivery();
    await expect(
      githubWebhook(
        new Request(request.url, {
          method: 'POST',
          headers: request.headers,
          body: JSON.stringify({ ...payload, ref: 'refs/heads/other' }),
        }),
      ),
    ).rejects.toMatchObject({ status: 401 });
  });
  it.each([
    { ...payload, deleted: true },
    { ...payload, ref: 'refs/tags/work/000001' },
    { ...payload, ref: 'refs/heads/untracked' },
    { ...payload, installation: { id: 999 } },
    { ...payload, repository: { full_name: 'other/repo' } },
  ])('ignores unrelated or deleted refs: %j', async (data) => {
    expect((await githubWebhook(delivery(data))).status).toBe(200);
    expect(mocks.ensure).not.toHaveBeenCalled();
  });
  it('accepts GitHub ping without requiring push fields', async () => {
    expect((await githubWebhook(delivery({}, 'ping'))).status).toBe(200);
    expect(mocks.ensure).not.toHaveBeenCalled();
  });
  it.each(['discarded', 'ready', 'failed', 'creating'] as const)(
    'does not create a PR for %s work',
    async (status) => {
      await save('P#webhook', 'ITEM#item', { ...item, status, version: 2 }, 1);
      await githubWebhook(delivery());
      expect(mocks.ensure).not.toHaveBeenCalled();
    },
  );
  it('ignores inactive pipelines', async () => {
    await save(
      'ORG',
      'PIPELINE#webhook',
      { ...pipeline, active: false, version: 2 },
      1,
    );
    await githubWebhook(delivery());
    expect(mocks.ensure).not.toHaveBeenCalled();
  });
  it('leaves state unchanged when no PR is needed', async () => {
    mocks.ensure.mockResolvedValue(undefined);
    await githubWebhook(delivery());
    expect(
      (await get<WorkItem>('P#webhook', 'ITEM#item'))?.sourcePr,
    ).toBeUndefined();
  });
  it.each(['pull_request', 'delete'])(
    'reconciles signed %s events without creating development PRs',
    async (event) => {
      await githubWebhook(
        delivery(
          {
            repository: payload.repository,
            installation: payload.installation,
          },
          event,
        ),
      );
      expect(mocks.reconcile).toHaveBeenCalledWith(pipeline, undefined);
      expect(mocks.ensure).not.toHaveBeenCalled();
    },
  );
  it('passes stage movement hints and reconciles deleted branches', async () => {
    await githubWebhook(
      delivery({
        ...payload,
        ref: 'refs/heads/integration',
        before: 'a'.repeat(40),
        forced: true,
      }),
    );
    expect(mocks.reconcile).toHaveBeenLastCalledWith(pipeline, {
      branch: 'integration',
      before: 'a'.repeat(40),
      forced: true,
    });
    await githubWebhook(delivery({ ...payload, deleted: true }));
    expect(mocks.reconcile).toHaveBeenLastCalledWith(pipeline, {
      branch: 'work/000001',
      before: undefined,
      forced: undefined,
    });
  });
  it('preserves a concurrent sync', async () => {
    mocks.ensure.mockImplementation(async () => {
      await save(
        'P#webhook',
        'ITEM#item',
        { ...item, status: 'ready', sourcePr: 42, version: 2 },
        1,
      );
      return 42;
    });
    await githubWebhook(delivery());
    expect(await get<WorkItem>('P#webhook', 'ITEM#item')).toMatchObject({
      status: 'ready',
      version: 2,
    });
  });
  it.each(['development', 'reconciliation'])(
    'records failed %s processing without retaining errors, headers or payload',
    async (failure) => {
      const error = new Error('private-token-and-payload');
      (failure === 'development'
        ? mocks.ensure
        : mocks.reconcile
      ).mockRejectedValue(error);
      await expect(githubWebhook(delivery())).rejects.toBe(error);
      const observation = await get<WebhookObservation>('P#webhook', 'WEBHOOK');
      expect(observation).toMatchObject({
        outcome: 'failed',
        event: 'push',
        finishedAt: expect.any(String),
      });
      expect(Object.keys(observation!).sort()).toEqual([
        'event',
        'finishedAt',
        'outcome',
        'receiptId',
        'receivedAt',
        'version',
      ]);
      expect(JSON.stringify(observation)).not.toContain('private-');
      (failure === 'development'
        ? mocks.ensure
        : mocks.reconcile
      ).mockResolvedValue(failure === 'development' ? 42 : undefined);
      await githubWebhook(delivery());
      expect(await get('P#webhook', 'WEBHOOK')).toMatchObject({
        outcome: 'processed',
      });
    },
  );
  it('does not manufacture delivery evidence for unrelated repositories, inactive pipelines or pings', async () => {
    const before = await get('P#webhook', 'WEBHOOK');
    await githubWebhook(
      delivery({ ...payload, repository: { full_name: 'other/repo' } }),
    );
    await githubWebhook(delivery({}, 'ping'));
    await save(
      'ORG',
      'PIPELINE#webhook',
      { ...pipeline, active: false, version: 2 },
      1,
    );
    await githubWebhook(delivery());
    expect(await get('P#webhook', 'WEBHOOK')).toEqual(before);
  });
});

it('routes a signed hotfix branch push through production PR discovery and keeps the item unmerged', async () => {
  const hotfix: WorkItem = {
    ...item,
    stageIndex: 1,
    hotfix: {
      reason: 'Production invoice incident',
      requestedBy: 'manager@example.com',
      policyApprovedBy: 'manager@example.com',
      policyApprovedAt: '',
      baselineSha: 'a'.repeat(40),
      appliedStages: {},
    },
    version: 2,
  };
  await save('P#webhook', 'ITEM#item', hotfix, 1);
  expect((await githubWebhook(delivery())).status).toBe(200);
  expect(mocks.ensure).toHaveBeenCalledWith(pipeline, hotfix);
  expect(await get<WorkItem>('P#webhook', 'ITEM#item')).toMatchObject({
    stageIndex: 1,
    sourcePr: 42,
    status: 'in_progress',
    hotfix: { appliedStages: {} },
  });
  await githubWebhook(delivery());
  expect((await get<WorkItem>('P#webhook', 'ITEM#item'))?.version).toBe(3);
});
