import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  UpdateCommand,
  PutCommand,
  QueryCommand,
  DeleteCommand,
  TransactWriteCommand,
  type QueryCommandOutput,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { AppError } from './domain.js';
import { demo } from './config.js';
import type { RecordEntity } from '../shared/types.js';
const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const memory = new Map<string, any>();
const table = () => process.env.TABLE_NAME!;
const key = (pk: string, sk: string) => `${pk}|${sk}`;
export type Write = {
  pk: string;
  sk: string;
  entity: RecordEntity;
  expected?: number;
  expiresAt?: number;
};
// Check read dependencies in the same transaction without rewriting them.
// An omitted expected version requires that the record still does not exist.
export type ReadCheck =
  | { pk: string; sk: string; expected?: number }
  | { pk: string; sk: 'LOCK'; owner: string };
type TransactionItem = NonNullable<
  TransactWriteCommandInput['TransactItems']
>[number];
function readCondition(
  check: ReadCheck,
): NonNullable<TransactionItem['ConditionCheck']> {
  const base = { TableName: table(), Key: { pk: check.pk, sk: check.sk } };
  if ('owner' in check)
    return {
      ...base,
      ConditionExpression: '#owner = :owner',
      ExpressionAttributeNames: { '#owner': 'owner' },
      ExpressionAttributeValues: { ':owner': check.owner },
    };
  if (check.expected === undefined)
    return { ...base, ConditionExpression: 'attribute_not_exists(pk)' };
  return {
    ...base,
    ConditionExpression: '#entity.#version = :version',
    ExpressionAttributeNames: { '#entity': 'entity', '#version': 'version' },
    ExpressionAttributeValues: { ':version': check.expected },
  };
}
export async function get<T>(pk: string, sk: string): Promise<T | undefined> {
  if (demo) return structuredClone(memory.get(key(pk, sk))?.entity);
  return (
    await client.send(
      new GetCommand({
        TableName: table(),
        Key: { pk, sk },
        ConsistentRead: true,
      }),
    )
  ).Item?.entity;
}
export async function list<T>(pk: string, prefix: string): Promise<T[]> {
  if (demo)
    return [...memory.values()]
      .filter((r) => r.pk === pk && r.sk.startsWith(prefix))
      .map((r) => structuredClone(r.entity));
  const output: T[] = [];
  let cursor: QueryCommandOutput['LastEvaluatedKey'];
  do {
    const result: QueryCommandOutput = await client.send(
      new QueryCommand({
        TableName: table(),
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: { ':pk': pk, ':prefix': prefix },
        ExclusiveStartKey: cursor,
        ConsistentRead: true,
      }),
    );
    output.push(...(result.Items ?? []).map((r) => r.entity));
    cursor = result.LastEvaluatedKey;
  } while (cursor);
  return output;
}
// Time-prefixed keys let the delivery panel read a bounded recent window.
export async function listRecent<T>(
  pk: string,
  prefix: string,
  limit: number,
): Promise<T[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new AppError(400, 'Invalid recent-record limit.');
  if (demo)
    return [...memory.values()]
      .filter((record) => record.pk === pk && record.sk.startsWith(prefix))
      .sort((a, b) => b.sk.localeCompare(a.sk))
      .slice(0, limit)
      .map((record) => structuredClone(record.entity));
  const result = await client.send(
    new QueryCommand({
      TableName: table(),
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': pk, ':prefix': prefix },
      ScanIndexForward: false,
      Limit: limit,
      ConsistentRead: true,
    }),
  );
  return (result.Items ?? []).map((record) => record.entity);
}
export async function writeAll(
  writes: Write[],
  release?: { pk: string; owner: string },
  checks: ReadCheck[] = [],
) {
  if (demo) {
    if (release && memory.get(key(release.pk, 'LOCK'))?.owner !== release.owner)
      throw new AppError(409, 'Promotion lock changed. Refresh and retry.');
    for (const check of checks) {
      const old = memory.get(key(check.pk, check.sk));
      const matches =
        'owner' in check
          ? old?.owner === check.owner
          : check.expected === undefined
            ? !old
            : old?.entity.version === check.expected;
      if (!matches) throw new AppError(409, 'Data changed. Refresh and retry.');
    }
    for (const w of writes) {
      const old = memory.get(key(w.pk, w.sk));
      if (w.expected === undefined ? !!old : old?.entity.version !== w.expected)
        throw new AppError(409, 'Data changed. Refresh and retry.');
    }
    for (const w of writes) memory.set(key(w.pk, w.sk), structuredClone(w));
    if (release) {
      const lock = memory.get(key(release.pk, 'LOCK'));
      if (lock?.owner === release.owner) memory.delete(key(release.pk, 'LOCK'));
    }
    return;
  }
  try {
    await client.send(
      new TransactWriteCommand({
        TransactItems: [
          ...checks.map((check) => ({ ConditionCheck: readCondition(check) })),
          ...writes.map((w) => ({
            Put: {
              TableName: table(),
              Item: {
                pk: w.pk,
                sk: w.sk,
                entity: w.entity,
                ...(w.expiresAt === undefined
                  ? {}
                  : { expiresAt: w.expiresAt }),
              },
              ConditionExpression:
                w.expected === undefined
                  ? 'attribute_not_exists(pk)'
                  : '#entity.#version = :version',
              ...(w.expected === undefined
                ? {}
                : {
                    ExpressionAttributeNames: {
                      '#entity': 'entity',
                      '#version': 'version',
                    },
                    ExpressionAttributeValues: { ':version': w.expected },
                  }),
            },
          })),
          ...(release
            ? [
                {
                  Delete: {
                    TableName: table(),
                    Key: { pk: release.pk, sk: 'LOCK' },
                    ConditionExpression: '#owner = :owner',
                    ExpressionAttributeNames: { '#owner': 'owner' },
                    ExpressionAttributeValues: { ':owner': release.owner },
                  },
                },
              ]
            : []),
        ],
      }),
    );
  } catch (e: any) {
    if (e.name === 'TransactionCanceledException')
      throw new AppError(
        409,
        'Data changed or another operation is in progress. Refresh and retry.',
      );
    throw e;
  }
}
export async function save(
  pk: string,
  sk: string,
  entity: RecordEntity,
  expected?: number,
) {
  await writeAll([{ pk, sk, entity, expected }]);
}
// Locks deliberately have no expiry: a crashed worker must be reconciled before another promotion.
export async function lock(pk: string, owner: string) {
  if (demo) {
    if (memory.has(key(pk, 'LOCK')))
      throw new AppError(409, 'A promotion is already in progress.');
    memory.set(key(pk, 'LOCK'), { owner });
    return;
  }
  try {
    await client.send(
      new PutCommand({
        TableName: table(),
        Item: { pk, sk: 'LOCK', owner },
        ConditionExpression: 'attribute_not_exists(pk)',
      }),
    );
  } catch (e: any) {
    if (e.name === 'ConditionalCheckFailedException')
      throw new AppError(409, 'A promotion is already in progress.');
    throw e;
  }
}
export async function unlock(pk: string, owner: string) {
  if (demo) {
    if (memory.get(key(pk, 'LOCK'))?.owner === owner)
      memory.delete(key(pk, 'LOCK'));
    return;
  }
  try {
    await client.send(
      new DeleteCommand({
        TableName: table(),
        Key: { pk, sk: 'LOCK' },
        ConditionExpression: '#owner = :owner',
        ExpressionAttributeNames: { '#owner': 'owner' },
        ExpressionAttributeValues: { ':owner': owner },
      }),
    );
  } catch (e: any) {
    if (e.name !== 'ConditionalCheckFailedException') throw e;
  }
}

// One durable sequence across the app keeps branches distinct across pipelines sharing a repository.
export async function nextWorkItemNumber(): Promise<number> {
  if (demo) {
    const counterKey = key('ORG', 'COUNTER#WORK_ITEM');
    const value = (memory.get(counterKey)?.value ?? 0) + 1;
    memory.set(counterKey, { value });
    return value;
  }
  const result = await client.send(
    new UpdateCommand({
      TableName: table(),
      Key: { pk: 'ORG', sk: 'COUNTER#WORK_ITEM' },
      UpdateExpression: 'ADD #value :one',
      ExpressionAttributeNames: { '#value': 'value' },
      ExpressionAttributeValues: { ':one': 1 },
      ReturnValues: 'UPDATED_NEW',
    }),
  );
  const value = result.Attributes?.value;
  if (!Number.isSafeInteger(value) || value < 1)
    throw new AppError(503, 'Could not allocate a work item number.');
  return value;
}

// Only the credential-free local runtime may replace its in-memory simulation.
export function replaceDemoState(
  writes: Write[],
  workItemCount: number,
  promotionLock?: string,
) {
  if (!demo) throw new AppError(404, 'Route not found.');
  const replacement = new Map<string, any>();
  for (const write of writes)
    replacement.set(key(write.pk, write.sk), structuredClone(write));
  replacement.set(key('ORG', 'COUNTER#WORK_ITEM'), { value: workItemCount });
  if (promotionLock)
    replacement.set(key('P#demo', 'LOCK'), { owner: promotionLock });
  memory.clear();
  for (const [id, value] of replacement) memory.set(id, value);
}

export async function lockOwner(pk: string): Promise<string | undefined> {
  const record = demo
    ? memory.get(key(pk, 'LOCK'))
    : (
        await client.send(
          new GetCommand({
            TableName: table(),
            Key: { pk, sk: 'LOCK' },
            ConsistentRead: true,
          }),
        )
      ).Item;
  return typeof record?.owner === 'string' ? record.owner : undefined;
}
