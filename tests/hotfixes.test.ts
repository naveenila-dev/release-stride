import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import { api } from '../src/server/api.js';
import {
  get,
  list,
  lock,
  lockOwner,
  save,
  unlock,
} from '../src/server/store.js';
import { reachedStage } from '../src/shared/dependencies.js';
import type {
  Activity,
  Pipeline,
  Promotion,
  WorkItem,
} from '../src/shared/types.js';
const origin = 'http://localhost:5173';
async function call(
  path: string,
  data?: unknown,
  role = 'admin',
  requestOrigin = origin,
) {
  const response = await api(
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
  return { status: response.status, data: await response.json() };
}
let pipeline: Pipeline, prefix: string, pk: string;
const currentPipeline = () =>
  get<Pipeline>('ORG', `PIPELINE#${pipeline.id}`) as Promise<Pipeline>;
const currentItem = (id: string) =>
  get<WorkItem>(pk, `ITEM#${id}`) as Promise<WorkItem>;
const currentJob = (id: string) =>
  get<Promotion>(pk, `PROMO#${id}`) as Promise<Promotion>;
const data = () => ({
  requestId: randomUUID(),
  key: 'INCIDENT',
  title: 'Restore invoice creation',
  type: 'bug',
  ownerEmail: 'developer@example.com',
  reason: 'Production invoice requests are failing',
});
async function policy(enabled = true) {
  const p = await currentPipeline();
  return call(`${prefix}/hotfix-policy`, {
    enabled,
    version: p.version,
    reason: 'Incident route approved under team policy',
  });
}
async function create() {
  await policy();
  const response = await call(`${prefix}/hotfixes`, data());
  expect(response.status).toBe(201);
  return response.data as WorkItem;
}
async function merge(item: WorkItem) {
  return call(`${prefix}/hotfixes/${item.id}/merge`, {
    version: (await currentItem(item.id)).version,
  });
}
async function backport(item: WorkItem, targetIndex: number) {
  return call(`${prefix}/hotfixes/${item.id}/backport`, {
    version: (await currentItem(item.id)).version,
    targetIndex,
  });
}
beforeEach(async () => {
  const response = await call('/pipelines', {
    name: 'Incident pipeline',
    repository: 'example/incident',
    installationId: 1,
    members: ['developer@example.com', 'admin@example.com'],
    stages: ['dev', 'qa', 'stage', 'main'].map((branch) => ({
      name: branch,
      branch,
    })),
  });
  expect(response.status).toBe(201);
  pipeline = response.data;
  prefix = `/pipelines/${pipeline.id}`;
  pk = `P#${pipeline.id}`;
});
it('requires an explicit pipeline policy and manager approval with saved versions and history', async () => {
  expect((await call(`${prefix}/hotfixes`, data())).status).toBe(409);
  expect((await policy()).status).toBe(200);
  expect((await currentPipeline()).hotfixPolicy).toMatchObject({
    enabled: true,
    approvedBy: 'admin@example.com',
    reason: 'Incident route approved under team policy',
  });
  expect(
    (
      await call(`${prefix}/hotfix-policy`, {
        enabled: false,
        version: 1,
        reason: 'Disable under incident policy',
      })
    ).status,
  ).toBe(409);
  expect(
    (await list<Activity>(pk, 'EVENT#')).filter((event) =>
      event.message.includes('Approved hotfix route'),
    ),
  ).toHaveLength(1);
});
it('creates an idempotent production-baseline hotfix with immutable request evidence', async () => {
  await policy();
  const request = data();
  const first = await call(`${prefix}/hotfixes`, request),
    second = await call(`${prefix}/hotfixes`, request);
  expect(first.status).toBe(201);
  expect(second.data).toEqual(first.data);
  expect(first.data).toMatchObject({
    id: request.requestId,
    stageIndex: 3,
    status: 'in_progress',
    hotfix: {
      reason: request.reason,
      requestedBy: 'admin@example.com',
      policyApprovedBy: 'admin@example.com',
      baselineSha: 'a'.repeat(40),
      appliedStages: {},
    },
  });
  expect(first.data.branch).toMatch(/^work\/\d+$/);
  expect(await list<WorkItem>(pk, 'ITEM#')).toHaveLength(1);
  expect(
    (
      await call(`${prefix}/hotfixes`, {
        ...request,
        title: 'Different incident',
      })
    ).status,
  ).toBe(409);
  expect(await lockOwner(pk)).toBeUndefined();
});
it('prepares a review PR separately and records production without claiming lower-stage acceptance', async () => {
  const item = await create();
  expect(
    (
      await call(`${prefix}/hotfixes/${item.id}/prepare`, {
        version: item.version,
      })
    ).status,
  ).toBe(200);
  const prepared = await currentItem(item.id);
  expect(prepared.sourcePr).toBe(42);
  expect(prepared.hotfix!.productionSha).toBeUndefined();
  expect(
    (await call(`${prefix}/items/${item.id}/readiness`)).data.simulated,
  ).toBe(true);
  expect((await merge(item)).status).toBe(200);
  const merged = await currentItem(item.id);
  expect(merged.stageIndex).toBe(3);
  expect(merged.hotfix!.productionSha).toBe(merged.commitSha);
  expect(Object.keys(merged.hotfix!.appliedStages)).toEqual(['3']);
  expect(reachedStage(merged, 0)).toBe(false);
  expect(reachedStage(merged, 3)).toBe(true);
  expect(await list<Promotion>(pk, 'PROMO#')).toHaveLength(0);
  expect(
    (
      await call(`${prefix}/hotfixes/${item.id}/merge`, {
        version: prepared.version,
      })
    ).status,
  ).toBe(409);
  expect((await merge(item)).status).toBe(200);
  expect((await currentItem(item.id)).version).toBe(merged.version);
});
it('backports the exact production commit independently into every earlier stage without moving production backwards', async () => {
  const item = await create();
  await merge(item);
  const production = await currentItem(item.id);
  for (const targetIndex of [2, 1, 0]) {
    const queued = await backport(item, targetIndex);
    expect(queued.status).toBe(202);
    expect(queued.data).toMatchObject({
      kind: 'hotfix_backport',
      sourceSha: production.commitSha,
      targetIndex,
      itemIds: [item.id],
    });
    expect(
      (await currentItem(item.id)).hotfix!.appliedStages[String(targetIndex)],
    ).toBeUndefined();
    expect(await lockOwner(pk, targetIndex)).toBe(queued.data.id);
    const complete = await call(
      `${prefix}/promotions/${queued.data.id}/complete`,
      {},
    );
    expect(complete.status).toBe(200);
    const updated = await currentItem(item.id);
    expect(updated.stageIndex).toBe(3);
    expect(updated.commitSha).toBe(production.commitSha);
    expect(updated.hotfix!.productionSha).toBe(production.commitSha);
    expect(updated.hotfix!.appliedStages[String(targetIndex)]).toMatchObject({
      prNumber: 42,
      sha: expect.stringMatching(/^[a-f0-9]{40}$/),
    });
    expect(reachedStage(updated, targetIndex)).toBe(true);
    expect(
      (await call(`${prefix}/promotions/${queued.data.id}/complete`, {}))
        .status,
    ).toBe(200);
    expect((await currentItem(item.id)).version).toBe(updated.version);
  }
  expect(
    Object.keys((await currentItem(item.id)).hotfix!.appliedStages),
  ).toEqual(['0', '1', '2', '3']);
  expect(await list<Promotion>(pk, 'PROMO#')).toHaveLength(3);
  expect((await backport(item, 0)).status).toBe(409);
});
it('blocks normal promotion routes and premature or invalid backports', async () => {
  const item = await create();
  expect((await backport(item, 0)).status).toBe(409);
  expect(
    (await call(`${prefix}/advance`, { itemIds: [item.id], sourceIndex: -1 }))
      .status,
  ).toBe(409);
  await merge(item);
  expect(
    (await call(`${prefix}/advance`, { itemIds: [item.id], sourceIndex: 2 }))
      .status,
  ).toBe(409);
  expect(
    (await call(`${prefix}/promotions`, { itemIds: [item.id], targetIndex: 3 }))
      .status,
  ).toBe(409);
  for (const target of [-1, 3, 99])
    expect((await backport(item, target)).status).toBe(409);
  expect(
    (
      await call(`${prefix}/hotfixes/${item.id}/backport`, {
        version: (await currentItem(item.id)).version,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await call(`${prefix}/hotfixes/${item.id}/discard`, {
        version: (await currentItem(item.id)).version,
      })
    ).status,
  ).toBe(409);
});
it('permits only one concurrent backport reservation per hotfix', async () => {
  const item = await create();
  await merge(item);
  const responses = await Promise.all([backport(item, 0), backport(item, 1)]);
  expect(responses.map((response) => response.status).sort()).toEqual([
    202, 409,
  ]);
  expect(await list<Promotion>(pk, 'PROMO#')).toHaveLength(1);
  expect(
    Object.keys((await currentItem(item.id)).hotfix!.appliedStages),
  ).toEqual(['3']);
});
it('retains a failed worker reservation until cancellation and permits a fresh backport afterward', async () => {
  const item = await create();
  await merge(item);
  const queued = await backport(item, 0);
  const job = await currentJob(queued.data.id);
  await save(
    pk,
    `PROMO#${job.id}`,
    {
      ...job,
      status: 'failed',
      version: job.version + 1,
      error: 'Simulated failure',
    },
    job.version,
  );
  expect((await backport(item, 0)).status).toBe(409);
  expect((await call(`${prefix}/promotions/${job.id}/cancel`, {})).status).toBe(
    200,
  );
  expect(await lockOwner(pk)).toBeUndefined();
  expect(
    (await currentItem(item.id)).hotfix!.appliedStages['0'],
  ).toBeUndefined();
  expect((await backport(item, 0)).status).toBe(202);
});
it('supports conflict ownership, resolution and review using existing recovery machinery', async () => {
  const item = await create();
  await merge(item);
  const queued = await backport(item, 0),
    job = await currentJob(queued.data.id);
  await save(
    pk,
    `PROMO#${job.id}`,
    {
      ...job,
      status: 'conflict',
      conflictItemId: item.id,
      conflictFiles: ['invoice.ts'],
      remainingShas: [
        item.hotfix!.productionSha ?? (await currentItem(item.id)).commitSha!,
      ],
      version: job.version + 1,
    },
    job.version,
  );
  expect(
    (
      await call(`${prefix}/promotions/${job.id}/request-conflict`, {
        message: 'Resolve the invoice conflict and retain the hotfix',
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await call(
        `${prefix}/promotions/${job.id}/submit-resolution`,
        {},
        'developer',
      )
    ).status,
  ).toBe(200);
  expect(
    (await call(`${prefix}/promotions/${job.id}/complete`, {})).status,
  ).toBe(200);
  expect((await currentItem(item.id)).hotfix!.appliedStages['0']).toBeDefined();
  expect((await list<any>(pk, 'REQUEST#'))[0].status).toBe('resolved');
});
it('denies ordinary owners, cross-origin writes, disabled owners and nonmembers', async () => {
  expect(
    (
      await call(
        `${prefix}/hotfix-policy`,
        {
          enabled: true,
          version: pipeline.version,
          reason: 'Incident policy approved',
        },
        'developer',
      )
    ).status,
  ).toBe(403);
  await policy();
  expect((await call(`${prefix}/hotfixes`, data(), 'developer')).status).toBe(
    403,
  );
  expect(
    (await call(`${prefix}/hotfixes`, data(), 'admin', 'https://other.example'))
      .status,
  ).toBe(403);
  expect(
    (
      await call(`${prefix}/hotfixes`, {
        ...data(),
        ownerEmail: 'stranger@example.com',
      })
    ).status,
  ).toBe(400);
  const item = (await call(`${prefix}/hotfixes`, data())).data as WorkItem;
  for (const action of ['prepare', 'merge', 'backport', 'discard'])
    expect(
      (
        await call(
          `${prefix}/hotfixes/${item.id}/${action}`,
          { version: item.version, targetIndex: 0 },
          'developer',
        )
      ).status,
    ).toBe(403);
});
it('disables production actions while preserving propagation recovery', async () => {
  const item = await create();
  await merge(item);
  await policy(false);
  expect((await call(`${prefix}/hotfixes`, data())).status).toBe(409);
  expect((await merge(item)).status).toBe(409);
  expect((await backport(item, 0)).status).toBe(202);
});
it('protects policy changes and creation against active operation locks', async () => {
  await lock(pk, 'other');
  expect((await policy()).status).toBe(409);
  expect((await call(`${prefix}/hotfixes`, data())).status).toBe(409);
  expect(await lockOwner(pk)).toBe('other');
  await unlock(pk, 'other');
  const item = await create();
  await merge(item);
  await backport(item, 0);
  expect((await policy(false)).status).toBe(409);
});
it('discards unmerged hotfixes with their branch/history retained and blocks inactive changes', async () => {
  const item = await create();
  expect(
    (
      await call(`${prefix}/hotfixes/${item.id}/discard`, {
        version: item.version,
      })
    ).status,
  ).toBe(200);
  expect(await currentItem(item.id)).toMatchObject({
    status: 'discarded',
    branch: item.branch,
    hotfix: { reason: item.hotfix!.reason },
  });
  const p = await currentPipeline();
  await save(
    'ORG',
    `PIPELINE#${p.id}`,
    { ...p, active: false, version: p.version + 1 },
    p.version,
  );
  expect((await call(`${prefix}/hotfixes`, data())).status).toBe(409);
});

it('allows a pipeline release manager, rejects disabled owners and denies a removed manager', async () => {
  const p = await currentPipeline();
  await save(
    'ORG',
    `PIPELINE#${p.id}`,
    {
      ...p,
      releaseManagers: ['developer@example.com'],
      members: [...p.members, 'disabled-owner@example.com'],
      version: p.version + 1,
    },
    p.version,
  );
  expect(
    (
      await call(
        `${prefix}/hotfix-policy`,
        {
          enabled: true,
          version: p.version + 1,
          reason: 'Release manager incident route approval',
        },
        'developer',
      )
    ).status,
  ).toBe(200);
  await save('ORG', 'USER#disabled-owner@example.com', {
    id: 'disabled',
    email: 'disabled-owner@example.com',
    name: 'Disabled',
    role: 'developer',
    disabled: true,
    version: 1,
  });
  expect(
    (
      await call(
        `${prefix}/hotfixes`,
        { ...data(), ownerEmail: 'disabled-owner@example.com' },
        'developer',
      )
    ).status,
  ).toBe(409);
  expect((await call(`${prefix}/hotfixes`, data(), 'developer')).status).toBe(
    201,
  );
  const fresh = await currentPipeline();
  await save(
    'ORG',
    `PIPELINE#${p.id}`,
    { ...fresh, members: ['admin@example.com'], version: fresh.version + 1 },
    fresh.version,
  );
  expect((await call(`${prefix}/hotfixes`, data(), 'developer')).status).toBe(
    403,
  );
});

it('transfers hotfix ownership and conflict requests without changing production history or releasing the backport', async () => {
  const item = await create();
  await merge(item);
  const production = await currentItem(item.id),
    queued = await backport(item, 0),
    job = await currentJob(queued.data.id);
  await save(
    pk,
    `PROMO#${job.id}`,
    {
      ...job,
      status: 'conflict',
      conflictItemId: item.id,
      version: job.version + 1,
    },
    job.version,
  );
  expect(
    (
      await call(`${prefix}/promotions/${job.id}/request-conflict`, {
        message: 'Resolve this hotfix in the earlier stage',
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await call(`${prefix}/items/${item.id}/owner`, {
        version: production.version,
        ownerEmail: 'admin@example.com',
        reason: 'Incident handover to release manager',
      })
    ).status,
  ).toBe(200);
  const reassigned = await currentItem(item.id);
  expect(reassigned.ownerEmail).toBe('admin@example.com');
  expect(reassigned.hotfix).toEqual(production.hotfix);
  expect(reassigned.commitSha).toBe(production.commitSha);
  expect((await list<any>(pk, 'REQUEST#'))[0].assigneeEmail).toBe(
    'admin@example.com',
  );
  expect(await lockOwner(pk, 0)).toBe(job.id);
  expect(
    (
      await call(
        `${prefix}/promotions/${job.id}/submit-resolution`,
        {},
        'developer',
      )
    ).status,
  ).toBe(403);
});

it('does not block independent normal work or a second hotfix while a backport waits for review', async () => {
  const first = await create();
  await merge(first);
  const pending = await backport(first, 0);
  const second = await call(`${prefix}/hotfixes`, data());
  expect(second.status).toBe(201);
  const normal = await call(
    `${prefix}/items`,
    { key: 'NORMAL', title: 'Independent normal work', type: 'task' },
    'developer',
  );
  expect(
    (
      await call(
        `${prefix}/advance`,
        { sourceIndex: -1, itemIds: [normal.data.id] },
        'developer',
      )
    ).status,
  ).toBe(200);
  expect(await lockOwner(pk, 0)).toBe(pending.data.id);
  expect(
    (await currentItem(first.id)).hotfix!.appliedStages['0'],
  ).toBeUndefined();
});

it('enforces a hotfix prerequisite only at stages with recorded propagation', async () => {
  const item = await create();
  await merge(item);
  const normal = await call(
    `${prefix}/items`,
    {
      key: 'DEPENDENT',
      title: 'Needs the hotfix',
      type: 'task',
      dependencyIds: [item.id],
    },
    'developer',
  );
  expect(normal.status).toBe(201);
  expect(
    (
      await call(
        `${prefix}/advance`,
        { sourceIndex: -1, itemIds: [normal.data.id] },
        'developer',
      )
    ).status,
  ).toBe(409);
  const backportJob = await backport(item, 0);
  expect(
    (await call(`${prefix}/promotions/${backportJob.data.id}/complete`, {}))
      .status,
  ).toBe(200);
  // Development can now merge; preparing its QA promotion remains blocked until QA propagation.
  expect(
    (
      await call(
        `${prefix}/advance`,
        { sourceIndex: -1, itemIds: [normal.data.id] },
        'developer',
      )
    ).status,
  ).toBe(409);
  expect((await currentItem(normal.data.id)).status).toBe('ready');
});

it('rejects a tampered backport source and a missing route marker before merging or recording a reconciliation result', async () => {
  const { recordPromotion } = await import('../src/server/promotions.js');
  const item = await create();
  await merge(item);
  const production = await currentItem(item.id),
    queued = await backport(item, 0),
    job = await currentJob(queued.data.id);
  const forged = {
    ...job,
    sourceSha: 'f'.repeat(40),
    version: job.version + 1,
  };
  await save(pk, `PROMO#${job.id}`, forged, job.version);
  expect(
    (await call(`${prefix}/promotions/${job.id}/complete`, {})).status,
  ).toBe(409);
  await expect(
    recordPromotion(
      await currentPipeline(),
      forged,
      'd'.repeat(40),
      'GitHub reconciliation',
    ),
  ).rejects.toMatchObject({ status: 409 });
  const missing = { ...forged, kind: undefined, version: forged.version + 1 };
  await save(pk, `PROMO#${job.id}`, missing, forged.version);
  await expect(
    recordPromotion(
      await currentPipeline(),
      missing,
      'd'.repeat(40),
      'GitHub reconciliation',
    ),
  ).rejects.toBeDefined();
  expect((await currentItem(item.id)).hotfix).toEqual(production.hotfix);
  expect(await lockOwner(pk, 0)).toBe(job.id);
});
