import { describe, expect, it } from 'vitest';
import { api } from '../src/server/api.js';
import { get, list, save } from '../src/server/store.js';
import type {
  ConflictRequest,
  GithubState,
  Promotion,
  WorkItem,
} from '../src/shared/types.js';
const origin = 'http://localhost:5173';
async function call(
  path: string,
  data?: unknown,
  role = 'admin',
  customOrigin = origin,
) {
  const response = await api(
    new Request(origin + '/api' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        cookie: `demo-role=${role}`,
        ...(data !== undefined
          ? { origin: customOrigin, 'content-type': 'application/json' }
          : {}),
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
  );
  return { status: response.status, data: await response.json() };
}
const pipelineInput = {
  name: 'API test',
  repository: 'test/repo',
  installationId: 123,
  members: ['developer@example.com'],
  stages: [
    { name: 'Dev', branch: 'dev' },
    { name: 'UAT', branch: 'uat' },
    { name: 'Prod', branch: 'main' },
  ],
};
describe('read-only promotion readiness', () => {
  it('scopes diagnostics to pipeline members and existing records without changing board state', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput);
    const prefix = `/pipelines/${pipeline.id}`;
    const { data: item } = await call(
      prefix + '/items',
      { key: 'READ-1', title: 'Readiness example work', type: 'task' },
      'developer',
    );
    const before = (await call(prefix)).data;
    const readiness = await call(
      `${prefix}/items/${item.id}/readiness`,
      undefined,
      'developer',
    );
    expect(readiness.status).toBe(200);
    expect(readiness.data).toMatchObject({
      simulated: true,
      reviewDecision: 'APPROVED',
      mergeState: 'CLEAN',
    });
    expect((await call(prefix)).data).toEqual(before);
    expect((await call(`${prefix}/items/missing/readiness`)).status).toBe(404);
    await call(
      `${prefix}/advance`,
      { itemIds: [item.id], sourceIndex: -1 },
      'developer',
    );
    const advanced = (await call(prefix)).data;
    expect((await call(`${prefix}/items/${item.id}/readiness`)).status).toBe(
      409,
    );
    const job = advanced.promotions[0];
    expect(
      (
        await call(
          `${prefix}/promotions/${job.id}/readiness`,
          undefined,
          'developer',
        )
      ).status,
    ).toBe(200);
    expect((await call(prefix)).data).toEqual(advanced);
    const { data: other } = await call('/pipelines', {
      ...pipelineInput,
      members: ['admin@example.com'],
    });
    const otherPrefix = `/pipelines/${other.id}`;
    expect(
      (
        await call(
          `${otherPrefix}/promotions/${job.id}/readiness`,
          undefined,
          'developer',
        )
      ).status,
    ).toBe(403);
    expect(
      (await call(`${otherPrefix}/promotions/${job.id}/readiness`)).status,
    ).toBe(404);
    await save(
      `P#${pipeline.id}`,
      `PROMO#${job.id}`,
      {
        ...job,
        prNumber: undefined,
        status: 'conflict',
        version: job.version + 1,
      },
      job.version,
    );
    expect(
      (await call(`${prefix}/promotions/${job.id}/readiness`)).data.error,
    ).toContain('submit the resolution');
  });
});
describe('pipeline API workflow', () => {
  it('enforces roles, origin checks, ownership, activation and promotion grouping', async () => {
    expect((await call('/pipelines', pipelineInput, 'developer')).status).toBe(
      403,
    );
    expect(
      (await call('/pipelines', pipelineInput, 'admin', 'https://evil.example'))
        .status,
    ).toBe(403);
    const created = await call('/pipelines', pipelineInput);
    expect(created.status).toBe(201);
    const id = created.data.id,
      prefix = `/pipelines/${id}`;
    const itemResult = await call(
      prefix + '/items',
      { key: 'WI-201', title: 'Add useful feature', type: 'feature' },
      'developer',
    );
    expect(itemResult.status).toBe(201);
    expect(itemResult.data.ownerId).toBe('demo-dev');
    const itemId = itemResult.data.id;
    expect(
      (
        await call(`${prefix}/promotions`, {
          itemIds: [itemId],
          targetIndex: 1,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          `${prefix}/items/${itemId}/sync`,
          { prNumber: 12 },
          'developer',
        )
      ).status,
    ).toBe(200);
    const promotion = await call(prefix + '/promotions', {
      itemIds: [itemId],
      targetIndex: 1,
    });
    expect(promotion.status).toBe(202);
    expect((await call(prefix + '/active', { active: false })).status).toBe(
      409,
    );
    expect(
      (
        await call(
          `${prefix}/promotions/${promotion.data.id}/complete`,
          {},
          'developer',
        )
      ).status,
    ).toBe(403);
    expect(
      (await call(`${prefix}/promotions/${promotion.data.id}/complete`, {}))
        .status,
    ).toBe(200);
    expect(
      (await call(prefix)).data.items.find((i: WorkItem) => i.id === itemId)
        .stageIndex,
    ).toBe(1);
    expect((await call(prefix + '/active', { active: false })).status).toBe(
      200,
    );
    expect(
      (
        await call(
          prefix + '/items',
          { key: 'WI-202', title: 'Blocked change', type: 'task' },
          'developer',
        )
      ).status,
    ).toBe(409);
    expect((await call(prefix + '/active', { active: true })).status).toBe(200);
    const item = (await get<WorkItem>(`P#${id}`, `ITEM#${itemId}`))!;
    await save(`P#${id}`, 'ITEM#companion', {
      ...item,
      id: 'companion',
      key: 'WI-203',
      version: 1,
    });
    expect(
      (
        await call(prefix + '/promotions', {
          itemIds: [itemId],
          targetIndex: 2,
        })
      ).data.error,
    ).toContain('complete group');
    expect(
      (
        await call(prefix + '/promotions', {
          itemIds: [itemId, 'companion'],
          targetIndex: 2,
        })
      ).status,
    ).toBe(202);
  });
  it('routes conflict requests to the affected owner and resolves them after verified completion', async () => {
    const { data: p } = await call('/pipelines', pipelineInput),
      pk = `P#${p.id}`,
      prefix = `/pipelines/${p.id}`;
    const { data: item } = await call(
      prefix + '/items',
      { key: 'WI-301', title: 'Resolve billing change', type: 'bug' },
      'developer',
    );
    await call(
      `${prefix}/items/${item.id}/sync`,
      { prNumber: 10 },
      'developer',
    );
    const { data: created } = await call(prefix + '/promotions', {
      itemIds: [item.id],
      targetIndex: 1,
    });
    const job = (await get<Promotion>(pk, `PROMO#${created.id}`))!;
    await save(
      pk,
      `PROMO#${job.id}`,
      {
        ...job,
        status: 'conflict',
        conflictItemId: item.id,
        conflictFiles: ['billing.ts'],
        remainingShas: ['a'.repeat(40)],
        version: job.version + 1,
      },
      job.version,
    );
    const request = await call(
      `${prefix}/promotions/${job.id}/request-conflict`,
      { message: 'Please resolve the billing conflict.' },
    );
    expect(request.status).toBe(201);
    expect(request.data.assigneeId).toBe('demo-dev');
    expect(request.data.stageIndex).toBe(1);
    expect(
      (
        await call(`${prefix}/promotions/${job.id}/request-conflict`, {
          message: 'Duplicate request',
        })
      ).status,
    ).toBe(409);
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
    expect((await list<ConflictRequest>(pk, 'REQUEST#'))[0].status).toBe(
      'resolved',
    );
  });
  it('does not disclose a pipeline to non-members', async () => {
    const { data: p } = await call('/pipelines', {
      ...pipelineInput,
      members: ['other@example.com'],
    });
    expect(
      (await call(`/pipelines/${p.id}`, undefined, 'developer')).status,
    ).toBe(403);
  });
});

describe('pipeline delegation, development and organization administration', () => {
  it('delegates releases within one pipeline without granting organization setup', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput),
      prefix = `/pipelines/${pipeline.id}`;
    expect(pipeline.releaseManagers).toContain('admin@example.com');
    expect((await call(prefix + '/users', undefined, 'developer')).status).toBe(
      403,
    );
    expect(
      (
        await call(
          prefix + '/members',
          {
            members: pipeline.members,
            releaseManagers: ['developer@example.com'],
            version: pipeline.version,
          },
          'developer',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(prefix + '/members', {
          members: pipeline.members,
          releaseManagers: ['outsider@example.com'],
          version: pipeline.version,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(prefix + '/members', {
          members: pipeline.members,
          releaseManagers: ['developer@example.com'],
          version: pipeline.version,
        })
      ).status,
    ).toBe(200);
    expect((await call(prefix + '/users', undefined, 'developer')).status).toBe(
      200,
    );
    const { data: item } = await call(
      prefix + '/items',
      { key: 'DEL-1', title: 'Delegated release', type: 'feature' },
      'developer',
    );
    await call(
      `${prefix}/items/${item.id}/sync`,
      { prNumber: 10 },
      'developer',
    );
    const job = await call(
      prefix + '/promotions',
      { itemIds: [item.id], targetIndex: 1 },
      'developer',
    );
    expect(job.status).toBe(202);
    expect(
      (
        await call(
          `${prefix}/promotions/${job.data.id}/complete`,
          {},
          'developer',
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          '/organization',
          { name: 'Unauthorized', logoUrl: '', version: 0 },
          'developer',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          '/users/admin',
          { email: 'developer@example.com' },
          'developer',
        )
      ).status,
    ).toBe(403);
    const { data: other } = await call('/pipelines', pipelineInput);
    expect(
      (
        await call(
          `/pipelines/${other.id}/active`,
          { active: false },
          'developer',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          prefix + '/members',
          { members: pipeline.members, releaseManagers: [], version: 2 },
          'developer',
        )
      ).status,
    ).toBe(400);
  });
  it('adds emails before first sign-in and rejects stale membership updates', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput),
      prefix = `/pipelines/${pipeline.id}`;
    const input = {
      members: [...pipeline.members, 'new@example.com'],
      releaseManagers: [],
      version: 1,
    };
    expect((await call(prefix + '/members', input)).status).toBe(200);
    expect((await call(prefix + '/members', input)).status).toBe(409);
    expect((await call(prefix)).data.pipeline.members).toContain(
      'new@example.com',
    );
  });
  it('creates distinct numbered branches for duplicate reference keys across pipelines', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput),
      prefix = `/pipelines/${pipeline.id}`;
    const input = {
      key: 'key-101',
      title: 'A much longer descriptive work item title',
      type: 'task',
    };
    const results = await Promise.all([
      call(prefix + '/items', input),
      call(prefix + '/items', input),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    expect(results[0].data.branch).toMatch(/^work\/\d{6,}$/);
    expect(results[1].data.branch).not.toBe(results[0].data.branch);
    const { data: other } = await call('/pipelines', pipelineInput);
    const next = await call(`/pipelines/${other.id}/items`, input);
    expect(next.status).toBe(201);
    expect(results.map((result) => result.data.branch)).not.toContain(
      next.data.branch,
    );
  });
  it('discards only unmerged development work and retains its record', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput),
      prefix = `/pipelines/${pipeline.id}`;
    const { data: item } = await call(prefix + '/items', {
      key: 'DEV-11',
      title: 'Discard development work',
      type: 'task',
    });
    expect(
      (await call(`${prefix}/items/${item.id}/discard`, {}, 'developer'))
        .status,
    ).toBe(403);
    expect((await call(`${prefix}/items/${item.id}/discard`, {})).status).toBe(
      200,
    );
    expect(
      (await call(prefix)).data.items.find((i: WorkItem) => i.id === item.id)
        .status,
    ).toBe('discarded');
    expect(
      (await call(`${prefix}/items/${item.id}/sync`, { prNumber: 10 })).status,
    ).toBe(409);
    const { data: merged } = await call(
      prefix + '/items',
      { key: 'DEV-12', title: 'Merged development work', type: 'task' },
      'developer',
    );
    await call(
      `${prefix}/items/${merged.id}/sync`,
      { prNumber: 11 },
      'developer',
    );
    expect(
      (await call(`${prefix}/items/${merged.id}/discard`, {}, 'developer'))
        .status,
    ).toBe(409);
  });
  it('stores branding with concurrency checks and permits only HTTPS images', async () => {
    const { data: initial } = await call('/organization');
    expect(
      (
        await call('/organization', {
          ...initial,
          logoUrl: 'javascript:alert(1)',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('/organization', {
          ...initial,
          name: 'Acme',
          logoUrl: 'https://example.com/logo.png',
        })
      ).status,
    ).toBe(200);
    expect((await call('/organization', initial)).status).toBe(409);
    expect(
      (await call('/organization', undefined, 'developer')).data.name,
    ).toBe('Acme');
  });
  it('grants administrator privileges only to existing users', async () => {
    expect((await call('/users', undefined, 'developer')).status).toBe(403);
    expect(
      (await call('/users/admin', { email: 'missing@example.com' })).status,
    ).toBe(404);
    await save('ORG', 'USER#future-admin@example.com', {
      id: 'future-admin',
      email: 'future-admin@example.com',
      name: 'Future admin',
      role: 'developer',
      version: 1,
    });
    expect(
      (await call('/users/admin', { email: 'future-admin@example.com' }))
        .status,
    ).toBe(200);
    const { registerUser } = await import('../src/server/auth.js');
    expect(
      (
        await registerUser({
          id: 'future-admin',
          email: 'future-admin@example.com',
          name: 'Future admin',
          role: 'developer',
        })
      ).role,
    ).toBe('admin');
  });
});

describe('pipeline member GitHub accounts', () => {
  it('stores selected accounts, simulates invitations, validates usernames and prunes removed members', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput),
      prefix = `/pipelines/${pipeline.id}`;
    await save('ORG', 'USER#collaborator@example.com', {
      id: 'collaborator',
      email: 'collaborator@example.com',
      name: 'Collaborator',
      role: 'developer',
      version: 1,
    });
    const input = {
      members: [...pipeline.members, 'collaborator@example.com'],
      releaseManagers: [],
      memberGithubLogins: { 'collaborator@example.com': 'octocat' },
      version: 1,
    };
    expect(
      (
        await call(prefix + '/members', {
          ...input,
          memberGithubLogins: { 'collaborator@example.com': 'bad/name' },
        })
      ).status,
    ).toBe(400);
    const result = await call(prefix + '/members', input);
    expect(result.status).toBe(200);
    expect(result.data.repositoryAccess).toEqual({
      'collaborator@example.com': 'invited',
      'developer@example.com': 'needs_github_username',
    });
    expect((await call(prefix)).data.pipeline.memberGithubLogins).toEqual(
      input.memberGithubLogins,
    );
    expect(
      (
        await call(prefix + '/members', {
          members: pipeline.members,
          releaseManagers: [],
          version: 2,
        })
      ).status,
    ).toBe(200);
    expect((await call(prefix)).data.pipeline.memberGithubLogins).toEqual({});
  });
});

describe('email onboarding', () => {
  it('lists multiple new emails before login and authorizes only saved members', async () => {
    const { admitted } = await import('../src/server/auth.js');
    const { config } = await import('../src/server/config.js');
    const c = await config();
    const { data: pipeline } = await call('/pipelines', pipelineInput),
      prefix = `/pipelines/${pipeline.id}`;
    const emails = ['bulk-one@example.net', 'bulk-two@example.net'];
    expect(await admitted(c, emails[0], 'google')).toBe(false);
    expect(
      (
        await call(prefix + '/members', {
          members: [...pipeline.members, ...emails, 'BULK-ONE@example.net'],
          releaseManagers: [],
          version: 1,
        })
      ).status,
    ).toBe(200);
    const { data: directory } = await call(prefix + '/users');
    for (const email of emails) {
      expect(directory.find((user: any) => user.email === email)).toMatchObject(
        { pendingSignIn: true },
      );
      expect(await admitted(c, email.toUpperCase(), 'google')).toBe(true);
      expect(await admitted(c, email, 'github')).toBe(true);
    }
    expect(
      (await call(prefix)).data.pipeline.members.filter(
        (email: string) => email === emails[0],
      ),
    ).toHaveLength(1);
    expect(
      (await call('/users')).data.some((user: any) => user.email === emails[0]),
    ).toBe(true);
    const { registerUser } = await import('../src/server/auth.js');
    await registerUser({
      id: 'google:bulk-one',
      email: emails[0],
      name: 'First member',
      role: 'developer',
    });
    expect(
      (await call(prefix + '/users')).data.find(
        (user: any) => user.email === emails[0],
      ),
    ).toMatchObject({ name: 'First member', version: 1 });
    expect(
      (await call(prefix + '/users')).data.find(
        (user: any) => user.email === emails[0],
      ).pendingSignIn,
    ).toBeUndefined();
    expect(
      (
        await call(prefix + '/members', {
          members: pipeline.members,
          releaseManagers: [],
          version: 2,
        })
      ).status,
    ).toBe(200);
    expect(await admitted(c, emails[0], 'google')).toBe(false);
    expect(
      (
        await call(prefix + '/members', {
          members: ['not-an-email'],
          releaseManagers: [],
          version: 3,
        })
      ).status,
    ).toBe(400);
  });
});

describe('one-stage promotion and automatic following PR', () => {
  it('promotes selected development work together through every stage and stops at production', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput);
    const prefix = `/pipelines/${pipeline.id}`;
    const items = await Promise.all(
      ['AUTO-1', 'AUTO-2'].map((key) =>
        call(
          prefix + '/items',
          {
            key,
            title: 'Automatically advance selected work',
            type: 'feature',
          },
          'developer',
        ),
      ),
    );
    const itemIds = items.map((result) => result.data.id);
    const advance = (sourceIndex: number, ids = itemIds, role = 'admin') =>
      call(prefix + '/advance', { itemIds: ids, sourceIndex }, role);
    expect((await advance(-1, itemIds, 'developer')).status).toBe(200);
    let board = (await call(prefix)).data;
    expect(
      board.items.map((item: WorkItem) => [item.stageIndex, item.status]),
    ).toEqual([
      [0, 'ready'],
      [0, 'ready'],
    ]);
    expect(board.promotions).toHaveLength(1);
    expect(board.promotions[0]).toMatchObject({
      targetIndex: 1,
      itemIds,
      status: 'awaiting_merge',
    });
    // A PR containing a group must never move just one of its work items.
    expect((await advance(0, [itemIds[0]])).status).toBe(409);
    expect((await advance(0, itemIds, 'developer')).status).toBe(403);
    expect((await advance(0)).status).toBe(200);
    board = (await call(prefix)).data;
    expect(board.items.every((item: WorkItem) => item.stageIndex === 1)).toBe(
      true,
    );
    expect(
      new Set(board.items.map((item: WorkItem) => item.commitSha)).size,
    ).toBe(1);
    expect(
      board.promotions.find((job: Promotion) => job.targetIndex === 1).status,
    ).toBe('completed');
    expect(
      board.promotions.find((job: Promotion) => job.targetIndex === 2),
    ).toMatchObject({ itemIds, status: 'awaiting_merge' });
    expect((await advance(1)).status).toBe(200);
    board = (await call(prefix)).data;
    expect(board.items.every((item: WorkItem) => item.stageIndex === 2)).toBe(
      true,
    );
    expect(board.promotions).toHaveLength(2);
    expect(
      board.promotions.every((job: Promotion) => job.status === 'completed'),
    ).toBe(true);
    expect((await advance(2)).status).toBe(400);
    // The last merge releases the pipeline lock.
    expect((await call(prefix + '/active', { active: false })).status).toBe(
      200,
    );
  });

  it('preflights ownership, duplicates and stages without advancing unrelated work', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput);
    const prefix = `/pipelines/${pipeline.id}`;
    const { data: item } = await call(prefix + '/items', {
      key: 'AUTO-3',
      title: 'Administrator owned work',
      type: 'task',
    });
    const advance = (sourceIndex: number, ids = [item.id], role = 'admin') =>
      call(prefix + '/advance', { itemIds: ids, sourceIndex }, role);
    expect((await advance(-1, [item.id], 'developer')).status).toBe(403);
    expect((await advance(-1, [item.id, item.id])).status).toBe(400);
    expect((await advance(0)).status).toBe(409);
    expect((await advance(-2)).status).toBe(400);
    expect((await call(prefix)).data.items[0].status).toBe('in_progress');
    expect((await advance(-1)).status).toBe(200);
    // Queued, running and conflict jobs must not be merged by Promote.
    const pk = `P#${pipeline.id}`;
    let job = (await list<Promotion>(pk, 'PROMO#'))[0];
    await save(
      pk,
      `PROMO#${job.id}`,
      { ...job, status: 'conflict', version: job.version + 1 },
      job.version,
    );
    expect((await advance(0)).status).toBe(409);
    expect((await call(prefix)).data.items[0].stageIndex).toBe(0);
  });

  it('prepares a missing next-stage PR for previously synced work', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput);
    const prefix = `/pipelines/${pipeline.id}`;
    const { data: item } = await call(prefix + '/items', {
      key: 'AUTO-4',
      title: 'Previously synced work',
      type: 'task',
    });
    await call(`${prefix}/items/${item.id}/sync`, { prNumber: 12 });
    expect(
      (await call(prefix + '/advance', { itemIds: [item.id], sourceIndex: 0 }))
        .status,
    ).toBe(200);
    const board = (await call(prefix)).data;
    expect(board.items[0].stageIndex).toBe(0);
    expect(board.promotions[0]).toMatchObject({
      targetIndex: 1,
      status: 'awaiting_merge',
    });
    expect(
      (await call(prefix + '/advance', { itemIds: [item.id], sourceIndex: 0 }))
        .status,
    ).toBe(200);
    expect((await call(prefix)).data.items[0].stageIndex).toBe(1);
  });
});

describe('creating work on behalf of pipeline members', () => {
  const input = {
    key: 'OWN-1',
    title: 'Work assigned by a release manager',
    type: 'task',
  };
  it('assigns another member as owner while recording the creator in activity', async () => {
    const { data: pipeline } = await call('/pipelines', pipelineInput);
    const prefix = `/pipelines/${pipeline.id}`;
    const { status, data: item } = await call(prefix + '/items', {
      ...input,
      ownerEmail: 'DEVELOPER@example.com',
    });
    expect(status).toBe(201);
    expect(item).toMatchObject({
      ownerEmail: 'developer@example.com',
      ownerId: 'demo-dev',
      status: 'in_progress',
    });
    expect(item.branch).toMatch(/^work\/\d{6,}$/);
    const event = (await call(prefix)).data.activity.find(
      (event: { message: string }) => event.message.includes(item.branch),
    );
    expect(event).toMatchObject({ actor: 'admin@example.com' });
    expect(event.message).toContain('for developer@example.com');
    // The assigned member has the same development controls as a self-created item.
    expect(
      (await call(`${prefix}/items/${item.id}/discard`, {}, 'developer'))
        .status,
    ).toBe(200);
  });

  it('allows a delegated release manager to assign members only within that pipeline', async () => {
    const members = ['developer@example.com', 'teammate@example.com'];
    const { data: pipeline } = await call('/pipelines', {
      ...pipelineInput,
      members,
    });
    const prefix = `/pipelines/${pipeline.id}`;
    expect(
      (
        await call(
          prefix + '/items',
          { ...input, ownerEmail: members[1] },
          'developer',
        )
      ).status,
    ).toBe(403);
    await call(prefix + '/members', {
      members,
      releaseManagers: [members[0]],
      version: pipeline.version,
    });
    const result = await call(
      prefix + '/items',
      { ...input, ownerEmail: members[1] },
      'developer',
    );
    expect(result.status).toBe(201);
    expect(result.data).toMatchObject({
      ownerEmail: members[1],
      ownerId: `invited:${members[1]}`,
    });
    expect(
      (
        await call(
          prefix + '/items',
          { ...input, ownerEmail: 'outsider@example.com' },
          'developer',
        )
      ).status,
    ).toBe(400);
    const { data: other } = await call('/pipelines', {
      ...pipelineInput,
      members,
    });
    expect(
      (
        await call(
          `/pipelines/${other.id}/items`,
          { ...input, ownerEmail: members[1] },
          'developer',
        )
      ).status,
    ).toBe(403);
    expect(
      (await call(prefix + '/items', { ...input, ownerEmail: 'invalid' }))
        .status,
    ).toBe(400);
    expect((await call(prefix)).data.items).toHaveLength(1);
  });

  it('preserves ownership across the first sign-in or a change of identity provider', async () => {
    const email = 'developer@example.com';
    const existing = (await get<
      import('../src/shared/types.js').RegisteredUser
    >('ORG', `USER#${email}`))!;
    await save(
      'ORG',
      `USER#${email}`,
      {
        ...existing,
        id: `invited:${email}`,
        pendingSignIn: true,
        version: existing.version + 1,
      },
      existing.version,
    );
    const { data: pipeline } = await call('/pipelines', pipelineInput);
    const prefix = `/pipelines/${pipeline.id}`;
    const { data: item } = await call(prefix + '/items', {
      ...input,
      ownerEmail: email,
    });
    expect(item.ownerId).toBe(`invited:${email}`);
    // Signing in replaces the directory ID; email ownership remains valid.
    expect(
      (
        await call(
          prefix + '/advance',
          { itemIds: [item.id], sourceIndex: -1 },
          'developer',
        )
      ).status,
    ).toBe(200);
    expect(
      (await get<import('../src/shared/types.js').RegisteredUser>(
        'ORG',
        `USER#${email}`,
      ))!.id,
    ).toBe('demo-dev');
    expect((await call(prefix)).data.items[0]).toMatchObject({
      ownerEmail: email,
      status: 'ready',
    });
  });

  it('keeps developers as owners by default and prevents them assigning another member', async () => {
    const { data: pipeline } = await call('/pipelines', {
      ...pipelineInput,
      members: ['developer@example.com', 'another@example.com'],
    });
    const prefix = `/pipelines/${pipeline.id}`;
    expect(
      (await call(prefix + '/items', input, 'developer')).data.ownerEmail,
    ).toBe('developer@example.com');
    expect(
      (
        await call(
          prefix + '/items',
          { ...input, ownerEmail: 'another@example.com' },
          'developer',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(prefix + '/items', {
          ...input,
          ownerEmail: 'outsider@example.com',
        })
      ).status,
    ).toBe(400);
  });
});

describe('GitHub reconciliation API', () => {
  it('allows only release managers to reconcile and acknowledge, while members can read alerts', async () => {
    const { data: p } = await call('/pipelines', pipelineInput),
      prefix = `/pipelines/${p.id}`,
      pk = `P#${p.id}`;
    expect(
      (await call(prefix + '/reconcile-github', {}, 'developer')).status,
    ).toBe(403);
    expect((await call(prefix + '/reconcile-github', {})).data).toEqual({
      simulated: true,
    });
    const state: GithubState = {
      heads: {},
      checkedAt: new Date().toISOString(),
      version: 1,
      alerts: [
        {
          key: 'movement',
          kind: 'branch_moved',
          message: 'Review stage branch movement.',
          createdAt: '',
        },
        {
          key: 'closed',
          kind: 'pr_closed',
          message: 'PR closed.',
          createdAt: '',
        },
      ],
    };
    await save(pk, 'GITHUB', state);
    expect(
      (await call(prefix, undefined, 'developer')).data.github.alerts,
    ).toHaveLength(2);
    expect(
      (
        await call(
          prefix + '/github-alerts/acknowledge',
          { key: 'movement' },
          'developer',
        )
      ).status,
    ).toBe(403);
    expect(
      (await call(prefix + '/github-alerts/acknowledge', { key: 'closed' }))
        .status,
    ).toBe(404);
    expect(
      (await call(prefix + '/github-alerts/acknowledge', { key: 'movement' }))
        .status,
    ).toBe(200);
    expect(
      (await get<GithubState>(pk, 'GITHUB'))?.alerts[0].acknowledgedAt,
    ).toBeTruthy();
    expect(
      (await call(prefix)).data.activity.some((a: { message: string }) =>
        a.message.includes('Acknowledged GitHub'),
      ),
    ).toBe(true);
  });
});

it('simulates administrator installation discovery without changing pipelines', async () => {
  const before = await call('/pipelines');
  expect(
    await call('/github/installation', { repository: 'demo/repo' }),
  ).toEqual({ status: 200, data: { installationId: 1, simulated: true } });
  expect(
    (
      await call(
        '/github/installation',
        { repository: 'demo/repo' },
        'developer',
      )
    ).status,
  ).toBe(403);
  expect(
    (await call('/github/installation', { repository: 'invalid' })).status,
  ).toBe(400);
  expect(await call('/pipelines')).toEqual(before);
});
