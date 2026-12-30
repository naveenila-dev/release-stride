import { expect, it, vi } from 'vitest';
const requestGithub = vi.hoisted(() => vi.fn());
vi.mock('@octokit/rest', () => ({
  Octokit: class {
    constructor() {
      requestGithub();
    }
  },
}));
import { api } from '../src/server/api.js';
import { save } from '../src/server/store.js';
import type { Pipeline } from '../src/shared/types.js';
it('offers read-only simulated deployment evidence to members without GitHub access and validates stages', async () => {
  const call = (path: string, role = 'developer') =>
    api(
      new Request(`http://localhost:5173/api${path}`, {
        headers: { cookie: `demo-role=${role}` },
      }),
    );
  const before = await (await call('/pipelines/demo')).json();
  const response = await call('/pipelines/demo/deployments/0');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    simulated: true,
    stageIndex: 0,
    deployments: [{ state: 'deploying' }],
  });
  expect((await call('/pipelines/demo/deployments/1')).status).toBe(200);
  for (const stage of ['-1', '100', 'NaN', '1.5', '01'])
    expect((await call(`/pipelines/demo/deployments/${stage}`)).status).toBe(
      400,
    );
  expect(await (await call('/pipelines/demo')).json()).toEqual(before);
  const privatePipeline: Pipeline = {
    ...before.pipeline,
    id: 'private-deployments',
    members: ['admin@example.com'],
  };
  await save('ORG', 'PIPELINE#private-deployments', privatePipeline);
  expect(
    (await call('/pipelines/private-deployments/deployments/0')).status,
  ).toBe(403);
  expect((await call('/pipelines/missing/deployments/0')).status).toBe(404);
  expect(requestGithub).not.toHaveBeenCalled();
});
