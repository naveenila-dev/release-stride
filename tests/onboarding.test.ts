import { describe, expect, it } from 'vitest';
import { onboarding } from '../src/server/onboarding.js';
import { api } from '../src/server/api.js';
import type { Config } from '../src/server/config.js';
import type { Board, WorkItem } from '../src/shared/types.js';
const origin = 'http://localhost:5173';
const c: Config = {
  appUrl: origin,
  authSecret: 'private-session-secret',
  adminEmails: ['private-admin@example.com'],
  allowedEmails: [],
  allowedGoogleDomain: '',
  googleClientId: 'private-client-id',
  googleClientSecret: 'private-client-secret',
  githubClientId: '',
  githubClientSecret: '',
  githubAppId: 'private-app-id',
  githubPrivateKey: 'private-key',
  githubWebhookSecret: 'private-webhook',
};
const fixture: Board = {
  pipeline: {
    id: 'first',
    name: 'First pipeline',
    repository: 'example/repo',
    installationId: 1,
    members: [],
    stages: [
      { name: 'Integration', branch: 'integration' },
      { name: 'UAT', branch: 'uat' },
      { name: 'Production', branch: 'main' },
    ],
    active: true,
    createdAt: '',
    version: 1,
  },
  items: [],
  promotions: [],
  requests: [],
  activity: [],
};
const item: WorkItem = {
  id: 'work',
  pipelineId: 'first',
  key: 'FIRST-1',
  title: 'First work',
  type: 'feature',
  ownerId: 'owner',
  ownerEmail: 'owner@example.com',
  branch: 'work/000001',
  stageIndex: 0,
  status: 'in_progress',
  createdAt: '',
  version: 1,
};
const step = (data: ReturnType<typeof onboarding>, id: string) =>
  data.steps.find((value) => value.id === id)!.complete;

describe('first-run observations', () => {
  it('reports configured providers without exposing any credential or administrator list', () => {
    const data = onboarding(c, null, origin, false);
    expect(step(data, 'sign-in')).toBe(true);
    expect(step(data, 'repository-access')).toBe(true);
    expect(step(data, 'pipeline')).toBe(false);
    expect(JSON.stringify(data)).not.toContain('private-');
    expect(data.callbacks.google).toBe(origin + '/api/auth/callback/google');
    expect(data.manualChecks.join(' ')).toContain(
      'successful signed push delivery',
    );
    const prStep = data.steps.find((step) => step.id === 'development-pr')!;
    expect(prStep.detail).toContain('returned 202');
    expect(prStep.detail).toContain('queue acceptance only');
    expect(prStep.detail).toContain('processed status');
  });

  it('requires complete credential pairs and matching origin, and does not claim demo setup is configured', () => {
    for (const changes of [
      { googleClientSecret: '' },
      { appUrl: 'https://other.example' },
    ]) {
      expect(
        step(onboarding({ ...c, ...changes }, null, origin, false), 'sign-in'),
      ).toBe(false);
    }
    expect(
      step(
        onboarding(
          {
            ...c,
            googleClientId: '',
            googleClientSecret: '',
            githubClientId: 'oauth',
            githubClientSecret: 'secret',
          },
          null,
          origin,
          false,
        ),
        'sign-in',
      ),
    ).toBe(true);
    expect(
      step(
        onboarding({ ...c, githubWebhookSecret: '' }, null, origin, false),
        'repository-access',
      ),
    ).toBe(false);
    const simulated = onboarding(c, fixture, origin, true);
    expect(simulated.simulated).toBe(true);
    expect(step(simulated, 'sign-in')).toBe(false);
    expect(step(simulated, 'repository-access')).toBe(false);
  });

  it('does not confuse a created branch, known PR, merged development, and completed promotion', () => {
    const created = onboarding(c, { ...fixture, items: [item] }, origin, false);
    expect(step(created, 'work-item')).toBe(true);
    expect(step(created, 'development-pr')).toBe(false);
    const pr = { ...item, sourcePr: 42 };
    expect(
      step(
        onboarding(c, { ...fixture, items: [pr] }, origin, false),
        'development-pr',
      ),
    ).toBe(true);
    expect(
      step(
        onboarding(c, { ...fixture, items: [pr] }, origin, false),
        'development-merge',
      ),
    ).toBe(false);
    const ready = {
      ...pr,
      status: 'ready' as const,
      commitSha: 'squash-sha',
      stageIndex: 1,
    };
    const pending = {
      id: 'promotion',
      pipelineId: 'first',
      itemIds: [ready.id],
      targetIndex: 1,
      status: 'awaiting_merge' as const,
      requestedBy: 'owner',
      branch: 'promotion/one',
      createdAt: '',
      version: 1,
    };
    const merged = onboarding(
      c,
      { ...fixture, items: [ready], promotions: [pending] },
      origin,
      false,
    );
    expect(step(merged, 'development-merge')).toBe(true);
    expect(step(merged, 'promotion')).toBe(false);
    expect(
      step(
        onboarding(
          c,
          {
            ...fixture,
            items: [ready],
            promotions: [{ ...pending, status: 'completed' }],
          },
          origin,
          false,
        ),
        'promotion',
      ),
    ).toBe(true);
    expect(
      step(
        onboarding(
          c,
          {
            ...fixture,
            items: [ready],
            promotions: [
              { ...pending, itemIds: ['unrelated'], status: 'completed' },
            ],
          },
          origin,
          false,
        ),
        'promotion',
      ),
    ).toBe(false);
  });

  it('ignores discarded and failed creation attempts and makes inactive pipelines actionable', () => {
    for (const status of ['failed', 'creating', 'discarded'] as const) {
      const data = onboarding(
        c,
        {
          ...fixture,
          items: [{ ...item, status, sourcePr: 42, commitSha: 'sha' }],
        },
        origin,
        false,
      );
      expect(step(data, 'work-item')).toBe(false);
      expect(step(data, 'development-pr')).toBe(false);
      expect(step(data, 'development-merge')).toBe(false);
    }
    const data = onboarding(
      c,
      { ...fixture, pipeline: { ...fixture.pipeline, active: false } },
      origin,
      false,
    );
    expect(
      data.steps.find((value) => value.id === 'pipeline')?.detail,
    ).toContain('Reactivate');
  });
});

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

describe('administrator checklist API', () => {
  it('follows only the selected pipeline through a first release without changing its records', async () => {
    const pipeline = await (
      await call('/pipelines', {
        name: 'First-run test',
        repository: 'example/disposable',
        installationId: 1,
        members: ['developer@example.com'],
        stages: fixture.pipeline.stages,
      })
    ).json();
    const prefix = `/pipelines/${pipeline.id}`;
    const read = async () =>
      (await call(`/onboarding?pipelineId=${pipeline.id}`)).json();
    const before = await (await call(prefix)).json();
    const initial = await read();
    expect(initial.pipeline.id).toBe(pipeline.id);
    expect(
      initial.steps.find((value: { id: string }) => value.id === 'work-item')
        .complete,
    ).toBe(false);
    expect(await (await call(prefix)).json()).toEqual(before);
    const work = await (
      await call(
        prefix + '/items',
        { key: 'FIRST-1', title: 'First release test', type: 'task' },
        'developer',
      )
    ).json();
    await call(
      prefix + '/advance',
      { itemIds: [work.id], sourceIndex: -1 },
      'developer',
    );
    const development = await read();
    expect(step(development, 'development-pr')).toBe(true);
    expect(step(development, 'development-merge')).toBe(true);
    expect(step(development, 'promotion')).toBe(false);
    await call(prefix + '/advance', { itemIds: [work.id], sourceIndex: 0 });
    expect(step(await read(), 'promotion')).toBe(true);
    const noSelection = await (await call('/onboarding')).json();
    expect(noSelection.pipeline).toBeNull();
    expect(step(noSelection, 'promotion')).toBe(false);
  });

  it('denies developers including delegated release managers, and reports a missing selection', async () => {
    const pipeline = await (
      await call('/pipelines', {
        name: 'Permissions test',
        repository: 'example/test',
        installationId: 1,
        members: ['developer@example.com'],
        stages: fixture.pipeline.stages,
      })
    ).json();
    await call(`/pipelines/${pipeline.id}/members`, {
      members: pipeline.members,
      releaseManagers: ['developer@example.com'],
      version: pipeline.version,
    });
    expect(
      (
        await call(
          `/onboarding?pipelineId=${pipeline.id}`,
          undefined,
          'developer',
        )
      ).status,
    ).toBe(403);
    expect((await call('/onboarding?pipelineId=missing')).status).toBe(404);
    expect((await call('/onboarding', {})).status).toBe(404);
  });
});
