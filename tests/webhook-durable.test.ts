import { createHash, createHmac } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SQSEvent, SQSRecord } from 'aws-lambda';
import type {
  Pipeline,
  QueuedWebhook,
  WebhookDeliveryRecord,
  WebhookObservation,
  WorkItem,
} from '../src/shared/types.js';
const state = vi.hoisted(() => ({
  records: new Map<string, any>(),
  send: vi.fn(),
  ensure: vi.fn(),
  reconcile: vi.fn(),
  role: 'admin',
  listRecent: vi.fn(),
  beforeWrite: vi.fn(),
}));
vi.mock('../src/server/config.js', () => ({
  demo: false,
  config: async () => ({ githubWebhookSecret: 'test-secret' }),
}));
vi.mock('../src/server/auth.js', () => ({
  currentUser: async () => ({
    id: 'actor',
    email: 'admin@example.com',
    name: 'Admin',
    role: state.role,
  }),
  authRoute: vi.fn(),
}));
vi.mock('@aws-sdk/client-sqs', async (original) => ({
  ...(await original<typeof import('@aws-sdk/client-sqs')>()),
  SQSClient: class {
    send = state.send;
  },
}));
vi.mock('../src/server/github.js', async (original) => ({
  ...(await original<typeof import('../src/server/github.js')>()),
  ensureDevelopmentPullRequest: state.ensure,
}));
vi.mock('../src/server/reconciliation.js', () => ({
  reconcileGithub: state.reconcile,
}));
vi.mock('../src/server/store.js', async (original) => {
  const { AppError } = await import('../src/server/domain.js');
  const writeAll = async (writes: any[], release?: any, checks: any[] = []) => {
    await state.beforeWrite(writes);
    if (release || checks.length)
      throw new Error('Unexpected guard in fixture');
    for (const write of writes) {
      const old = state.records.get(`${write.pk}|${write.sk}`);
      if (
        write.expected === undefined
          ? !!old
          : old?.entity.version !== write.expected
      )
        throw new AppError(409, 'Data changed.');
    }
    for (const write of writes)
      state.records.set(`${write.pk}|${write.sk}`, structuredClone(write));
  };
  return {
    ...(await original<typeof import('../src/server/store.js')>()),
    get: async (pk: string, sk: string) =>
      structuredClone(state.records.get(`${pk}|${sk}`)?.entity),
    list: async (pk: string, prefix: string) =>
      [...state.records.values()]
        .filter((record) => record.pk === pk && record.sk.startsWith(prefix))
        .map((record) => structuredClone(record.entity)),
    listRecent: state.listRecent,
    save: async (pk: string, sk: string, entity: unknown, expected?: number) =>
      writeAll([{ pk, sk, entity, expected }]),
    writeAll,
  };
});
import { api } from '../src/server/api.js';
import { githubWebhook } from '../src/server/webhook.js';
import {
  consumeWebhook,
  saveDelivery,
} from '../src/server/webhook-deliveries.js';
import { handler } from '../src/server/webhook-consumer.js';
import {
  enqueueWebhook,
  enqueueWebhooks,
} from '../src/server/webhook-queue.js';
import { AppError } from '../src/server/domain.js';
const origin = 'http://localhost:5173',
  pk = 'P#pipeline';
const deliveryId = '11111111-2222-4333-8444-555555555555';
const pipeline: Pipeline = {
  id: 'pipeline',
  name: 'Pipeline',
  repository: 'owner/repo',
  installationId: 123,
  members: ['admin@example.com'],
  releaseManagers: [],
  stages: [
    { name: 'Dev', branch: 'dev' },
    { name: 'Prod', branch: 'main' },
  ],
  active: true,
  version: 1,
  createdAt: '',
};
const item: WorkItem = {
  id: 'item',
  pipelineId: pipeline.id,
  key: 'TEST-1',
  title: 'Test',
  type: 'task',
  ownerId: 'dev',
  ownerEmail: 'dev@example.com',
  branch: 'work/000001',
  status: 'in_progress',
  stageIndex: 0,
  version: 1,
  createdAt: '',
};
const payload = {
  repository: { full_name: 'owner/repo' },
  installation: { id: 123 },
  ref: 'refs/heads/work/000001',
  deleted: false,
  before: 'a'.repeat(40),
  sender: { email: 'private@example.com' },
  commits: [{ message: 'private-commit-body' }],
};
const envelope = (): QueuedWebhook => ({
  pipelineId: pipeline.id,
  deliveryId,
  event: 'push',
  receivedAt: new Date().toISOString(),
  repository: pipeline.repository,
  installationId: 123,
  payloadHash: createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex'),
  push: { branch: item.branch, deleted: false, before: payload.before },
});
function put(pk: string, sk: string, entity: unknown) {
  state.records.set(`${pk}|${sk}`, { pk, sk, entity: structuredClone(entity) });
}
const receipt = () =>
  state.records.get(`${pk}|DELIVERY#${deliveryId}`)
    ?.entity as WebhookDeliveryRecord;
function delivery(
  data: unknown = payload,
  event = 'push',
  secret = 'test-secret',
  id: string | null = deliveryId,
) {
  const raw = JSON.stringify(data);
  return new Request(origin + '/api/webhooks/github', {
    method: 'POST',
    headers: {
      'x-github-event': event,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`,
      ...(id ? { 'x-github-delivery': id } : {}),
    },
    body: raw,
  });
}
const call = (path: string, data?: unknown, requestOrigin = origin) =>
  api(
    new Request(origin + '/api/pipelines/pipeline' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { origin: requestOrigin, 'content-type': 'application/json' },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
  );
const sqsRecord = (messageId: string, data: unknown = envelope()): SQSRecord =>
  ({
    messageId,
    receiptHandle: 'receipt',
    body: JSON.stringify(data),
    attributes: { MessageGroupId: 'pipeline' },
    eventSource: 'aws:sqs',
    eventSourceARN: 'arn:queue',
    awsRegion: 'us-east-1',
    messageAttributes: {},
    md5OfBody: '',
  }) as SQSRecord;
beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  state.records.clear();
  state.role = 'admin';
  state.beforeWrite.mockReset();
  state.send.mockReset().mockImplementation(async (command) =>
    command.input.Entries
      ? {
          Successful: command.input.Entries.map((entry: { Id: string }) => ({
            Id: entry.Id,
            MessageId: `message-${entry.Id}`,
          })),
        }
      : { MessageId: 'message' },
  );
  state.ensure.mockReset().mockResolvedValue(42);
  state.reconcile.mockReset().mockResolvedValue(undefined);
  state.listRecent.mockImplementation(
    async (pk: string, prefix: string, limit: number) =>
      [...state.records.values()]
        .filter((record) => record.pk === pk && record.sk.startsWith(prefix))
        .sort((a, b) => b.sk.localeCompare(a.sk))
        .slice(0, limit)
        .map((record) => structuredClone(record.entity)),
  );
  process.env.WEBHOOK_QUEUE_URL = 'https://sqs.example/queue.fifo';
  process.env.WEBHOOK_QUEUE_ARN = 'arn:queue';
  put('ORG', 'PIPELINE#pipeline', pipeline);
  put(pk, 'ITEM#item', item);
});

it('acknowledges a verified event only after queuing minimal hints without processing GitHub in the request', async () => {
  const response = await githubWebhook(delivery());
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ ok: true, queued: true });
  const input = state.send.mock.calls[0][0].input;
  expect(input).toMatchObject({
    MessageGroupId: pipeline.id,
    MessageDeduplicationId: `pipeline:${deliveryId}`,
    QueueUrl: process.env.WEBHOOK_QUEUE_URL,
  });
  const queued = JSON.parse(input.MessageBody);
  expect(queued).toMatchObject({
    ...envelope(),
    receivedAt: expect.any(String),
  });
  expect(Object.keys(queued).sort()).toEqual([
    'deliveryId',
    'event',
    'installationId',
    'payloadHash',
    'pipelineId',
    'push',
    'receivedAt',
    'repository',
  ]);
  expect(input.MessageBody).not.toContain('private-');
  expect(input.MessageBody).not.toContain('test-secret');
  expect(state.ensure).not.toHaveBeenCalled();
  expect(state.reconcile).not.toHaveBeenCalled();
  expect(receipt()).toBeUndefined();
});

it('queues every matching active pipeline independently and ignores inactive or unrelated repositories', async () => {
  put('ORG', 'PIPELINE#second', { ...pipeline, id: 'second' });
  put('ORG', 'PIPELINE#inactive', {
    ...pipeline,
    id: 'inactive',
    active: false,
  });
  put('ORG', 'PIPELINE#other', {
    ...pipeline,
    id: 'other',
    installationId: 999,
  });
  expect((await githubWebhook(delivery())).status).toBe(202);
  expect(
    state.send.mock.calls[0][0].input.Entries.map(
      (entry: { MessageGroupId: string }) => entry.MessageGroupId,
    ),
  ).toEqual(['pipeline', 'second']);
  expect(
    (
      await githubWebhook(
        delivery({ ...payload, repository: { full_name: 'unrelated/repo' } }),
      )
    ).status,
  ).toBe(200);
  expect(state.send).toHaveBeenCalledOnce();
});

it('bounds fan-out batches to ten entries while preserving pipeline groups and deduplication IDs', async () => {
  const data = envelope();
  await enqueueWebhooks(
    Array.from({ length: 21 }, (_, index) => ({
      ...data,
      pipelineId: `pipeline-${index}`,
    })),
  );
  expect(
    state.send.mock.calls.map(([command]) => command.input.Entries.length),
  ).toEqual([10, 10, 1]);
  const entries = state.send.mock.calls.flatMap(
    ([command]) => command.input.Entries,
  );
  expect(entries.map((entry) => entry.MessageGroupId)).toEqual(
    Array.from({ length: 21 }, (_, index) => `pipeline-${index}`),
  );
  expect(
    entries.every(
      (entry) =>
        entry.MessageDeduplicationId ===
        `${entry.MessageGroupId}:${deliveryId}`,
    ),
  ).toBe(true);
  expect(
    entries.every((entry) => !entry.MessageBody.includes('private-')),
  ).toBe(true);
});

it.each([
  {
    Successful: [{ Id: '0' }],
    Failed: [
      { Id: '1', Code: 'InternalError', Message: 'private-provider-error' },
    ],
  },
  { Successful: [{ Id: '0' }] },
  { Successful: [{ Id: '0' }, { Id: '0' }] },
  { Successful: [{ Id: '0' }, { Id: 'unknown' }] },
  {},
])(
  'refuses HTTP acceptance when a fan-out batch is incomplete: %j',
  async (result) => {
    put('ORG', 'PIPELINE#second', { ...pipeline, id: 'second' });
    state.send.mockResolvedValueOnce(result);
    const response = await api(delivery());
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.error).toContain('every pipeline');
    expect(JSON.stringify(body)).not.toContain('private-');
    expect(state.ensure).not.toHaveBeenCalled();
    const firstIds = state.send.mock.calls[0][0].input.Entries.map(
      (entry: { MessageDeduplicationId: string }) =>
        entry.MessageDeduplicationId,
    );
    expect((await githubWebhook(delivery())).status).toBe(202);
    expect(
      state.send.mock.calls[1][0].input.Entries.map(
        (entry: { MessageDeduplicationId: string }) =>
          entry.MessageDeduplicationId,
      ),
    ).toEqual(firstIds);
  },
);

it('stops later fan-out batches after a failure and does not require a queue for unrelated events', async () => {
  delete process.env.WEBHOOK_QUEUE_URL;
  await expect(enqueueWebhooks([])).resolves.toBeUndefined();
  await expect(
    enqueueWebhooks([envelope(), { ...envelope(), pipelineId: 'second' }]),
  ).rejects.toMatchObject({ status: 503 });
  process.env.WEBHOOK_QUEUE_URL = 'https://sqs.example/queue.fifo';
  state.send.mockRejectedValueOnce(new Error('private-outage'));
  await expect(
    enqueueWebhooks(
      Array.from({ length: 11 }, (_, index) => ({
        ...envelope(),
        pipelineId: `pipeline-${index}`,
      })),
    ),
  ).rejects.toMatchObject({ status: 503 });
  expect(state.send).toHaveBeenCalledOnce();
});

it('rejects forged signatures and missing delivery IDs before queuing, and ignores ping and tag pushes', async () => {
  expect((await api(delivery(payload, 'push', 'forged'))).status).toBe(401);
  expect(
    (await api(delivery(payload, 'push', 'test-secret', null))).status,
  ).toBe(400);
  expect(
    (await api(delivery(payload, 'push', 'test-secret', 'bad-id'))).status,
  ).toBe(400);
  expect((await api(delivery({}, 'ping', 'test-secret', null))).status).toBe(
    200,
  );
  expect(
    (await api(delivery({ ...payload, ref: 'refs/tags/v1' }))).status,
  ).toBe(200);
  expect(state.send).not.toHaveBeenCalled();
});

it('returns safe failure when enqueue acceptance is unknown and reuses the deduplication ID on redelivery', async () => {
  state.send.mockRejectedValueOnce(new Error('private-provider-error'));
  const response = await api(delivery());
  expect(response.status).toBe(503);
  expect(JSON.stringify(await response.json())).not.toContain('private-');
  expect((await githubWebhook(delivery())).status).toBe(202);
  expect(state.send.mock.calls[0][0].input.MessageDeduplicationId).toBe(
    state.send.mock.calls[1][0].input.MessageDeduplicationId,
  );
  delete process.env.WEBHOOK_QUEUE_URL;
  await expect(enqueueWebhook(envelope())).rejects.toMatchObject({
    status: 503,
  });
});

it('deduplicates completed deliveries durably and retains bounded receipts with a top-level expiry', async () => {
  const data = envelope();
  await consumeWebhook(data);
  expect(receipt()).toMatchObject({
    status: 'processed',
    attempts: 1,
    version: 2,
  });
  expect(state.records.get(`${pk}|ITEM#item`).entity.sourcePr).toBe(42);
  expect(state.records.get(`${pk}|WEBHOOK`).entity).toMatchObject({
    outcome: 'processed',
  });
  expect(state.records.get(`${pk}|WEBHOOK`).entity.receivedAt).toBe(
    data.receivedAt,
  );
  expect(state.records.get(`${pk}|DELIVERY#${deliveryId}`).expiresAt).toBe(
    receipt().expiresAt,
  );
  const saved = structuredClone(receipt());
  await consumeWebhook({
    ...data,
    receivedAt: new Date(Date.now() + 600_000).toISOString(),
  });
  expect(receipt()).toEqual(saved);
  expect(state.ensure).toHaveBeenCalledOnce();
  expect(state.reconcile).toHaveBeenCalledOnce();
});

it('records a failure without raw errors and resumes from live state on the next attempt', async () => {
  state.reconcile.mockRejectedValueOnce(new Error('private-provider-body'));
  const data = envelope();
  await expect(consumeWebhook(data)).rejects.toThrow('Automatic retry');
  expect(receipt()).toMatchObject({ status: 'failed', attempts: 1 });
  expect(JSON.stringify(receipt())).not.toContain('private-');
  await consumeWebhook(data);
  expect(receipt()).toMatchObject({
    status: 'processed',
    attempts: 2,
    version: 4,
  });
  expect(state.reconcile).toHaveBeenCalledTimes(2);
  // Replaying PR discovery cannot replace existing merged/discarded state.
  expect(state.records.get(`${pk}|ITEM#item`).entity.version).toBe(2);
});

it('restarts an interrupted processing receipt and skips changed, inactive or removed pipelines', async () => {
  state.beforeWrite
    .mockImplementationOnce(() => {})
    .mockImplementation(() => {
      throw new Error('interrupted before observation');
    });
  await expect(consumeWebhook(envelope())).rejects.toThrow();
  expect(receipt()).toMatchObject({ status: 'processing', attempts: 1 });
  state.beforeWrite.mockReset();
  await consumeWebhook(envelope());
  expect(receipt().status).toBe('processed');
  for (const [index, patch] of [
    { active: false },
    { installationId: 999 },
    { repository: 'other/repo' },
  ].entries()) {
    const data = {
      ...envelope(),
      deliveryId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    };
    put('ORG', 'PIPELINE#pipeline', { ...pipeline, ...patch });
    await consumeWebhook(data);
    expect(
      state.records.get(`${pk}|DELIVERY#${data.deliveryId}`).entity.status,
    ).toBe('skipped');
  }
  expect(state.reconcile).toHaveBeenCalledOnce();
});

it('can replay after GitHub work succeeded but the final receipt write failed', async () => {
  state.beforeWrite.mockImplementation((writes) => {
    if (
      writes.some(
        (write: any) =>
          write.sk.startsWith('DELIVERY#') &&
          write.entity.status === 'processed',
      )
    )
      throw new Error('lost final receipt write');
  });
  await expect(consumeWebhook(envelope())).rejects.toThrow(
    'lost final receipt',
  );
  expect(receipt().status).toBe('processing');
  expect(state.records.get(`${pk}|ITEM#item`).entity).toMatchObject({
    sourcePr: 42,
    version: 2,
  });
  state.beforeWrite.mockReset();
  await consumeWebhook(envelope());
  expect(receipt()).toMatchObject({ status: 'processed', attempts: 2 });
  expect(state.records.get(`${pk}|ITEM#item`).entity.version).toBe(2);
});

it.each(['pull_request', 'delete'] as const)(
  'queues and consumes %s without creating development PRs',
  async (event) => {
    expect((await githubWebhook(delivery(payload, event))).status).toBe(202);
    const queued = JSON.parse(state.send.mock.calls[0][0].input.MessageBody);
    expect(queued.push).toBeUndefined();
    await consumeWebhook(queued);
    expect(state.ensure).not.toHaveBeenCalled();
    expect(state.reconcile).toHaveBeenCalledWith(pipeline, undefined);
  },
);

it('rejects a conflicting reuse of a delivery ID before making GitHub changes', async () => {
  await consumeWebhook(envelope());
  await expect(
    consumeWebhook({ ...envelope(), payloadHash: '0'.repeat(64) }),
  ).rejects.toThrow('identity mismatch');
  expect(state.reconcile).toHaveBeenCalledOnce();
});

it('preserves FIFO order after failure and rejects mismatched queue source or group', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  state.ensure.mockRejectedValue(new Error('private-failure'));
  const records = [
    sqsRecord('first'),
    sqsRecord('second', {
      ...envelope(),
      deliveryId: '00000000-0000-4000-8000-000000000000',
    }),
  ];
  expect(await handler({ Records: records })).toEqual({
    batchItemFailures: [
      { itemIdentifier: 'first' },
      { itemIdentifier: 'second' },
    ],
  });
  expect(state.ensure).toHaveBeenCalledOnce();
  for (const record of [
    { ...sqsRecord('wrong-source'), eventSourceARN: 'other-queue' },
    { ...sqsRecord('wrong-group'), attributes: { MessageGroupId: 'other' } },
    sqsRecord('bad-envelope', {}),
  ]) {
    expect(
      (await handler({ Records: [record] } as SQSEvent)).batchItemFailures,
    ).toEqual([{ itemIdentifier: record.messageId }]);
  }
  expect(state.ensure).toHaveBeenCalledOnce();
});

it('acknowledges successful and deduplicated SQS records', async () => {
  const event = { Records: [sqsRecord('message')] };
  expect(await handler(event)).toEqual({ batchItemFailures: [] });
  expect(await handler(event)).toEqual({ batchItemFailures: [] });
  expect(state.reconcile).toHaveBeenCalledOnce();
});

it('exposes only a bounded redacted processing history to administrators and release managers', async () => {
  await consumeWebhook(envelope());
  const response = await call('/webhook-deliveries');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const result = await response.json();
  expect(result.simulated).toBe(false);
  expect(result.deliveries).toHaveLength(1);
  expect(Object.keys(result.deliveries[0]).sort()).toEqual([
    'attempts',
    'deliveryId',
    'event',
    'receivedAt',
    'status',
    'updatedAt',
    'version',
  ]);
  for (const privateValue of [
    'owner/repo',
    'work/000001',
    'envelope',
    'payloadHash',
    'test-secret',
  ])
    expect(JSON.stringify(result)).not.toContain(privateValue);
  expect(state.listRecent).toHaveBeenCalledWith(pk, 'DELIVERY_HISTORY#', 20);
  state.role = 'developer';
  expect((await call('/webhook-deliveries')).status).toBe(403);
  put('ORG', 'PIPELINE#pipeline', {
    ...pipeline,
    releaseManagers: ['admin@example.com'],
  });
  expect((await call('/webhook-deliveries')).status).toBe(200);
});

async function failedDelivery() {
  state.ensure.mockRejectedValueOnce(new Error('failure'));
  await expect(consumeWebhook(envelope())).rejects.toThrow();
  return structuredClone(receipt());
}

it('queues a reviewed failed delivery retry, records its actor, and rejects stale or unauthorized retries', async () => {
  const failed = await failedDelivery();
  state.role = 'developer';
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: failed.version,
      })
    ).status,
  ).toBe(403);
  state.role = 'admin';
  expect(
    (
      await call(
        `/webhook-deliveries/${deliveryId}/retry`,
        { version: failed.version },
        'https://evil.example',
      )
    ).status,
  ).toBe(403);
  const response = await call(`/webhook-deliveries/${deliveryId}/retry`, {
    version: failed.version,
  });
  expect(response.status).toBe(202);
  expect(receipt().status).toBe('queued');
  expect(state.send.mock.calls[0][0].input.MessageDeduplicationId).toBe(
    `pipeline:${deliveryId}:${failed.version + 1}`,
  );
  expect(
    [...state.records.values()].find((record) => record.entity.actor)?.entity
      .actor,
  ).toBe('admin@example.com');
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: failed.version,
      })
    ).status,
  ).toBe(409);
  await consumeWebhook(failed.envelope);
  expect(receipt().status).toBe('processed');
  // A queued copy arriving after an automatic success performs no more GitHub work.
  await consumeWebhook(failed.envelope);
  expect(state.reconcile).toHaveBeenCalledOnce();
});

it('retains safe failure after an ambiguous retry send and does not overwrite a consumer that already progressed', async () => {
  const failed = await failedDelivery();
  state.send.mockRejectedValueOnce(new Error('private-send-error'));
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: failed.version,
      })
    ).status,
  ).toBe(503);
  expect(receipt().status).toBe('failed');
  const next = structuredClone(receipt());
  state.send.mockImplementationOnce(async () => {
    await consumeWebhook(next.envelope);
    throw new Error('response lost');
  });
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: next.version,
      })
    ).status,
  ).toBe(503);
  expect(receipt().status).toBe('processed');
});

it('does not claim a retry is queued when acceptance is unknown, and keeps the same retry ID for another attempt', async () => {
  const failed = await failedDelivery();
  state.send.mockRejectedValueOnce(new Error('response lost'));
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: failed.version,
      })
    ).status,
  ).toBe(503);
  expect(receipt()).toEqual(failed);
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: failed.version,
      })
    ).status,
  ).toBe(202);
  expect(state.send.mock.calls[0][0].input.MessageDeduplicationId).toBe(
    state.send.mock.calls[1][0].input.MessageDeduplicationId,
  );
});

it('keeps the durable retry when the status write fails and records the actor if processing wins the race', async () => {
  const failed = await failedDelivery();
  state.beforeWrite.mockImplementationOnce(() => {
    throw new Error('status write unavailable');
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: failed.version,
      })
    ).status,
  ).toBe(500);
  expect(state.send).toHaveBeenCalledOnce();
  state.beforeWrite.mockReset();
  state.send.mockImplementationOnce(async () => {
    await consumeWebhook(failed.envelope);
    return { MessageId: 'accepted' };
  });
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: failed.version,
      })
    ).status,
  ).toBe(202);
  expect(receipt().status).toBe('processed');
  expect(
    [...state.records.values()].some(
      (record) => record.entity.actor === 'admin@example.com',
    ),
  ).toBe(true);
});

it('rejects inactive, expired, missing, nonfailed and identity-mismatched retry receipts', async () => {
  const failed = await failedDelivery();
  for (const input of [{}, { version: 0 }, { version: 1.5 }])
    expect(
      (await call(`/webhook-deliveries/${deliveryId}/retry`, input)).status,
    ).toBe(400);
  expect(
    (await call('/webhook-deliveries/not-a-guid/retry', { version: 2 })).status,
  ).toBe(400);
  put('ORG', 'PIPELINE#pipeline', { ...pipeline, active: false });
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: failed.version,
      })
    ).status,
  ).toBe(409);
  put('ORG', 'PIPELINE#pipeline', pipeline);
  for (const [record, expected] of [
    [{ ...failed, expiresAt: 1 }, 404],
    [{ ...failed, status: 'processing' }, 409],
    [
      { ...failed, envelope: { ...failed.envelope, repository: 'other/repo' } },
      409,
    ],
  ] as const) {
    put(pk, `DELIVERY#${deliveryId}`, record);
    expect(
      (
        await call(`/webhook-deliveries/${deliveryId}/retry`, {
          version: failed.version,
        })
      ).status,
    ).toBe(expected);
  }
  state.records.delete(`${pk}|DELIVERY#${deliveryId}`);
  expect(
    (
      await call(`/webhook-deliveries/${deliveryId}/retry`, {
        version: failed.version,
      })
    ).status,
  ).toBe(404);
  expect(state.send).not.toHaveBeenCalled();
});

it('cannot replace a completed receipt with a stale failure or partially write its history copy', async () => {
  await consumeWebhook(envelope());
  const saved = structuredClone(receipt());
  await expect(
    saveDelivery(
      { ...saved, status: 'failed', version: saved.version + 1 },
      saved.version - 1,
    ),
  ).rejects.toBeInstanceOf(AppError);
  expect(receipt()).toEqual(saved);
  const history = state.records.get(
    `${pk}|DELIVERY_HISTORY#${saved.receivedAt}#${deliveryId}`,
  ).entity;
  expect(history).toEqual(saved);
});
