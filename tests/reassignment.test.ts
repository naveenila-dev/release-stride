import { beforeEach, expect, it, vi } from 'vitest';
import type {
  Activity,
  Board,
  ConflictRequest,
  Pipeline,
  Promotion,
  RegisteredUser,
  WorkItem,
} from '../src/shared/types.js';
const hooks = vi.hoisted(() => ({ beforeCommit: vi.fn() }));
vi.mock('../src/server/store.js', async (original) => {
  const store = await original<typeof import('../src/server/store.js')>();
  return {
    ...store,
    writeAll: async (...args: Parameters<typeof store.writeAll>) => {
      await hooks.beforeCommit();
      return store.writeAll(...args);
    },
  };
});
import { api } from '../src/server/api.js';
import {
  get,
  list,
  lock,
  lockOwner,
  save,
  unlock,
  promotionClaims,
  writeAll,
} from '../src/server/store.js';
const origin = 'http://localhost:5173',
  pk = 'P#demo';
async function call(
  path: string,
  data?: unknown,
  role = 'admin',
  requestOrigin = origin,
) {
  return api(
    new Request(origin + '/api' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        origin: requestOrigin,
        'content-type': 'application/json',
        cookie: `demo-role=${role}`,
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
  );
}
const current = () => get<WorkItem>(pk, 'ITEM#demo-0') as Promise<WorkItem>;
const pipeline = () =>
  get<Pipeline>('ORG', 'PIPELINE#demo') as Promise<Pipeline>;
const job = () =>
  get<Promotion>(pk, 'PROMO#demo-conflict') as Promise<Promotion>;
const request = () =>
  get<ConflictRequest>(pk, 'REQUEST#demo-request') as Promise<ConflictRequest>;
const transfer = (
  data: unknown = {
    ownerEmail: 'admin@example.com',
    reason: 'Cover work while owner is away',
    version: 1,
  },
  role = 'admin',
) => call('/pipelines/demo/items/demo-0/owner', data, role);
async function updatePipeline(patch: Partial<Pipeline>) {
  const saved = await pipeline();
  await save(
    'ORG',
    'PIPELINE#demo',
    { ...saved, ...patch, version: saved.version + 1 },
    saved.version,
  );
}
beforeEach(async () => {
  hooks.beforeCommit.mockReset();
  await call('/demo-scenario', { scenario: 'conflict' });
  await call('/me');
});

it('atomically transfers ownership and open conflict requests while retaining Git progress and the promotion lock', async () => {
  const before = await current(),
    oldJob = await job(),
    oldRequest = await request();
  const resolved = {
    ...oldRequest,
    id: 'resolved',
    status: 'resolved' as const,
  };
  await save(pk, 'REQUEST#resolved', resolved);
  const response = await transfer();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, simulated: true });
  expect(await current()).toEqual({
    ...before,
    ownerEmail: 'admin@example.com',
    ownerId: 'demo-admin',
    version: 2,
  });
  expect(await request()).toEqual({
    ...oldRequest,
    assigneeEmail: 'admin@example.com',
    assigneeId: 'demo-admin',
    version: 2,
  });
  expect(await get(pk, 'REQUEST#resolved')).toEqual(resolved);
  expect(await job()).toEqual({ ...oldJob, version: 2 });
  expect(await lockOwner(pk)).toBe('demo-conflict');
  const events = await list<Activity>(pk, 'EVENT#');
  expect(
    events.find((event) => event.message.includes('reassigned')),
  ).toMatchObject({
    actor: 'admin@example.com',
    message: expect.stringContaining('Cover work while owner is away'),
  });
  expect(
    (
      await call(
        '/pipelines/demo/promotions/demo-conflict/submit-resolution',
        {},
        'developer',
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await call(
        '/pipelines/demo/promotions/demo-conflict/submit-resolution',
        {},
      )
    ).status,
  ).toBe(200);
  expect(
    (await call('/pipelines/demo/promotions/demo-conflict/complete', {}))
      .status,
  ).toBe(200);
  expect((await current()).stageIndex).toBe(1);
});

it('lets release managers reassign to invited pipeline members without changing membership or repository access', async () => {
  await updatePipeline({
    releaseManagers: ['developer@example.com'],
    members: [
      'admin@example.com',
      'developer@example.com',
      'invited@example.com',
    ],
  });
  const saved = await pipeline();
  const response = await transfer(
    {
      ownerEmail: 'INVITED@example.com',
      reason: 'Hand off pending conflict',
      version: 1,
    },
    'developer',
  );
  expect(response.status).toBe(200);
  expect(await current()).toMatchObject({
    ownerEmail: 'invited@example.com',
    ownerId: 'invited:invited@example.com',
  });
  expect(await request()).toMatchObject({
    assigneeEmail: 'invited@example.com',
    assigneeId: 'invited:invited@example.com',
  });
  expect(await pipeline()).toEqual(saved);
  expect(await get('ORG', 'USER#invited@example.com')).toBeUndefined();
});

it('reassigns unlocked development work and releases only its own temporary lock', async () => {
  await call('/demo-scenario', { scenario: 'overview' });
  const board: Board = await (await call('/pipelines/demo')).json();
  const item = board.items.find((item) => item.status === 'in_progress')!;
  const response = await call(`/pipelines/demo/items/${item.id}/owner`, {
    ownerEmail: 'admin@example.com',
    reason: 'Owner is leaving the team',
    version: item.version,
  });
  expect(response.status).toBe(200);
  expect(await get(pk, `ITEM#${item.id}`)).toMatchObject({
    ownerEmail: 'admin@example.com',
    branch: item.branch,
    status: item.status,
    stageIndex: item.stageIndex,
  });
  expect(await lockOwner(pk)).toBeUndefined();
});

it('rejects developers, cross-origin requests, invalid input, and missing items without changes', async () => {
  const before = await current();
  expect((await transfer(undefined, 'developer')).status).toBe(403);
  expect(
    (
      await call(
        '/pipelines/demo/items/demo-0/owner',
        { ownerEmail: 'admin@example.com', reason: 'Valid reason', version: 1 },
        'admin',
        'https://evil.example',
      )
    ).status,
  ).toBe(403);
  for (const data of [
    {},
    { ownerEmail: 'invalid', reason: 'Valid reason', version: 1 },
    { ownerEmail: 'admin@example.com', reason: ' ', version: 1 },
    { ownerEmail: 'admin@example.com', reason: 'Valid reason', version: 0 },
  ])
    expect((await transfer(data)).status).toBe(400);
  expect(
    (
      await call('/pipelines/demo/items/missing/owner', {
        ownerEmail: 'admin@example.com',
        reason: 'Valid reason',
        version: 1,
      })
    ).status,
  ).toBe(404);
  expect(await current()).toEqual(before);
});

it('rejects inactive pipelines, disabled or nonmember owners, the current owner, and stale versions', async () => {
  const before = await current();
  expect(
    (
      await transfer({
        ownerEmail: 'outsider@example.com',
        reason: 'Valid reason',
        version: 1,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await transfer({
        ownerEmail: before.ownerEmail,
        reason: 'Valid reason',
        version: 1,
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await transfer({
        ownerEmail: 'admin@example.com',
        reason: 'Valid reason',
        version: 2,
      })
    ).status,
  ).toBe(409);
  await updatePipeline({
    members: [...(await pipeline()).members, 'disabled@example.com'],
  });
  await save('ORG', 'USER#disabled@example.com', {
    id: 'disabled',
    email: 'disabled@example.com',
    name: 'Disabled',
    role: 'developer',
    disabled: true,
    version: 1,
  });
  expect(
    (
      await transfer({
        ownerEmail: 'disabled@example.com',
        reason: 'Valid reason',
        version: 1,
      })
    ).status,
  ).toBe(409);
  await updatePipeline({ active: false });
  expect((await transfer()).status).toBe(409);
  expect(await current()).toEqual(before);
  expect(await request()).toMatchObject({
    assigneeEmail: before.ownerEmail,
    version: 1,
  });
});

it.each([
  { status: 'creating' as const },
  { status: 'discarded' as const },
  { stageIndex: 3 },
])('retains ownership for work that is not eligible: %j', async (patch) => {
  const before = await current();
  await save(pk, `ITEM#${before.id}`, { ...before, ...patch }, 1);
  expect((await transfer()).status).toBe(409);
  expect(await current()).toMatchObject({
    ownerEmail: before.ownerEmail,
    version: 1,
  });
});

it.each(['queued', 'running', 'failed'] as const)(
  'blocks reassignment while the worker is %s and retains its lock',
  async (status) => {
    const before = await job();
    await save(pk, `PROMO#${before.id}`, { ...before, status }, before.version);
    expect((await transfer()).status).toBe(409);
    expect(await lockOwner(pk)).toBe(before.id);
    expect(await current()).toMatchObject({
      ownerEmail: 'developer@example.com',
      version: 1,
    });
  },
);

it('accepts an awaiting-review promotion without merging it or releasing its lock', async () => {
  const saved = await job();
  await save(
    pk,
    `PROMO#${saved.id}`,
    { ...saved, status: 'awaiting_merge' },
    saved.version,
  );
  expect((await transfer()).status).toBe(200);
  expect(await job()).toMatchObject({ status: 'awaiting_merge', version: 2 });
  expect(await lockOwner(pk)).toBe(saved.id);
});

it('blocks orphaned operations and inconsistent conflict requests', async () => {
  await unlock(pk, 'demo-conflict');
  await lock(pk, 'unknown-operation');
  expect((await transfer()).status).toBe(409);
  await unlock(pk, 'unknown-operation');
  expect((await transfer()).status).toBe(409);
  expect(await lockOwner(pk)).toBeUndefined();
  expect((await request()).assigneeEmail).toBe('developer@example.com');
});

it.each(['membership', 'account', 'item', 'request', 'job', 'lock'] as const)(
  'rejects a concurrent %s change without partially transferring ownership',
  async (change) => {
    const before = await current(),
      oldRequest = await request();
    hooks.beforeCommit.mockImplementationOnce(async () => {
      if (change === 'membership')
        await updatePipeline({ members: ['developer@example.com'] });
      if (change === 'account') {
        const target = (await get<RegisteredUser>(
          'ORG',
          'USER#admin@example.com',
        ))!;
        await save(
          'ORG',
          `USER#${target.email}`,
          { ...target, disabled: true, version: target.version + 1 },
          target.version,
        );
      }
      if (change === 'item')
        await save(
          pk,
          `ITEM#${before.id}`,
          { ...before, title: 'Concurrent edit', version: 2 },
          1,
        );
      if (change === 'request')
        await save(
          pk,
          `REQUEST#${oldRequest.id}`,
          { ...oldRequest, status: 'resolved', version: 2 },
          1,
        );
      if (change === 'job') {
        const saved = await job();
        await save(
          pk,
          `PROMO#${saved.id}`,
          { ...saved, status: 'awaiting_merge', version: 2 },
          1,
        );
      }
      if (change === 'lock') {
        const claims = promotionClaims(pk, await job());
        await writeAll([], undefined, [], { release: claims });
        await writeAll([], undefined, [], {
          acquire: claims.map((claim) => ({ ...claim, owner: 'replacement' })),
        });
      }
    });
    expect((await transfer()).status).toBe(409);
    expect(await current()).toMatchObject({
      ownerEmail: before.ownerEmail,
      ownerId: before.ownerId,
    });
    expect(await request()).toMatchObject({
      assigneeEmail: oldRequest.assigneeEmail,
    });
    expect(
      (await list<Activity>(pk, 'EVENT#')).some((event) =>
        event.message.includes('reassigned'),
      ),
    ).toBe(false);
    expect(await lockOwner(pk)).toBe(
      change === 'lock' ? 'replacement' : 'demo-conflict',
    );
  },
);

it('cannot restore stale promotion state after ownership changed', async () => {
  const stale = await job();
  expect((await transfer()).status).toBe(200);
  await expect(
    save(
      pk,
      `PROMO#${stale.id}`,
      { ...stale, status: 'awaiting_merge', version: 2 },
      stale.version,
    ),
  ).rejects.toMatchObject({ status: 409 });
});

it('protects the absent-account check if an invited owner signs in during transfer', async () => {
  await updatePipeline({
    members: [...(await pipeline()).members, 'invited@example.com'],
  });
  hooks.beforeCommit.mockImplementationOnce(async () => {
    await save('ORG', 'USER#invited@example.com', {
      id: 'new-sign-in',
      email: 'invited@example.com',
      name: 'New member',
      role: 'developer',
      version: 1,
    });
  });
  const input = {
    ownerEmail: 'invited@example.com',
    reason: 'Handoff to invited member',
    version: 1,
  };
  expect((await transfer(input)).status).toBe(409);
  expect((await current()).ownerEmail).toBe('developer@example.com');
  expect((await transfer(input)).status).toBe(200);
  expect((await current()).ownerId).toBe('new-sign-in');
});

it('allows offboarding a disabled owner and rejects oversized transfers atomically', async () => {
  const oldOwner = (await get<RegisteredUser>(
    'ORG',
    'USER#developer@example.com',
  ))!;
  await save(
    'ORG',
    `USER#${oldOwner.email}`,
    { ...oldOwner, disabled: true, version: 2 },
    1,
  );
  const savedRequest = await request();
  for (let index = 0; index < 96; index++)
    await save(pk, `REQUEST#extra-${index}`, {
      ...savedRequest,
      id: `extra-${index}`,
    });
  const response = await transfer();
  expect(response.status).toBe(409);
  expect((await response.json()).error).toContain('atomically');
  expect((await current()).ownerEmail).toBe('developer@example.com');
  await call('/demo-scenario', { scenario: 'conflict' });
  const enabled = (await get<RegisteredUser>(
    'ORG',
    'USER#developer@example.com',
  ))!;
  await save(
    'ORG',
    `USER#${enabled.email}`,
    { ...enabled, disabled: true, version: 2 },
    1,
  );
  expect((await transfer()).status).toBe(200);
});

it('allows only one of two simultaneous ownership transfers', async () => {
  await updatePipeline({
    members: [...(await pipeline()).members, 'other@example.com'],
  });
  const results = await Promise.all([
    transfer(),
    transfer({
      ownerEmail: 'other@example.com',
      reason: 'Alternate owner handoff',
      version: 1,
    }),
  ]);
  expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
  expect((await current()).ownerEmail).toBe((await request()).assigneeEmail);
});
