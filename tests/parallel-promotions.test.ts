import { expect, it } from 'vitest';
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
import type { Promotion, WorkItem } from '../src/shared/types.js';

async function call(path: string, body?: unknown) {
  const response = await api(
    new Request(`http://localhost:5173/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
        cookie: 'demo-role=admin',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  return { status: response.status, data: await response.json() };
}

it.each([undefined, 3])(
  'keeps a legacy production promotion (%s) open while unrelated work advances',
  async (legacyScope) => {
    const { data: pipeline } = await call('/pipelines', {
      name: 'Parallel releases',
      repository: 'example/parallel',
      installationId: 1,
      members: ['developer@example.com'],
      stages: ['dev', 'qa', 'stage', 'main'].map((branch) => ({
        branch,
        name: branch,
      })),
    });
    const prefix = `/pipelines/${pipeline.id}`,
      pk = `P#${pipeline.id}`;
    const { data: first } = await call(`${prefix}/items`, {
      key: 'FIRST',
      title: 'First release',
      type: 'task',
    });
    const { data: second } = await call(`${prefix}/items`, {
      key: 'SECOND',
      title: 'Independent release',
      type: 'task',
    });
    // Reproduce an installation upgraded with a pending production promotion.
    const saved = (await get<WorkItem>(pk, `ITEM#${first.id}`))!;
    await save(
      pk,
      `ITEM#${first.id}`,
      {
        ...saved,
        stageIndex: 2,
        status: 'ready',
        commitSha: 'a'.repeat(40),
        version: saved.version + 1,
      },
      saved.version,
    );
    const production: Promotion = {
      id: 'legacy-production',
      pipelineId: pipeline.id,
      targetIndex: 3,
      itemIds: [first.id],
      status: 'awaiting_merge',
      branch: 'promotion/legacy-production',
      prNumber: 100,
      requestedBy: 'admin@example.com',
      createdAt: '',
      version: 1,
    };
    await save(pk, `PROMO#${production.id}`, production);
    await lock(pk, production.id, legacyScope);

    expect(
      (
        await call(`${prefix}/advance`, {
          itemIds: [second.id],
          sourceIndex: -1,
        })
      ).status,
    ).toBe(200);
    expect(await lockOwner(pk, 3)).toBe(production.id);
    const uat = (await list<Promotion>(pk, 'PROMO#')).find(
      (job) => job.targetIndex === 1,
    )!;
    expect(await lockOwner(pk, 1)).toBe(uat.id);
    expect(
      (await call(`${prefix}/worker-recovery?promotionId=${uat.id}`)).data,
    ).toMatchObject({
      lockOwner: uat.id,
      promotion: { id: uat.id },
      canCancel: true,
    });
    expect(
      (await call(`${prefix}/worker-recovery?promotionId=${production.id}`))
        .data,
    ).toMatchObject({
      lockOwner: production.id,
      promotion: { id: production.id },
      canCancel: true,
    });
    expect(
      (await call(`${prefix}/worker-recovery?promotionId=missing`)).status,
    ).toBe(404);

    expect(
      (
        await call(`${prefix}/advance`, {
          itemIds: [second.id],
          sourceIndex: 0,
        })
      ).status,
    ).toBe(200);
    expect(await lockOwner(pk, 1)).toBeUndefined();
    const staging = (await list<Promotion>(pk, 'PROMO#')).find(
      (job) => job.targetIndex === 2,
    )!;
    expect(await lockOwner(pk, 2)).toBe(staging.id);
    // Completing a later-stage PR cannot release another stage's lock.
    expect(
      (await call(`${prefix}/advance`, { itemIds: [first.id], sourceIndex: 2 }))
        .status,
    ).toBe(200);
    expect(await lockOwner(pk, 3)).toBeUndefined();
    expect(await lockOwner(pk, 2)).toBe(staging.id);
    // Cancel only the selected stage; retain the ready card for a future attempt.
    expect(
      (await call(`${prefix}/promotions/${staging.id}/cancel`, {})).status,
    ).toBe(200);
    expect(await lockOwner(pk, 2)).toBeUndefined();
    expect(await get<WorkItem>(pk, `ITEM#${second.id}`)).toMatchObject({
      stageIndex: 1,
      status: 'ready',
    });
  },
);

it('serializes competing promotions into one stage while allowing other stages and preserving ownership', async () => {
  const pk = 'P#parallel-locks';
  const competing = await Promise.allSettled([
    lock(pk, 'one', 1),
    lock(pk, 'two', 1),
  ]);
  expect(
    competing.filter((result) => result.status === 'fulfilled'),
  ).toHaveLength(1);
  const winner = (await lockOwner(pk, 1))!;
  await expect(lock(pk, 'three', 2)).resolves.toBeUndefined();
  await expect(lock(pk, 'configuration')).rejects.toMatchObject({
    status: 409,
  });
  await unlock(pk, 'wrong-owner', 1);
  await expect(
    writeAll([], { pk, owner: 'wrong-owner', scope: 1 }),
  ).rejects.toMatchObject({ status: 409 });
  expect(await lockOwner(pk, 1)).toBe(winner);
  await writeAll([], { pk, owner: winner, scope: 1 });
  expect(await lockOwner(pk, 2)).toBe('three');
  await unlock(pk, 'three', 2);
  await lock(pk, 'configuration');
  await expect(lock(pk, 'four', 0)).rejects.toMatchObject({ status: 409 });
  await unlock(pk, 'configuration');
  await expect(lock(pk, 'four', 0)).resolves.toBeUndefined();
});

it('does not migrate unidentified legacy operations or release an unverified worker lock', async () => {
  const pk = 'P#unknown-legacy';
  await lock(pk, 'unknown-operation');
  await expect(lock(pk, 'independent', 1)).rejects.toMatchObject({
    status: 409,
  });
  expect(await lockOwner(pk)).toBe('unknown-operation');
});

it('allows A and B to prepare UAT to Staging PRs together and merges B without selecting or releasing A', async () => {
  const { data: pipeline } = await call('/pipelines', {
    name: 'Same destination',
    repository: 'example/same-stage',
    installationId: 1,
    members: ['developer@example.com'],
    stages: ['dev', 'qa', 'stage', 'main'].map((branch) => ({
      branch,
      name: branch,
    })),
  });
  const prefix = `/pipelines/${pipeline.id}`,
    pk = `P#${pipeline.id}`;
  const createReady = async (key: string) => {
    const { data: created } = await call(`${prefix}/items`, {
      key,
      title: `Work ${key}`,
      type: 'task',
    });
    const saved = (await get<WorkItem>(pk, `ITEM#${created.id}`))!;
    await save(
      pk,
      `ITEM#${saved.id}`,
      {
        ...saved,
        stageIndex: 1,
        status: 'ready',
        commitSha: saved.id.replaceAll('-', '').padEnd(40, '0'),
        version: saved.version + 1,
      },
      saved.version,
    );
    return saved.id;
  };
  const a = await createReady('AA'),
    b = await createReady('BB');
  const first = await call(`${prefix}/promotions`, {
    itemIds: [a],
    targetIndex: 2,
  });
  const second = await call(`${prefix}/promotions`, {
    itemIds: [b],
    targetIndex: 2,
  });
  expect([first.status, second.status]).toEqual([202, 202]);
  const jobs = await list<Promotion>(pk, 'PROMO#');
  expect(
    jobs.filter(
      (job) => job.targetIndex === 2 && job.status === 'awaiting_merge',
    ),
  ).toHaveLength(2);
  expect(
    (await call(`${prefix}/promotions`, { itemIds: [a], targetIndex: 2 }))
      .status,
  ).toBe(409);
  // A selection spanning independently reviewed PRs cannot merge a partial group.
  expect(
    (await call(`${prefix}/advance`, { itemIds: [a, b], sourceIndex: 1 }))
      .status,
  ).toBe(409);
  expect(
    (await call(`${prefix}/advance`, { itemIds: [b], sourceIndex: 1 })).status,
  ).toBe(200);
  expect(await get<WorkItem>(pk, `ITEM#${b}`)).toMatchObject({
    stageIndex: 2,
    status: 'ready',
  });
  expect(await get<WorkItem>(pk, `ITEM#${a}`)).toMatchObject({
    stageIndex: 1,
    status: 'ready',
  });
  expect(await get<Promotion>(pk, `PROMO#${first.data.id}`)).toMatchObject({
    status: 'awaiting_merge',
  });
  const recovery = await call(
    `${prefix}/worker-recovery?promotionId=${first.data.id}`,
  );
  expect(recovery.data).toMatchObject({
    lockOwner: first.data.id,
    canCancel: true,
  });
  expect(
    (await call(`${prefix}/promotions/${first.data.id}/cancel`, {})).status,
  ).toBe(200);
  const production = (await list<Promotion>(pk, 'PROMO#')).find(
    (job) => job.targetIndex === 3,
  )!;
  expect(
    (await call(`${prefix}/worker-recovery?promotionId=${production.id}`)).data,
  ).toMatchObject({ lockOwner: production.id, canCancel: true });
});

it('admits only one of two concurrent preparations reserving the same work item', async () => {
  const { data: pipeline } = await call('/pipelines', {
    name: 'Duplicate preparation',
    repository: 'example/duplicate-preparation',
    installationId: 1,
    members: ['developer@example.com'],
    stages: ['dev', 'main'].map((branch) => ({ branch, name: branch })),
  });
  const prefix = `/pipelines/${pipeline.id}`,
    pk = `P#${pipeline.id}`;
  const { data: created } = await call(`${prefix}/items`, {
    key: 'DUP',
    title: 'Duplicate attempt',
    type: 'task',
  });
  const saved = (await get<WorkItem>(pk, `ITEM#${created.id}`))!;
  await save(
    pk,
    `ITEM#${saved.id}`,
    {
      ...saved,
      status: 'ready',
      commitSha: 'a'.repeat(40),
      version: saved.version + 1,
    },
    saved.version,
  );
  const results = await Promise.all([
    call(`${prefix}/promotions`, { itemIds: [saved.id], targetIndex: 1 }),
    call(`${prefix}/promotions`, { itemIds: [saved.id], targetIndex: 1 }),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([202, 409]);
  expect(await list<Promotion>(pk, 'PROMO#')).toHaveLength(1);
});

it('keeps unrelated PR preparation available when another same-stage promotion has failed or awaits conflict resolution', async () => {
  const { data: pipeline } = await call('/pipelines', {
    name: 'Blocked work isolation',
    repository: 'example/isolation',
    installationId: 1,
    members: ['developer@example.com'],
    stages: ['dev', 'qa', 'stage'].map((branch) => ({ branch, name: branch })),
  });
  const prefix = `/pipelines/${pipeline.id}`,
    pk = `P#${pipeline.id}`;
  const prepare = async (key: string) => {
    const { data: created } = await call(`${prefix}/items`, {
      key,
      title: `Work ${key}`,
      type: 'task',
    });
    const saved = (await get<WorkItem>(pk, `ITEM#${created.id}`))!;
    await save(
      pk,
      `ITEM#${saved.id}`,
      {
        ...saved,
        stageIndex: 1,
        status: 'ready',
        commitSha: saved.id.padEnd(40, '0'),
        version: saved.version + 1,
      },
      saved.version,
    );
    return call(`${prefix}/promotions`, {
      itemIds: [saved.id],
      targetIndex: 2,
    });
  };
  const first = await prepare('BLOCKED');
  for (const status of ['queued', 'running', 'conflict', 'failed'] as const) {
    const old = (await get<Promotion>(pk, `PROMO#${first.data.id}`))!;
    await save(
      pk,
      `PROMO#${old.id}`,
      { ...old, status, version: old.version + 1 },
      old.version,
    );
    expect((await prepare(`OTHER-${status}`)).status).toBe(202);
  }
});
