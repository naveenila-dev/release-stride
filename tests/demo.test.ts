import { beforeEach, describe, expect, it } from 'vitest';
import { api } from '../src/server/api.js';
import type { Board } from '../src/shared/types.js';
import type { DemoScenario } from '../src/shared/demo.js';
import { togglePromotionSelection } from '../src/web/promotion.js';
const origin = 'http://localhost:5173';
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
        cookie: `demo-role=${role}`,
        ...(data === undefined
          ? {}
          : { origin: requestOrigin, 'content-type': 'application/json' }),
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
  );
}
async function reset(scenario: DemoScenario) {
  const response = await call('/demo-scenario', { scenario });
  expect(response.status).toBe(200);
}
async function board(): Promise<Board> {
  return (await call('/pipelines/demo')).json();
}
const advance = (itemIds: string[], role = 'admin') =>
  call('/pipelines/demo/advance', { itemIds, sourceIndex: 0 }, role);
beforeEach(() => reset('overview'));

describe('repeatable local demo scenarios', () => {
  it('provides stable fixtures on reset and preserves the original overview', async () => {
    const first = await board();
    expect(first.items.map((item) => item.key)).toEqual([
      'WI-101',
      'WI-102',
      'WI-103',
      'WI-104',
    ]);
    await reset('overview');
    expect(await board()).toEqual(first);
    expect(await (await call('/demo-scenario')).json()).toEqual({
      scenario: 'overview',
    });
  });

  it('promotes two independent items and leaves the held item unchanged', async () => {
    await reset('selective');
    const before = await board();
    const selected = before.items.slice(0, 2).map((item) => item.id);
    expect(new Set(before.items.map((item) => item.commitSha)).size).toBe(3);
    expect((await advance(selected)).status).toBe(200); // prepare the PR
    expect((await advance(selected)).status).toBe(200); // merge and prepare next stage
    const after = await board();
    expect(after.items.slice(0, 2).map((item) => item.stageIndex)).toEqual([
      1, 1,
    ]);
    expect(after.items[2]).toEqual(before.items[2]);
    expect(
      after.promotions.some(
        (job) => job.status === 'completed' && job.itemIds.length === 2,
      ),
    ).toBe(true);
  });

  it('selects the complete squash group and rejects partial promotion at the API', async () => {
    await reset('grouped');
    const data = await board();
    const user = {
      id: 'demo-admin',
      email: 'admin@example.com',
      name: 'Admin',
      role: 'admin' as const,
    };
    const selected = togglePromotionSelection(
      data,
      user,
      [],
      data.items[0],
      true,
    );
    expect(selected).toEqual(data.items.slice(0, 2).map((item) => item.id));
    expect((await advance([data.items[0].id])).status).toBe(409);
    expect((await advance(selected)).status).toBe(200);
    expect((await advance(selected)).status).toBe(200);
    expect((await board()).items.map((item) => item.stageIndex)).toEqual([
      1, 1, 0,
    ]);
  });

  it('hands a conflict to its owner, simulates resolution, and keeps merging restricted', async () => {
    await reset('conflict');
    const before = await board(),
      job = before.promotions[0];
    expect(before.requests[0]).toMatchObject({
      assigneeId: 'demo-dev',
      assigneeEmail: 'developer@example.com',
      stageIndex: 1,
      status: 'open',
      promotionId: job.id,
    });
    expect(job).toMatchObject({
      status: 'conflict',
      resolutionRequested: true,
      conflictFiles: ['src/invoice.ts'],
    });
    expect((await advance(job.itemIds)).status).toBe(409);
    expect(
      (
        await call(
          `/pipelines/demo/promotions/${job.id}/submit-resolution`,
          {},
          'developer',
        )
      ).status,
    ).toBe(200);
    expect((await advance(job.itemIds, 'developer')).status).toBe(403);
    expect((await advance(job.itemIds)).status).toBe(200);
    const after = await board();
    expect(after.requests[0].status).toBe('resolved');
    expect(after.items[0].stageIndex).toBe(1);
    expect(after.promotions.find((value) => value.id === job.id)?.status).toBe(
      'completed',
    );
    expect(
      after.activity.some((event) =>
        event.message.includes('Submitted conflict resolution'),
      ),
    ).toBe(true);
  });

  it('removes old locks, created pipelines, history and requests and resets branch numbering', async () => {
    await reset('conflict');
    await call('/pipelines', {
      name: 'Temporary pipeline',
      repository: 'example/repo',
      installationId: 1,
      members: [],
      stages: [
        { name: 'Dev', branch: 'dev' },
        { name: 'Prod', branch: 'main' },
      ],
    });
    await reset('selective');
    const data = await board();
    expect(data.requests).toEqual([]);
    expect(data.promotions).toEqual([]);
    expect(data.activity).toEqual([]);
    expect(
      (await (await call('/pipelines')).json()).map(
        (value: { id: string }) => value.id,
      ),
    ).toEqual(['demo']);
    const created = await call('/pipelines/demo/items', {
      key: 'NEW-1',
      title: 'New demo work',
      type: 'task',
    });
    expect(created.status).toBe(201);
    expect((await created.json()).branch).toBe('work/000004');
    expect((await advance([data.items[0].id])).status).toBe(200);
  });

  it('serializes a reset after an in-flight promotion so old changes cannot leak into the new scenario', async () => {
    await reset('selective');
    const data = await board();
    const [mutation, resetResponse] = await Promise.all([
      advance([data.items[0].id]),
      call('/demo-scenario', { scenario: 'conflict' }),
    ]);
    expect(mutation.status).toBe(200);
    expect(resetResponse.status).toBe(200);
    const after = await board();
    expect(after.items.map((item) => item.key)).toEqual(['WI-401']);
    expect(after.promotions.map((job) => job.id)).toEqual(['demo-conflict']);
  });

  it('rejects developer resets, cross-origin resets, invalid scenarios and non-JSON requests', async () => {
    const before = await board();
    expect(
      (await call('/demo-scenario', { scenario: 'selective' }, 'developer'))
        .status,
    ).toBe(403);
    expect(
      (
        await call(
          '/demo-scenario',
          { scenario: 'selective' },
          'admin',
          'https://other.example',
        )
      ).status,
    ).toBe(403);
    expect((await call('/demo-scenario', { scenario: 'unknown' })).status).toBe(
      400,
    );
    expect(
      (
        await api(
          new Request(origin + '/api/demo-scenario', {
            method: 'POST',
            headers: { origin },
            body: '{}',
          }),
        )
      ).status,
    ).toBe(415);
    expect(await board()).toEqual(before);
  });
});

it('keeps App installation guidance simulated and restricted to administrators', async () => {
  const response = await call('/github/app-installation');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    simulated: true,
    installationUrl: null,
  });
  expect(
    (await call('/github/app-installation', undefined, 'developer')).status,
  ).toBe(403);
});

it('labels webhook delivery history as simulated and never sends a real retry', async () => {
  const response = await call('/pipelines/demo/webhook-deliveries');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ simulated: true, deliveries: [] });
  const path =
    '/pipelines/demo/webhook-deliveries/11111111-2222-4333-8444-555555555555/retry';
  expect((await call(path, { version: 1 })).status).toBe(409);
  expect(
    (await call('/pipelines/demo/webhook-deliveries', undefined, 'developer'))
      .status,
  ).toBe(403);
});
