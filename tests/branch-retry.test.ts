import { beforeEach, expect, it } from 'vitest';
import { api } from '../src/server/api.js';
import {
  get,
  list,
  lock,
  lockOwner,
  save,
  unlock,
  writeAll,
} from '../src/server/store.js';
import type { Activity, Pipeline, WorkItem } from '../src/shared/types.js';
const origin = 'http://localhost:5173',
  pk = 'P#demo';
const call = (
  path: string,
  data: unknown,
  role = 'admin',
  requestOrigin = origin,
) =>
  api(
    new Request(origin + '/api' + path, {
      method: 'POST',
      headers: {
        origin: requestOrigin,
        'content-type': 'application/json',
        cookie: `demo-role=${role}`,
      },
      body: JSON.stringify(data),
    }),
  );
const current = () => get<WorkItem>(pk, 'ITEM#demo-0') as Promise<WorkItem>;
const pipeline = () =>
  get<Pipeline>('ORG', 'PIPELINE#demo') as Promise<Pipeline>;
const retry = (version = 2, role = 'admin') =>
  call('/pipelines/demo/items/demo-0/retry-branch', { version }, role);
beforeEach(async () => {
  await call('/demo-scenario', { scenario: 'selective' });
  const item = await current();
  await save(
    pk,
    'ITEM#demo-0',
    {
      ...item,
      status: 'failed',
      sourcePr: undefined,
      commitSha: undefined,
      error: 'branch creation failed',
      version: 2,
    },
    item.version,
  );
});
it('recovers the same card in simulation, preserves metadata and atomically records the actor', async () => {
  const before = await current();
  const response = await retry(2, 'developer');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, simulated: true });
  expect(await current()).toEqual({
    ...before,
    branchUrl: undefined,
    status: 'in_progress',
    error: undefined,
    version: 4,
  });
  expect(await list<Activity>(pk, 'EVENT#')).toContainEqual(
    expect.objectContaining({
      actor: before.ownerEmail,
      message: expect.stringContaining('branch creation retry created'),
    }),
  );
  expect(await lockOwner(pk)).toBeUndefined();
  expect((await retry()).status).toBe(409);
});
it('denies a different pipeline member before changing the card', async () => {
  const before = await current();
  await save(
    pk,
    'ITEM#demo-0',
    { ...before, ownerEmail: 'another@example.com', version: 3 },
    2,
  );
  const saved = await current();
  expect((await retry(3, 'developer')).status).toBe(403);
  expect(await current()).toEqual(saved);
});
it('allows a pipeline release manager without organization admin privileges', async () => {
  const p = await pipeline(),
    item = await current();
  await save(
    'ORG',
    'PIPELINE#demo',
    {
      ...p,
      releaseManagers: ['developer@example.com'],
      version: p.version + 1,
    },
    p.version,
  );
  await save(
    pk,
    'ITEM#demo-0',
    { ...item, ownerEmail: 'other@example.com', version: 3 },
    2,
  );
  expect((await retry(3, 'developer')).status).toBe(200);
});
it.each(['creating', 'in_progress', 'ready', 'conflict', 'discarded'] as const)(
  'refuses %s work',
  async (status) => {
    const item = await current();
    await save(pk, 'ITEM#demo-0', { ...item, status, version: 3 }, 2);
    expect((await retry(3)).status).toBe(409);
    expect((await current()).status).toBe(status);
  },
);
it.each([
  { stageIndex: 1 },
  { sourcePr: 17 },
  { commitSha: 'merged' },
  { branch: 'main' },
])('rejects progressed or unsafe records %j', async (patch) => {
  const item = await current();
  await save(pk, 'ITEM#demo-0', { ...item, ...patch, version: 3 }, 2);
  expect((await retry(3)).status).toBe(409);
});
it('rejects inactive pipelines, stale versions, invalid input and cross-origin requests', async () => {
  expect((await retry(1)).status).toBe(409);
  expect(
    (await call('/pipelines/demo/items/demo-0/retry-branch', { version: 0 }))
      .status,
  ).toBe(400);
  expect(
    (
      await call(
        '/pipelines/demo/items/demo-0/retry-branch',
        { version: 2 },
        'admin',
        'https://other.example',
      )
    ).status,
  ).toBe(403);
  const p = await pipeline();
  await save(
    'ORG',
    'PIPELINE#demo',
    { ...p, active: false, version: p.version + 1 },
    p.version,
  );
  expect((await retry()).status).toBe(409);
});
it('permits only one concurrent retry and releases its lock', async () => {
  const responses = await Promise.all([retry(), retry()]);
  expect(responses.map((response) => response.status).sort()).toEqual([
    200, 409,
  ]);
  expect((await current()).version).toBe(4);
  expect(
    (await list<Activity>(pk, 'EVENT#')).filter((event) =>
      event.message.includes('branch creation retry'),
    ),
  ).toHaveLength(1);
  expect(await lockOwner(pk)).toBeUndefined();
});
it('retains existing operation locks and item reservations', async () => {
  await lock(pk, 'other', 0);
  expect((await retry()).status).toBe(409);
  expect(await lockOwner(pk, 0)).toBe('other');
  await unlock(pk, 'other', 0);
  await writeAll([], undefined, [], {
    acquire: [{ pk, sk: 'CLAIM#demo-0', owner: 'worker', scope: 0 }],
  });
  expect((await retry()).status).toBe(409);
  expect(await lockOwner(pk, 0)).toBe('worker');
  expect((await current()).version).toBe(2);
});

it('denies a removed pipeline member', async () => {
  const p = await pipeline();
  await save(
    'ORG',
    'PIPELINE#demo',
    { ...p, members: [], version: p.version + 1 },
    p.version,
  );
  expect((await retry(2, 'developer')).status).toBe(403);
  expect((await current()).version).toBe(2);
});
