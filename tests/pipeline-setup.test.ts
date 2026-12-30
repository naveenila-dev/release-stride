import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  repo: vi.fn(),
  branch: vi.fn(),
  createRef: vi.fn(),
  save: vi.fn(),
  reconcile: vi.fn(),
  installation: vi.fn(),
  client: vi.fn(),
  app: vi.fn(),
  configured: true,
  role: 'admin',
}));
vi.mock('../src/server/config.js', () => ({
  demo: false,
  config: async () => ({
    githubAppId: mocks.configured ? '123' : '',
    githubPrivateKey: mocks.configured ? 'private-key' : '',
  }),
}));
vi.mock('../src/server/auth.js', () => ({
  currentUser: async () => ({
    id: 'admin',
    email: 'admin@example.com',
    role: mocks.role,
  }),
  authRoute: vi.fn(),
}));
vi.mock('../src/server/store.js', async (original) => ({
  ...(await original<typeof import('../src/server/store.js')>()),
  list: async () => [],
  save: mocks.save,
}));
vi.mock('../src/server/reconciliation.js', () => ({
  reconcileGithub: mocks.reconcile,
}));
vi.mock('@octokit/rest', () => ({
  Octokit: class {
    constructor(options: unknown) {
      mocks.client(options);
    }
    apps = {
      getRepoInstallation: mocks.installation,
      getAuthenticated: mocks.app,
    };
    repos = { get: mocks.repo, getBranch: mocks.branch };
    git = { createRef: mocks.createRef };
  },
}));
import { api } from '../src/server/api.js';

const input = {
  name: 'First pipeline',
  repository: 'example/repo',
  installationId: 123,
  members: ['admin@example.com'],
  stages: [
    { name: 'Development', branch: 'dev' },
    { name: 'Production', branch: 'main' },
  ],
};
const create = () =>
  api(
    new Request('http://localhost:5173/api/pipelines', {
      method: 'POST',
      headers: {
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
      },
      body: JSON.stringify(input),
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  mocks.role = 'admin';
  mocks.configured = true;
  mocks.save.mockResolvedValue(undefined);
  mocks.repo.mockResolvedValue({
    data: {
      full_name: input.repository,
      allow_squash_merge: true,
      allow_merge_commit: false,
      allow_rebase_merge: false,
    },
  });
  mocks.branch.mockResolvedValue({ data: { commit: { sha: 'a'.repeat(40) } } });
});

it('returns setup recovery to the administrator without persisting a failed pipeline', async () => {
  mocks.repo.mockRejectedValue({
    status: 404,
    message: 'private-token',
    response: { data: 'private-payload' },
  });
  const response = await create();
  expect(response.status).toBe(400);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const data = await response.json();
  expect(data.error).toContain('App installation ID');
  expect(JSON.stringify(data)).not.toContain('private-');
  expect(mocks.branch).not.toHaveBeenCalled();
  expect(mocks.createRef).not.toHaveBeenCalled();
  expect(mocks.reconcile).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

it('enforces administrator access before checking GitHub', async () => {
  mocks.role = 'developer';
  expect((await create()).status).toBe(403);
  expect(mocks.repo).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

it('saves a verified pipeline after reconciliation without changing existing branches', async () => {
  const response = await create();
  expect(response.status).toBe(201);
  expect(mocks.reconcile).toHaveBeenCalledOnce();
  expect(mocks.save).toHaveBeenCalledWith(
    'ORG',
    expect.stringMatching(/^PIPELINE#/),
    expect.objectContaining(input),
  );
  expect(mocks.createRef).not.toHaveBeenCalled();
});

const preflight = (data: unknown = input, origin = 'http://localhost:5173') =>
  api(
    new Request('http://localhost:5173/api/pipelines/preflight', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    }),
  );

it('previews the source of each missing branch without saving or returning GitHub response data', async () => {
  const stages = [
    { name: 'Integration', branch: 'integration' },
    { name: 'QA', branch: 'qa' },
    ...input.stages,
  ];
  mocks.branch.mockImplementation(async ({ branch }) => {
    if (branch !== 'main' && branch !== 'dev') throw { status: 404 };
    return { data: { commit: { sha: 'private-sha' } } };
  });
  const { repository, installationId } = input;
  const response = await preflight({ repository, installationId, stages });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({
    simulated: false,
    branches: [
      { branch: 'integration', sourceBranch: 'qa' },
      { branch: 'qa', sourceBranch: 'dev' },
      { branch: 'dev', sourceBranch: null },
      { branch: 'main', sourceBranch: null },
    ],
  });
  expect(mocks.createRef).not.toHaveBeenCalled();
  expect(mocks.reconcile).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

it('rejects unauthorized, cross-origin and invalid preflight requests before reading GitHub', async () => {
  mocks.role = 'developer';
  expect((await preflight()).status).toBe(403);
  mocks.role = 'admin';
  expect((await preflight(input, 'https://other.example')).status).toBe(403);
  for (const patch of [
    { installationId: 0 },
    { repository: 'invalid' },
    { stages: [input.stages[0]] },
    { stages: [input.stages[0], input.stages[0]] },
    { stages: [input.stages[0], { name: 'Production', branch: 'main.lock' }] },
  ]) {
    expect((await preflight({ ...input, ...patch })).status).toBe(400);
  }
  expect(mocks.client).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

it.each([
  [404, 400, 'existing base branch'],
  [403, 502, 'approved repository permissions'],
  [429, 502, 'rate limited'],
])(
  'reports a blocked stage plan after a branch read returns %s',
  async (status, httpStatus, guidance) => {
    mocks.branch.mockRejectedValue({ status, message: 'private-upstream' });
    const response = await preflight();
    expect(response.status).toBe(httpStatus);
    const data = await response.json();
    expect(data.error).toContain(guidance);
    expect(data.error).not.toContain('private-upstream');
    expect(mocks.createRef).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  },
);

it('rejects a malformed successful branch response without classifying it as missing', async () => {
  mocks.branch.mockResolvedValueOnce({ data: { commit: {} } });
  const response = await preflight();
  expect(response.status).toBe(502);
  expect((await response.json()).error).toContain(
    'incomplete response for stage branch',
  );
  expect(mocks.createRef).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

it('rereads the repository and preserves a branch created concurrently after a successful plan', async () => {
  mocks.branch.mockRejectedValueOnce({ status: 404 });
  const response = await preflight();
  expect(response.status).toBe(200);
  expect((await response.json()).branches[0]).toEqual({
    branch: 'dev',
    sourceBranch: 'main',
  });
  expect((await create()).status).toBe(201);
  expect(mocks.repo).toHaveBeenCalledTimes(2);
  expect(mocks.createRef).not.toHaveBeenCalled();
});

it('blocks creation if settings change after preflight', async () => {
  expect((await preflight()).status).toBe(200);
  mocks.repo.mockResolvedValue({
    data: {
      full_name: input.repository,
      allow_squash_merge: true,
      allow_merge_commit: true,
      allow_rebase_merge: false,
    },
  });
  const response = await create();
  expect(response.status).toBe(400);
  expect((await response.json()).error).toContain('allow only squash merging');
  expect(mocks.createRef).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

const lookup = (
  repository = input.repository,
  origin = 'http://localhost:5173',
) =>
  api(
    new Request('http://localhost:5173/api/github/installation', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ repository }),
    }),
  );

it('finds the configured App installation without saving state or creating branches', async () => {
  mocks.installation.mockResolvedValue({
    data: { id: 456, suspended_at: null, access_tokens_url: 'private-url' },
  });
  const response = await lookup();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({
    installationId: 456,
    simulated: false,
  });
  expect(mocks.installation).toHaveBeenCalledWith({
    owner: 'example',
    repo: 'repo',
  });
  expect(mocks.client).toHaveBeenCalledWith({
    authStrategy: expect.any(Function),
    auth: { appId: '123', privateKey: 'private-key' },
    request: { timeout: 5000 },
  });
  expect(mocks.repo).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.createRef).not.toHaveBeenCalled();
  expect(mocks.reconcile).not.toHaveBeenCalled();
});

it('rejects unauthorized, cross-origin and invalid repository lookups before contacting GitHub', async () => {
  mocks.role = 'developer';
  expect((await lookup()).status).toBe(403);
  mocks.role = 'admin';
  expect((await lookup(input.repository, 'https://evil.example')).status).toBe(
    403,
  );
  for (const repository of [
    'https://github.com/example/repo',
    'owner/repo/extra',
    '',
  ])
    expect((await lookup(repository)).status).toBe(400);
  expect(mocks.installation).not.toHaveBeenCalled();
});

it.each([
  [404, 404, 'selected repositories'],
  [401, 503, 'githubPrivateKey'],
  [403, 502, 'rate limits'],
  [429, 502, 'rate limits'],
  [500, 502, 'retry'],
])(
  'gives safe recovery for lookup failure %s',
  async (status, expected, guidance) => {
    mocks.installation.mockRejectedValue({
      status,
      message: 'private-token',
      response: { data: 'private-payload' },
    });
    const response = await lookup();
    expect(response.status).toBe(expected);
    const data = await response.json();
    expect(data.error).toContain(guidance);
    expect(JSON.stringify(data)).not.toContain('private-');
    expect(mocks.save).not.toHaveBeenCalled();
  },
);

it.each([
  { id: 123, suspended_at: '2026-01-01' },
  { id: 0 },
  { id: -1 },
  { id: 1.5 },
  {},
])('rejects suspended or malformed installations: %j', async (data) => {
  mocks.installation.mockResolvedValue({ data });
  expect((await lookup()).status).toBe(data.suspended_at ? 409 : 502);
  expect(mocks.save).not.toHaveBeenCalled();
});

const appGuide = () =>
  api(new Request('http://localhost:5173/api/github/app-installation'));

it('resolves only the configured repository App to a GitHub installation link', async () => {
  mocks.app.mockResolvedValue({
    data: {
      id: 123,
      slug: 'example-release-app',
      html_url: 'https://evil.example',
      client_secret: 'private-secret',
    },
  });
  const response = await appGuide();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({
    simulated: false,
    installationUrl:
      'https://github.com/apps/example-release-app/installations/new',
  });
  expect(mocks.client).toHaveBeenCalledWith({
    authStrategy: expect.any(Function),
    auth: { appId: '123', privateKey: 'private-key' },
    request: { timeout: 5000 },
  });
  expect(mocks.installation).not.toHaveBeenCalled();
  expect(mocks.repo).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.createRef).not.toHaveBeenCalled();
});

it('requires administrator access and configured repository App credentials for installation guidance', async () => {
  mocks.role = 'developer';
  expect((await appGuide()).status).toBe(403);
  mocks.role = 'admin';
  mocks.configured = false;
  const response = await appGuide();
  expect(response.status).toBe(503);
  expect((await response.json()).error).toContain('register:github');
  expect(mocks.app).not.toHaveBeenCalled();
});

it.each([
  null,
  { id: 456, slug: 'other-app' },
  { id: 123 },
  { id: 123, slug: '../private-app' },
  { id: 123, slug: 'app?redirect=evil' },
  { id: 123, slug: 'a'.repeat(101) },
])(
  'rejects invalid App identity without returning provider content: %j',
  async (data) => {
    mocks.app.mockResolvedValue({ data });
    const response = await appGuide();
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain('configured App identity');
  },
);

it.each([401, 403, 429, 500])(
  'provides safe, retryable App guidance failure for %s',
  async (status) => {
    mocks.app.mockRejectedValue({
      status,
      message: 'private-token',
      response: { data: 'private-payload' },
    });
    const response = await appGuide();
    expect(response.status).toBe(status === 401 ? 503 : 502);
    const data = await response.json();
    expect(data.error).toContain('retry');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);
