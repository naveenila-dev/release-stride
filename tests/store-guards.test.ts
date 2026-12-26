import { beforeEach, expect, it, vi } from 'vitest';
import type { Activity } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../src/server/config.js', () => ({ demo: false }));
vi.mock('@aws-sdk/lib-dynamodb', async original => ({
  ...await original<typeof import('@aws-sdk/lib-dynamodb')>(),
  DynamoDBDocumentClient: { from: () => ({ send: mocks.send }) }
}));
import { writeAll } from '../src/server/store.js';
const entity: Activity = { id: 'event', pipelineId: 'test', actor: 'test', message: 'changed', createdAt: '', version: 1 };
beforeEach(() => { mocks.send.mockReset(); process.env.TABLE_NAME = 'test-table'; });

it('checks versions, absent accounts and retained lock ownership in the DynamoDB write transaction', async () => {
  await writeAll([{ pk: 'P#test', sk: 'EVENT#event', entity }], undefined, [
    { pk: 'ORG', sk: 'PIPELINE#test', expected: 3 },
    { pk: 'ORG', sk: 'USER#invited@example.com' },
    { pk: 'P#test', sk: 'LOCK', owner: 'promotion' }
  ]);
  const transaction = mocks.send.mock.calls[0][0].input.TransactItems;
  expect(transaction).toEqual([
    { ConditionCheck: { TableName: 'test-table', Key: { pk: 'ORG', sk: 'PIPELINE#test' }, ConditionExpression: '#entity.#version = :version', ExpressionAttributeNames: { '#entity': 'entity', '#version': 'version' }, ExpressionAttributeValues: { ':version': 3 } } },
    { ConditionCheck: { TableName: 'test-table', Key: { pk: 'ORG', sk: 'USER#invited@example.com' }, ConditionExpression: 'attribute_not_exists(pk)' } },
    { ConditionCheck: { TableName: 'test-table', Key: { pk: 'P#test', sk: 'LOCK' }, ConditionExpression: '#owner = :owner', ExpressionAttributeNames: { '#owner': 'owner' }, ExpressionAttributeValues: { ':owner': 'promotion' } } },
    { Put: { TableName: 'test-table', Item: { pk: 'P#test', sk: 'EVENT#event', entity }, ConditionExpression: 'attribute_not_exists(pk)' } }
  ]);
});

it('maps failed transaction guards to retryable conflicts and preserves service failures', async () => {
  mocks.send.mockRejectedValueOnce({ name: 'TransactionCanceledException' });
  await expect(writeAll([{ pk: 'P#test', sk: 'EVENT#event', entity }], undefined, [{ pk: 'ORG', sk: 'PIPELINE#test', expected: 3 }])).rejects.toMatchObject({ status: 409 });
  const failure = new Error('DynamoDB unavailable');
  mocks.send.mockRejectedValueOnce(failure);
  await expect(writeAll([{ pk: 'P#test', sk: 'EVENT#event', entity }])).rejects.toBe(failure);
});
