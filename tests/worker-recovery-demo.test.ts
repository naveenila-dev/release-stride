import { expect, it } from 'vitest';
import { api } from '../src/server/api.js';
import { lockOwner } from '../src/server/store.js';
const origin = 'http://localhost:5173';
async function call(path: string, data?: unknown, role = 'admin') {
  return api(
    new Request(origin + '/api' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        cookie: `demo-role=${role}`,
        ...(data === undefined
          ? {}
          : { origin, 'content-type': 'application/json' }),
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
  );
}
it('shows a labeled simulation and cancels its conflict/request and lock atomically', async () => {
  expect((await call('/demo-scenario', { scenario: 'conflict' })).status).toBe(
    200,
  );
  expect(
    (await call('/pipelines/demo/worker-recovery', undefined, 'developer'))
      .status,
  ).toBe(403);
  const response = await call('/pipelines/demo/worker-recovery');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    simulated: true,
    lockOwner: 'demo-conflict',
    worker: { state: 'SIMULATED' },
    canCancel: true,
  });
  expect(await lockOwner('P#demo')).toBe('demo-conflict');
  expect(
    (await call('/pipelines/demo/promotions/demo-conflict/cancel', {})).status,
  ).toBe(200);
  expect(await lockOwner('P#demo')).toBeUndefined();
  const board = await (await call('/pipelines/demo')).json();
  expect(board.promotions[0]).toMatchObject({
    status: 'failed',
    error: 'Canceled by administrator.',
  });
  expect(board.requests[0].status).toBe('resolved');
  expect(
    await (await call('/pipelines/demo/worker-recovery')).json(),
  ).toMatchObject({ lockOwner: null, canCancel: false });
});
