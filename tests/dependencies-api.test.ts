import { expect, it } from 'vitest';
import { api } from '../src/server/api.js';
import { get, list, lock, save, unlock } from '../src/server/store.js';
import type { Board, Promotion, WorkItem } from '../src/shared/types.js';

async function call(
  path: string,
  data?: unknown,
  role = 'admin',
  origin = 'http://localhost:5173',
) {
  const response = await api(
    new Request(`http://localhost:5173/api${path}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
        cookie: `demo-role=${role}`,
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
  );
  return { status: response.status, data: await response.json() };
}
async function setup() {
  const { data: pipeline } = await call('/pipelines', {
    name: 'Dependency test',
    repository: 'example/dependencies',
    installationId: 1,
    members: ['developer@example.com'],
    stages: [
      { name: 'Dev', branch: 'dev' },
      { name: 'QA', branch: 'qa' },
      { name: 'Prod', branch: 'main' },
    ],
  });
  const prefix = `/pipelines/${pipeline.id}`,
    pk = `P#${pipeline.id}`;
  const create = async (
    key: string,
    dependencyIds: string[] = [],
    role = 'developer',
  ) =>
    call(
      `${prefix}/items`,
      { key, title: `Work ${key}`, type: 'task', dependencyIds },
      role,
    );
  const edit = (item: WorkItem, dependencyIds: string[], role = 'developer') =>
    call(
      `${prefix}/items/${item.id}/dependencies`,
      { version: item.version, dependencyIds },
      role,
    );
  const current = (id: string) =>
    get<WorkItem>(pk, `ITEM#${id}`) as Promise<WorkItem>;
  return { prefix, pk, create, edit, current };
}

it('saves declared prerequisites and rejects invalid references without creating a work item', async () => {
  const f = await setup(),
    a = (await f.create('DEP-A')).data;
  const b = await f.create('DEP-B', [a.id]);
  expect(b.status).toBe(201);
  expect((await f.current(b.data.id)).dependencyIds).toEqual([a.id]);
  const count = (await list<WorkItem>(f.pk, 'ITEM#')).length;
  expect((await f.create('DEP-C', ['missing'])).status).toBe(409);
  expect((await f.create('DEP-C', [a.id, a.id])).status).toBe(400);
  const other = await setup(),
    foreign = (await other.create('OTHER-A')).data;
  expect((await f.create('DEP-C', [foreign.id])).status).toBe(409);
  expect((await list<WorkItem>(f.pk, 'ITEM#')).length).toBe(count);
});

it('serializes edits, rejects cycles and stale versions, and respects ownership', async () => {
  const f = await setup(),
    a = (await f.create('EDIT-A')).data,
    b = (await f.create('EDIT-B')).data;
  // Creation returns the original version; use the saved version for optimistic edits.
  const savedA = await f.current(a.id),
    savedB = await f.current(b.id);
  const results = await Promise.all([
    f.edit(savedA, [b.id]),
    f.edit(savedB, [a.id]),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  const freshA = await f.current(a.id),
    freshB = await f.current(b.id);
  expect((await f.edit(freshA, [a.id])).data.error).toContain('cycle');
  const changed = freshA.version > savedA.version ? savedA : savedB;
  expect((await f.edit(changed, [])).status).toBe(409);
  const adminItem = (await f.create('ADMIN-A', [], 'admin')).data;
  expect((await f.edit(await f.current(adminItem.id), [a.id])).status).toBe(
    403,
  );
  expect((await f.edit(freshB, [], 'admin')).status).toBe(200);
  expect(
    (
      await call(
        `${f.prefix}/items/${a.id}/dependencies`,
        { version: freshA.version, dependencyIds: [] },
        'developer',
        'https://evil.example',
      )
    ).status,
  ).toBe(403);
});

it('blocks development sync and advance until prerequisites are merged or included', async () => {
  const f = await setup(),
    a = (await f.create('ORDER-A')).data,
    b = (await f.create('ORDER-B', [a.id])).data;
  expect(
    (
      await call(
        `${f.prefix}/items/${b.id}/sync`,
        { prNumber: 10 },
        'developer',
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await call(
        `${f.prefix}/advance`,
        { itemIds: [b.id], sourceIndex: -1 },
        'developer',
      )
    ).status,
  ).toBe(409);
  expect((await f.current(b.id)).status).toBe('in_progress');
  expect(
    (
      await call(
        `${f.prefix}/advance`,
        { itemIds: [b.id, a.id], sourceIndex: -1 },
        'developer',
      )
    ).status,
  ).toBe(200);
  const board: Board = (await call(f.prefix)).data;
  expect(board.items.every((item) => item.status === 'ready')).toBe(true);
  expect(board.promotions[0].itemIds).toEqual([a.id, b.id]);
  expect((await f.edit(await f.current(b.id), [])).status).toBe(409);
  const job = board.promotions[0];
  expect(
    (await call(`${f.prefix}/promotions/${job.id}/complete`, {})).status,
  ).toBe(200);
  expect((await f.current(b.id)).stageIndex).toBe(1);
  // Shared commit grouping still requires A and B to travel together.
  expect(
    (await call(`${f.prefix}/promotions`, { itemIds: [b.id], targetIndex: 2 }))
      .status,
  ).toBe(409);
});

it('enforces destination prerequisites for direct queue and complete routes, retaining locks on blocked completion', async () => {
  const f = await setup(),
    a = (await f.create('QUEUE-A')).data,
    b = (await f.create('QUEUE-B', [a.id])).data;
  for (const [item, sha] of [
    [a, 'a'.repeat(40)],
    [b, 'b'.repeat(40)],
  ] as const) {
    const current = await f.current(item.id);
    await save(
      f.pk,
      `ITEM#${item.id}`,
      {
        ...current,
        status: 'ready',
        commitSha: sha,
        version: current.version + 1,
      },
      current.version,
    );
  }
  expect(
    (await call(`${f.prefix}/promotions`, { itemIds: [b.id], targetIndex: 1 }))
      .status,
  ).toBe(409);
  expect((await list<Promotion>(f.pk, 'PROMO#')).length).toBe(0);
  const queued = await call(`${f.prefix}/promotions`, {
    itemIds: [b.id, a.id],
    targetIndex: 1,
  });
  expect(queued.status).toBe(202);
  expect(queued.data.itemIds).toEqual([a.id, b.id]);
  // Simulate a damaged preexisting record: completion must fail before merging.
  const current = await f.current(b.id);
  await save(
    f.pk,
    `ITEM#${b.id}`,
    { ...current, dependencyIds: ['missing'], version: current.version + 1 },
    current.version,
  );
  expect(
    (await call(`${f.prefix}/promotions/${queued.data.id}/complete`, {}))
      .status,
  ).toBe(409);
  expect((await get<Promotion>(f.pk, `PROMO#${queued.data.id}`))?.status).toBe(
    'awaiting_merge',
  );
  expect((await f.edit(await f.current(b.id), [])).status).toBe(409);
});

it('blocks edits for inactive pipelines and while a promotion holds the lock', async () => {
  const f = await setup(),
    a = (await f.create('LOCK-A')).data;
  await lock(f.pk, 'test-promotion');
  try {
    expect((await f.edit(await f.current(a.id), [])).status).toBe(409);
  } finally {
    await unlock(f.pk, 'test-promotion');
  }
  await call(`${f.prefix}/active`, { active: false });
  expect((await f.edit(await f.current(a.id), [])).status).toBe(409);
});
