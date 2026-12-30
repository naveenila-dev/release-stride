import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  UpdateCommand,
  QueryCommand,
  DeleteCommand,
  TransactWriteCommand,
  type QueryCommandOutput,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { AppError, MAX_PIPELINE_STAGES } from './domain.js';
import { demo } from './config.js';
import type { Promotion, RecordEntity } from '../shared/types.js';
const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const memory = new Map<string, any>();
const table = () => process.env.TABLE_NAME!;
const key = (pk: string, sk: string) => `${pk}|${sk}`;
export type Claim = { pk: string; sk: string; owner: string; scope: number };
export type Claims = { acquire?: Claim[]; release?: Claim[] };
export const promotionClaims = (
  pk: string,
  job: Pick<Promotion, 'id' | 'itemIds' | 'targetIndex'>,
): Claim[] =>
  job.itemIds.map((id) => ({
    pk,
    sk: `CLAIM#${id}`,
    owner: job.id,
    scope: job.targetIndex,
  }));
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
  | { pk: string; sk: string; owner: string };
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
  release?: { pk: string; owner: string; scope?: number; sk?: string },
  checks: ReadCheck[] = [],
  claims: Claims = {},
) {
  const releaseSk = release
    ? (release.sk ??
      (await ownedLockKey(release.pk, release.owner, release.scope)))
    : 'LOCK';
  if (demo) {
    if (
      release &&
      memory.get(key(release.pk, releaseSk))?.owner !== release.owner
    )
      throw new AppError(409, 'Promotion lock changed. Refresh and retry.');
    for (const claim of claims.acquire ?? []) {
      if (memory.has(key(claim.pk, claim.sk)))
        throw new AppError(
          409,
          'A selected work item is already reserved by another operation.',
        );
    }
    for (const claim of claims.release ?? []) {
      if (memory.get(key(claim.pk, claim.sk))?.owner !== claim.owner)
        throw new AppError(
          409,
          'Work item reservation changed. Refresh and retry.',
        );
    }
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
    for (const claim of claims.acquire ?? [])
      memory.set(key(claim.pk, claim.sk), structuredClone(claim));
    for (const claim of claims.release ?? [])
      memory.delete(key(claim.pk, claim.sk));
    if (release) {
      const lock = memory.get(key(release.pk, releaseSk));
      if (lock?.owner === release.owner)
        memory.delete(key(release.pk, releaseSk));
    }
    return;
  }
  try {
    await client.send(
      new TransactWriteCommand({
        TransactItems: [
          ...(claims.acquire ?? []).map((claim) => ({
            Put: {
              TableName: table(),
              Item: claim,
              ConditionExpression: 'attribute_not_exists(pk)',
            },
          })),
          ...(claims.release ?? []).map((claim) => ({
            Delete: {
              TableName: table(),
              Key: { pk: claim.pk, sk: claim.sk },
              ConditionExpression: '#owner = :owner',
              ExpressionAttributeNames: { '#owner': 'owner' },
              ExpressionAttributeValues: { ':owner': claim.owner },
            },
          })),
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
                    Key: { pk: release.pk, sk: releaseSk },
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
// Item claims last until verified completion/cancellation. Stage locks serialize
// only short merge/edit operations; review and worker execution never hold them.
// Pipeline-wide configuration changes atomically exclude all stage operations.
async function readLock(pk: string, sk: string) {
  if (demo) {
    const record = memory.get(key(pk, sk));
    return record ? { ...record, pk, sk } : undefined;
  }
  return (
    await client.send(
      new GetCommand({
        TableName: table(),
        Key: { pk, sk },
        ConsistentRead: true,
      }),
    )
  ).Item;
}
async function rawRecords(pk: string, prefix: string) {
  if (demo)
    return [...memory.entries()]
      .filter(([id]) => id.startsWith(key(pk, prefix)))
      .map(([, record]) => record);
  const result = await client.send(
    new QueryCommand({
      TableName: table(),
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': pk, ':prefix': prefix },
      ConsistentRead: true,
    }),
  );
  return result.Items ?? [];
}
// Convert both old pipeline locks and earlier stage locks into per-item claims.
// The transfer is one transaction: no interval permits duplicate promotion work.
export async function migratePromotionLocks(pk: string) {
  const legacy = await readLock(pk, 'LOCK');
  const candidates = [
    ...(legacy ? [legacy] : []),
    ...(await rawRecords(pk, 'LOCK#')),
  ];
  for (const record of candidates) {
    if (!record.owner) continue;
    const job = await get<Promotion>(pk, `PROMO#${record.owner}`);
    // Short merge/edit locks use a separate operation UUID, not a promotion ID.
    if (
      !job ||
      job.status === 'completed' ||
      job.error === 'Canceled by administrator.' ||
      !job.itemIds?.length ||
      !Number.isInteger(job.targetIndex) ||
      job.targetIndex < 0 ||
      job.targetIndex >= MAX_PIPELINE_STAGES
    )
      continue;
    await writeAll(
      [],
      { pk, sk: record.sk, owner: record.owner },
      [{ pk, sk: `PROMO#${job.id}`, expected: job.version }],
      { acquire: promotionClaims(pk, job) },
    );
  }
}
export async function promotionOwner(pk: string, job: Promotion) {
  const claims = await Promise.all(
    promotionClaims(pk, job).map((claim) => readLock(pk, claim.sk)),
  );
  if (claims.length && claims.every((claim) => claim?.owner === job.id))
    return job.id;
  const conflicting = claims.find(
    (claim) => claim?.owner && claim.owner !== job.id,
  );
  if (conflicting) return conflicting.owner as string;
  // Read compatibility for a promotion that has not been migrated yet.
  const legacy =
    (await readLock(pk, 'LOCK')) ??
    (await readLock(pk, `LOCK#${job.targetIndex}`));
  return legacy?.owner as string | undefined;
}
export async function itemClaimOwner(
  pk: string,
  itemId: string,
  scope: number,
) {
  const claim = await readLock(pk, `CLAIM#${itemId}`);
  if (claim?.owner) return claim.owner as string;
  const operation =
    (await readLock(pk, 'LOCK')) ?? (await readLock(pk, `LOCK#${scope}`));
  return operation?.owner as string | undefined;
}
export async function lock(pk: string, owner: string, scope?: number) {
  if (scope !== undefined) {
    if (!Number.isInteger(scope) || scope < 0 || scope >= MAX_PIPELINE_STAGES)
      throw new AppError(400, 'Invalid promotion stage.');
    await migratePromotionLocks(pk);
  }
  const sk = scope === undefined ? 'LOCK' : `LOCK#${scope}`;
  const excluded =
    scope === undefined
      ? Array.from(
          { length: MAX_PIPELINE_STAGES },
          (_, stage) => `LOCK#${stage}`,
        )
      : ['LOCK'];
  if (demo) {
    if ([sk, ...excluded].some((candidate) => memory.has(key(pk, candidate))))
      throw new AppError(
        409,
        'Another merge, edit or pipeline configuration change is in progress. Retry when it finishes.',
      );
    if (
      scope === undefined &&
      [...memory.keys()].some((id) => id.startsWith(key(pk, 'CLAIM#')))
    )
      throw new AppError(
        409,
        'Complete or cancel active promotions before changing pipeline configuration.',
      );
    memory.set(key(pk, sk), { pk, sk, owner });
    return;
  }
  try {
    await client.send(
      new TransactWriteCommand({
        TransactItems: [
          ...excluded.map((candidate) => ({
            ConditionCheck: {
              TableName: table(),
              Key: { pk, sk: candidate },
              ConditionExpression: 'attribute_not_exists(pk)',
            },
          })),
          {
            Put: {
              TableName: table(),
              Item: { pk, sk, owner },
              ConditionExpression: 'attribute_not_exists(pk)',
            },
          },
        ],
      }),
    );
  } catch (e: any) {
    if (e.name === 'TransactionCanceledException')
      throw new AppError(
        409,
        'Another merge, edit or pipeline configuration change is in progress. Retry when it finishes.',
      );
    throw e;
  }
  if (scope === undefined) {
    try {
      if ((await rawRecords(pk, 'CLAIM#')).length)
        throw new AppError(
          409,
          'Complete or cancel active promotions before changing pipeline configuration.',
        );
    } catch (error) {
      await rawUnlock(pk, owner, 'LOCK');
      throw error;
    }
  }
}
async function rawUnlock(pk: string, owner: string, sk: string) {
  if (demo) {
    if (memory.get(key(pk, sk))?.owner === owner) memory.delete(key(pk, sk));
    return;
  }
  try {
    await client.send(
      new DeleteCommand({
        TableName: table(),
        Key: { pk, sk },
        ConditionExpression: '#owner = :owner',
        ExpressionAttributeNames: { '#owner': 'owner' },
        ExpressionAttributeValues: { ':owner': owner },
      }),
    );
  } catch (e: any) {
    if (e.name !== 'ConditionalCheckFailedException') throw e;
  }
}
export async function ownedLockKey(pk: string, owner: string, scope?: number) {
  if (scope === undefined) return 'LOCK';
  // Completion of an older promotion also works before its first migration.
  if ((await readLock(pk, 'LOCK'))?.owner === owner) {
    const job = await get<Promotion>(pk, `PROMO#${owner}`);
    if (job?.targetIndex === scope) return 'LOCK';
  }
  return `LOCK#${scope}`;
}
export async function unlock(pk: string, owner: string, scope?: number) {
  await rawUnlock(pk, owner, await ownedLockKey(pk, owner, scope));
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

export async function lockOwner(
  pk: string,
  scope?: number,
): Promise<string | undefined> {
  const legacy = await readLock(pk, 'LOCK');
  if (scope === undefined) {
    return (
      legacy?.owner ??
      (await rawRecords(pk, 'LOCK#'))[0]?.owner ??
      (await rawRecords(pk, 'CLAIM#'))[0]?.owner
    );
  }
  const scoped = await readLock(pk, `LOCK#${scope}`);
  if (scoped?.owner) return scoped.owner;
  if (legacy?.owner) {
    const job = await get<Promotion>(pk, `PROMO#${legacy.owner}`);
    if (job?.targetIndex === scope) return legacy.owner;
  }
  return (await rawRecords(pk, 'CLAIM#')).find((claim) => claim.scope === scope)
    ?.owner;
}

export async function releaseClaim(claim: Claim) {
  await rawUnlock(claim.pk, claim.owner, claim.sk);
}
