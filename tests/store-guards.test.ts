import { beforeEach, expect, it, vi } from 'vitest';
import type { Activity } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../src/server/config.js', () => ({ demo: false }));
vi.mock('@aws-sdk/lib-dynamodb', async (original) => ({
  ...(await original<typeof import('@aws-sdk/lib-dynamodb')>()),
  DynamoDBDocumentClient: { from: () => ({ send: mocks.send }) },
}));
import { listRecent, lock, writeAll } from '../src/server/store.js';
const entity: Activity = {
  id: 'event',
  pipelineId: 'test',
  actor: 'test',
  message: 'changed',
  createdAt: '',
  version: 1,
};
beforeEach(() => {
  mocks.send.mockReset();
  process.env.TABLE_NAME = 'test-table';
});

it('checks versions, absent accounts and retained lock ownership in the DynamoDB write transaction', async () => {
  await writeAll([{ pk: 'P#test', sk: 'EVENT#event', entity }], undefined, [
    { pk: 'ORG', sk: 'PIPELINE#test', expected: 3 },
    { pk: 'ORG', sk: 'USER#invited@example.com' },
    { pk: 'P#test', sk: 'LOCK', owner: 'promotion' },
  ]);
  const transaction = mocks.send.mock.calls[0][0].input.TransactItems;
  expect(transaction).toEqual([
    {
      ConditionCheck: {
        TableName: 'test-table',
        Key: { pk: 'ORG', sk: 'PIPELINE#test' },
        ConditionExpression: '#entity.#version = :version',
        ExpressionAttributeNames: {
          '#entity': 'entity',
          '#version': 'version',
        },
        ExpressionAttributeValues: { ':version': 3 },
      },
    },
    {
      ConditionCheck: {
        TableName: 'test-table',
        Key: { pk: 'ORG', sk: 'USER#invited@example.com' },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    },
    {
      ConditionCheck: {
        TableName: 'test-table',
        Key: { pk: 'P#test', sk: 'LOCK' },
        ConditionExpression: '#owner = :owner',
        ExpressionAttributeNames: { '#owner': 'owner' },
        ExpressionAttributeValues: { ':owner': 'promotion' },
      },
    },
    {
      Put: {
        TableName: 'test-table',
        Item: { pk: 'P#test', sk: 'EVENT#event', entity },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    },
  ]);
});

it('maps failed transaction guards to retryable conflicts and preserves service failures', async () => {
  mocks.send.mockRejectedValueOnce({ name: 'TransactionCanceledException' });
  await expect(
    writeAll([{ pk: 'P#test', sk: 'EVENT#event', entity }], undefined, [
      { pk: 'ORG', sk: 'PIPELINE#test', expected: 3 },
    ]),
  ).rejects.toMatchObject({ status: 409 });
  const failure = new Error('DynamoDB unavailable');
  mocks.send.mockRejectedValueOnce(failure);
  await expect(
    writeAll([{ pk: 'P#test', sk: 'EVENT#event', entity }]),
  ).rejects.toBe(failure);
});

it('writes TTL only when requested and queries bounded recent delivery keys without a table scan', async () => {
  await writeAll([
    { pk: 'P#test', sk: 'DELIVERY#one', entity, expiresAt: 123456 },
  ]);
  expect(
    mocks.send.mock.calls[0][0].input.TransactItems[0].Put.Item,
  ).toMatchObject({ expiresAt: 123456 });
  mocks.send.mockResolvedValueOnce({ Items: [{ entity }] });
  expect(await listRecent('P#test', 'DELIVERY_HISTORY#', 20)).toEqual([entity]);
  expect(mocks.send.mock.calls[1][0].input).toEqual({
    TableName: 'test-table',
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
    ExpressionAttributeValues: {
      ':pk': 'P#test',
      ':prefix': 'DELIVERY_HISTORY#',
    },
    ScanIndexForward: false,
    Limit: 20,
    ConsistentRead: true,
  });
  await expect(
    listRecent('P#test', 'DELIVERY_HISTORY#', 0),
  ).rejects.toMatchObject({ status: 400 });
});

it('atomically acquires a stage lock while excluding pipeline-wide operations', async () => {
  mocks.send.mockResolvedValue({});
  await lock('P#test', 'uat-job', 1);
  expect(mocks.send.mock.calls.at(-1)![0].input.TransactItems).toEqual([
    {
      ConditionCheck: {
        TableName: 'test-table',
        Key: { pk: 'P#test', sk: 'LOCK' },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    },
    {
      Put: {
        TableName: 'test-table',
        Item: { pk: 'P#test', sk: 'LOCK#1', owner: 'uat-job' },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    },
  ]);
});

it('atomically excludes every supported stage when acquiring a pipeline configuration lock', async () => {
  mocks.send.mockResolvedValue({});
  await lock('P#test', 'configuration');
  const entries = mocks.send.mock.calls[0][0].input.TransactItems;
  expect(entries).toHaveLength(9);
  expect(
    entries.slice(0, 8).map((entry: any) => entry.ConditionCheck.Key.sk),
  ).toEqual(Array.from({ length: 8 }, (_, index) => `LOCK#${index}`));
  expect(entries.at(-1).Put.Item).toEqual({
    pk: 'P#test',
    sk: 'LOCK',
    owner: 'configuration',
  });
});

it('migrates a legacy pipeline lock into item reservations in one guarded transaction', async () => {
  mocks.send
    .mockResolvedValueOnce({
      Item: { pk: 'P#test', sk: 'LOCK', owner: 'production' },
    })
    .mockResolvedValueOnce({ Items: [] })
    .mockResolvedValueOnce({
      Item: {
        entity: {
          id: 'production',
          itemIds: ['one', 'two'],
          targetIndex: 3,
          status: 'awaiting_merge',
          version: 2,
        },
      },
    })
    .mockResolvedValue({});
  await lock('P#test', 'uat', 1);
  const migration = mocks.send.mock.calls[3][0].input.TransactItems;
  expect(migration.slice(0, 2).map((entry: any) => entry.Put)).toEqual(
    ['one', 'two'].map((id) => ({
      TableName: 'test-table',
      Item: { pk: 'P#test', sk: `CLAIM#${id}`, owner: 'production', scope: 3 },
      ConditionExpression: 'attribute_not_exists(pk)',
    })),
  );
  expect(migration[2].ConditionCheck).toMatchObject({
    Key: { pk: 'P#test', sk: 'PROMO#production' },
    ExpressionAttributeValues: { ':version': 2 },
  });
  expect(migration[3].Delete).toMatchObject({
    Key: { pk: 'P#test', sk: 'LOCK' },
    ExpressionAttributeValues: { ':owner': 'production' },
  });
  expect(
    mocks.send.mock.calls[4][0].input.TransactItems.at(-1).Put.Item.sk,
  ).toBe('LOCK#1');
});

it('retains legacy ownership and does not acquire a merge lock after a reservation migration conflict', async () => {
  mocks.send
    .mockResolvedValueOnce({
      Item: { pk: 'P#test', sk: 'LOCK', owner: 'production' },
    })
    .mockResolvedValueOnce({ Items: [] })
    .mockResolvedValueOnce({
      Item: {
        entity: {
          id: 'production',
          itemIds: ['one'],
          targetIndex: 3,
          status: 'running',
          version: 1,
        },
      },
    })
    .mockRejectedValueOnce({ name: 'TransactionCanceledException' });
  await expect(lock('P#test', 'uat', 1)).rejects.toMatchObject({ status: 409 });
  expect(mocks.send).toHaveBeenCalledTimes(4);
});

it('completes legacy promotions before migration and scoped promotions without releasing another target', async () => {
  mocks.send
    .mockResolvedValueOnce({ Item: { owner: 'old' } })
    .mockResolvedValueOnce({ Item: { entity: { targetIndex: 3 } } })
    .mockResolvedValue({});
  await writeAll([], { pk: 'P#test', owner: 'old', scope: 3 });
  expect(
    mocks.send.mock.calls[2][0].input.TransactItems[0].Delete,
  ).toMatchObject({
    Key: { pk: 'P#test', sk: 'LOCK' },
    ExpressionAttributeValues: { ':owner': 'old' },
  });
  mocks.send.mockClear();
  await writeAll([], { pk: 'P#test', owner: 'new', scope: 1 });
  expect(
    mocks.send.mock.calls[1][0].input.TransactItems[0].Delete,
  ).toMatchObject({
    Key: { pk: 'P#test', sk: 'LOCK#1' },
    ExpressionAttributeValues: { ':owner': 'new' },
  });
});
