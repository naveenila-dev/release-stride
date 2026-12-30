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
it('returns simulated health without GitHub access or mutations and denies ordinary developers', async () => {
  const call = (path: string, role = 'admin') =>
    api(
      new Request(`http://localhost:5173/api${path}`, {
        headers: { cookie: `demo-role=${role}` },
      }),
    );
  const before = await (await call('/pipelines/demo')).json();
  expect(
    (await call('/pipelines/demo/integration-health', 'developer')).status,
  ).toBe(403);
  const response = await call('/pipelines/demo/integration-health');
  expect(response.status).toBe(200);
  const health = await response.json();
  expect(health).toMatchObject({
    simulated: true,
    webhook: null,
    checks: expect.arrayContaining([
      {
        id: 'simulation',
        title: 'GitHub access',
        status: 'unknown',
        detail: expect.stringContaining('No GitHub request'),
      },
    ]),
  });
  for (let index = 0; index < before.pipeline.stages.length; index++) {
    for (const kind of [
      'reviews',
      'checks',
      'code-owners',
      'workflows',
      'stale-reviews',
      'last-push',
      'conversation-resolution',
    ])
      expect(health.checks).toContainEqual(
        expect.objectContaining({
          id: `branch-${kind}-${index + 1}`,
          status: 'unknown',
          detail: expect.stringContaining(
            'Local demo: stage requirements are unverified',
          ),
        }),
      );
    expect(health.checks).toContainEqual({
      id: `branch-protection-${index + 1}`,
      title: `Stage ${index + 1} protection`,
      status: 'unknown',
      detail: expect.stringContaining(
        'Local demo: stage protection is not inspected',
      ),
    });
  }
  expect(await (await call('/pipelines/demo')).json()).toEqual(before);
  expect(requestGithub).not.toHaveBeenCalled();
});
