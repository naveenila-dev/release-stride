import { beforeEach, expect, it, vi } from 'vitest';
import type { IntegrationHealth, Pipeline } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  get: vi.fn(),
  app: vi.fn(),
  repo: vi.fn(),
  webhook: vi.fn(),
  deliveries: vi.fn(),
  branch: vi.fn(),
  protection: vi.fn(),
  rules: vi.fn(),
  role: 'admin',
  email: 'manager@example.com',
}));
vi.mock('../src/server/config.js', () => ({
  demo: false,
  config: mocks.config,
}));
vi.mock('../src/server/store.js', async (original) => ({
  ...(await original<typeof import('../src/server/store.js')>()),
  get: mocks.get,
}));
vi.mock('../src/server/auth.js', () => ({
  currentUser: async () => ({
    id: 'user',
    email: mocks.email,
    role: mocks.role,
  }),
  authRoute: vi.fn(),
}));
vi.mock('@octokit/rest', () => ({
  Octokit: class {
    apps = {
      getInstallation: mocks.app,
      getWebhookConfigForApp: mocks.webhook,
      listWebhookDeliveries: mocks.deliveries,
    };
    repos = {
      get: mocks.repo,
      getBranch: mocks.branch,
      getBranchProtection: mocks.protection,
      getBranchRules: mocks.rules,
    };
  },
}));
import { integrationHealth } from '../src/server/integration-health.js';
import { api } from '../src/server/api.js';
const pipeline: Pipeline = {
  id: 'private-pipeline',
  name: 'private-name',
  repository: 'private-owner/private-repo',
  installationId: 12345,
  stages: [
    { name: 'Internal', branch: 'private-dev' },
    { name: 'Production', branch: 'private-main' },
  ],
  members: ['manager@example.com'],
  releaseManagers: ['manager@example.com'],
  active: false,
  createdAt: '',
  version: 1,
};
const read = () => integrationHealth(pipeline);
const check = (data: IntegrationHealth, id: string) =>
  data.checks.find((row) => row.id === id)!;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.role = 'admin';
  mocks.email = 'manager@example.com';
  delete process.env.WEBHOOK_QUEUE_URL;
  mocks.config.mockResolvedValue({
    appUrl: 'https://private-app.example.com',
    githubAppId: 'private-app',
    githubPrivateKey: 'private-key',
    githubWebhookSecret: 'private-secret',
    githubClientSecret: 'private-oauth',
  });
  mocks.webhook.mockResolvedValue({
    data: {
      url: 'https://private-app.example.com/api/webhooks/github',
      content_type: 'json',
      insecure_ssl: '0',
      secret: 'private-masked-secret',
    },
  });
  mocks.deliveries.mockResolvedValue({ data: [] });
  mocks.protection.mockResolvedValue({
    data: {
      url: 'private-protection-url',
      required_pull_request_reviews: { required_approving_review_count: 1 },
      required_status_checks: { contexts: ['private-check'] },
    },
  });
  mocks.rules.mockResolvedValue({ data: [], headers: {} });
  mocks.app.mockResolvedValue({
    data: {
      suspended_at: null,
      permissions: {
        contents: 'write',
        pull_requests: 'write',
        administration: 'write',
        metadata: 'read',
        checks: 'read',
        statuses: 'read',
      },
      events: ['push', 'pull_request', 'delete'],
    },
  });
  mocks.repo.mockResolvedValue({
    data: {
      id: 9876,
      full_name: pipeline.repository,
      archived: false,
      disabled: false,
      allow_squash_merge: true,
      allow_merge_commit: false,
      allow_rebase_merge: false,
    },
  });
  mocks.branch.mockImplementation(async ({ branch }) => ({
    data: { name: branch, protected: true, commit: { sha: 'private-commit' } },
  }));
  mocks.get.mockImplementation(async (_pk: string, sk: string) =>
    sk === `PIPELINE#${pipeline.id}` ? pipeline : undefined,
  );
});

it('diagnoses missing queue configuration and never exports the configured queue URL', async () => {
  const missing = await read();
  expect(check(missing, 'webhook-queue')).toMatchObject({
    status: 'failed',
    detail: expect.stringContaining('Deploy the CDK stack'),
  });
  process.env.WEBHOOK_QUEUE_URL =
    'https://private-queue.example/private-account/private-queue.fifo';
  const configured = await read();
  expect(check(configured, 'webhook-queue')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining(
      'does not verify queue access or processor execution',
    ),
  });
  expect(JSON.stringify(configured)).not.toContain('private-');
  process.env.WEBHOOK_QUEUE_URL = ' ';
  expect(check(await read(), 'webhook-queue').status).toBe('failed');
});

it('checks approved installation permissions and every configured branch with bounded read requests', async () => {
  const data = await read();
  expect(check(data, 'installation').status).toBe('passed');
  expect(check(data, 'repository').status).toBe('passed');
  expect(check(data, 'merge-settings').status).toBe('passed');
  for (const id of ['branch-protection-1', 'branch-protection-2']) {
    expect(check(data, id)).toMatchObject({
      status: 'passed',
      detail: expect.stringContaining('does not verify required reviews'),
    });
  }
  expect(check(data, 'permission-checks').status).toBe('passed');
  expect(check(data, 'permission-deployments').status).toBe('warning');
  expect(check(data, 'permission-actions').status).toBe('warning');
  expect(mocks.app).toHaveBeenCalledWith({
    installation_id: 12345,
    request: { timeout: 4000 },
  });
  expect(mocks.webhook).toHaveBeenCalledWith({ request: { timeout: 4000 } });
  expect(mocks.deliveries).toHaveBeenCalledWith({
    per_page: 20,
    request: { timeout: 4000 },
  });
  for (const id of ['webhook-url', 'webhook-format', 'webhook-ssl'])
    expect(check(data, id).status).toBe('passed');
  expect(check(data, 'webhook-url').detail).toContain(
    'does not prove delivery',
  );
  expect(mocks.branch.mock.calls.map(([arg]) => arg.branch)).toEqual([
    'private-dev',
    'private-main',
  ]);
  expect(
    mocks.branch.mock.calls.every(([arg]) => arg.request.timeout === 4000),
  ).toBe(true);
  expect(check(data, 'webhook-delivery')).toMatchObject({
    status: 'unknown',
    detail: expect.stringContaining('Manual reconciliation does not prove'),
  });
  expect(JSON.stringify(data)).not.toContain('private-');
});

it('recognizes approved deployment tracking permissions', async () => {
  mocks.app.mockResolvedValue({
    data: { permissions: { deployments: 'read', actions: 'write' } },
  });
  const data = await read();
  expect(check(data, 'permission-deployments').status).toBe('passed');
  expect(check(data, 'permission-actions').status).toBe('passed');
});

it('reports GitHub delivery failure independently of recorded signed processing', async () => {
  mocks.deliveries.mockResolvedValue({
    data: [
      {
        installation_id: pipeline.installationId,
        repository_id: 9876,
        event: 'push',
        delivered_at: '2026-12-25T00:00:00Z',
        status_code: 401,
        status: 'private-upstream',
        guid: 'private-guid',
      },
    ],
  });
  mocks.get.mockImplementation(async () => undefined);
  const data = await read();
  expect(check(data, 'github-webhook-delivery')).toMatchObject({
    status: 'failed',
    detail: expect.stringContaining('secrets match'),
  });
  expect(check(data, 'webhook-delivery').status).toBe('unknown');
  expect(JSON.stringify(data)).not.toContain('private-');
});

it.each([401, 403, 404, 429, 500])(
  'keeps other health checks when delivery summaries cannot be read (%s)',
  async (status) => {
    mocks.deliveries.mockRejectedValue({
      status,
      message: 'private-upstream',
      response: { data: 'private-body' },
    });
    const data = await read();
    expect(check(data, 'github-webhook-delivery')).toMatchObject({
      status: 'unknown',
      detail: expect.stringContaining('Inspect Recent deliveries manually'),
    });
    for (const id of [
      'installation',
      'repository',
      'webhook-url',
      'branch-1',
      'branch-2',
    ])
      expect(check(data, id).status).toBe('passed');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it('does not match deliveries against an unreadable or changed repository identity', async () => {
  mocks.deliveries.mockResolvedValue({
    data: [
      {
        installation_id: pipeline.installationId,
        repository_id: 9876,
        event: 'push',
        delivered_at: '2026-12-25T00:00:00Z',
        status_code: 200,
      },
    ],
  });
  mocks.repo.mockRejectedValueOnce({ status: 404 });
  expect(check(await read(), 'github-webhook-delivery').status).toBe('unknown');
  mocks.repo.mockResolvedValueOnce({
    data: { id: 9876, full_name: 'private-renamed/repo' },
  });
  expect(check(await read(), 'github-webhook-delivery').status).toBe('unknown');
});

it.each([
  'https://private-other.example.com/api/webhooks/github',
  'http://private-app.example.com/api/webhooks/github',
  'https://private-app.example.com/api/webhooks/github/',
  'https://private-app.example.com/api/webhooks/github?private-token=secret',
  'https://private-app.example.com/api/auth/callback/github',
  '',
])(
  'requires the exact webhook callback and redacts a mismatching URL (%s)',
  async (url) => {
    mocks.webhook.mockResolvedValue({
      data: {
        url,
        content_type: 'json',
        insecure_ssl: '0',
        secret: 'private-secret',
      },
    });
    const data = await read();
    expect(check(data, 'webhook-url')).toMatchObject({
      status: 'failed',
      detail: expect.stringContaining(
        'one webhook URL shared by its installations',
      ),
    });
    expect(check(data, 'webhook-format').status).toBe('passed');
    expect(check(data, 'webhook-delivery').status).toBe('unknown');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it.each([
  '',
  undefined,
  'private-invalid',
  'ftp://private-app.example.com',
  'https://private-app.example.com/',
  'https://private-app.example.com/path',
  'https://private-app.example.com?token=secret',
  'https://user:password@private-app.example.com',
])(
  'does not infer a callback match from invalid appUrl (%s)',
  async (appUrl) => {
    mocks.config.mockResolvedValue({ ...(await mocks.config()), appUrl });
    const data = await read();
    expect(check(data, 'webhook-url')).toMatchObject({
      status: 'unknown',
      detail: expect.stringContaining('Set appUrl in Secrets Manager'),
    });
    expect(check(data, 'webhook-format').status).toBe('passed');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it('identifies incompatible webhook format and disabled SSL verification without changing settings', async () => {
  mocks.webhook.mockResolvedValue({
    data: {
      url: 'https://private-app.example.com/api/webhooks/github',
      content_type: 'form',
      insecure_ssl: 1,
    },
  });
  const data = await read();
  expect(check(data, 'webhook-url').status).toBe('passed');
  expect(check(data, 'webhook-format')).toMatchObject({
    status: 'failed',
    detail: expect.stringContaining('application/json'),
  });
  expect(check(data, 'webhook-ssl')).toMatchObject({
    status: 'failed',
    detail: expect.stringContaining('Enable SSL verification'),
  });
  expect(mocks.webhook).toHaveBeenCalledTimes(1);
});

it.each(['0', 0, '1', 1, undefined, 'unexpected'])(
  'handles SSL setting %s without treating unknown values as safe',
  async (insecure_ssl) => {
    mocks.webhook.mockResolvedValue({ data: { insecure_ssl } });
    const data = await read();
    expect(check(data, 'webhook-ssl').status).toBe(
      insecure_ssl === '0' || insecure_ssl === 0
        ? 'passed'
        : insecure_ssl === '1' || insecure_ssl === 1
          ? 'failed'
          : 'unknown',
    );
    expect(check(data, 'webhook-url').status).toBe('unknown');
    expect(check(data, 'webhook-format').status).toBe('unknown');
  },
);

it.each([401, 403, 404, 429, 500])(
  'retains independent health results when webhook configuration is unavailable (%s)',
  async (status) => {
    mocks.webhook.mockRejectedValue({
      status,
      message: 'private-token',
      response: { data: { secret: 'private-secret' } },
    });
    const data = await read();
    for (const id of ['webhook-url', 'webhook-format', 'webhook-ssl']) {
      expect(check(data, id)).toMatchObject({
        status: 'unknown',
        detail: expect.stringContaining('Manually verify'),
      });
    }
    for (const id of ['installation', 'repository', 'branch-1', 'branch-2'])
      expect(check(data, id).status).toBe('passed');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it('does not contact GitHub for missing credentials and distinguishes OAuth from repository access', async () => {
  mocks.config.mockResolvedValue({
    githubClientId: 'oauth',
    githubClientSecret: 'secret',
  });
  const data = await read();
  expect(check(data, 'credentials').status).toBe('failed');
  expect(check(data, 'credentials').detail).toContain('OAuth sign-in');
  expect(check(data, 'webhook-secret').status).toBe('failed');
  expect(check(data, 'github-access').status).toBe('unknown');
  expect(mocks.app).not.toHaveBeenCalled();
  expect(mocks.repo).not.toHaveBeenCalled();
  expect(mocks.webhook).not.toHaveBeenCalled();
  expect(mocks.deliveries).not.toHaveBeenCalled();
  expect(mocks.protection).not.toHaveBeenCalled();
  expect(mocks.rules).not.toHaveBeenCalled();
});

it('reports suspension, reduced grants and missing event subscriptions without treating them as healthy', async () => {
  mocks.app.mockResolvedValue({
    data: {
      suspended_at: '2026-01-01',
      permissions: { contents: 'read', checks: 'write' },
      events: ['push'],
    },
  });
  const data = await read();
  expect(check(data, 'installation').status).toBe('failed');
  expect(check(data, 'permission-contents')).toMatchObject({
    status: 'failed',
    detail: expect.stringContaining('approve updated permissions'),
  });
  expect(check(data, 'permission-checks').status).toBe('passed');
  expect(check(data, 'permission-statuses').status).toBe('failed');
  expect(check(data, 'subscriptions').status).toBe('failed');
});

it.each([401, 404, 429, 500])(
  'keeps independent results and redacts upstream installation errors (%s)',
  async (status) => {
    mocks.app.mockRejectedValue({
      status,
      message: 'private-token',
      request: { headers: { authorization: 'private-key' } },
    });
    const data = await read();
    expect(check(data, 'installation').status).toBe(
      [401, 404].includes(status) ? 'failed' : 'unknown',
    );
    expect(check(data, 'repository').status).toBe('passed');
    expect(check(data, 'webhook-url').status).toBe('passed');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it('does not misreport unreadable branches as deleted when repository access fails', async () => {
  mocks.repo.mockRejectedValue({ status: 404, message: 'private-error' });
  mocks.branch.mockRejectedValue({ status: 404 });
  const data = await read();
  expect(check(data, 'repository').status).toBe('failed');
  expect(check(data, 'merge-settings').status).toBe('unknown');
  expect(check(data, 'branch-1').status).toBe('unknown');
  expect(check(data, 'branch-protection-1').status).toBe('unknown');
  expect(JSON.stringify(data)).not.toContain('private-');
});

it('distinguishes missing stage branches from successful reads and transient failures', async () => {
  mocks.branch
    .mockRejectedValueOnce({ status: 404 })
    .mockRejectedValueOnce({ status: 503 });
  const data = await read();
  expect(check(data, 'branch-1').status).toBe('failed');
  expect(check(data, 'branch-2').status).toBe('unknown');
  for (const id of ['branch-protection-1', 'branch-protection-2'])
    expect(check(data, id).status).toBe('unknown');
});

it('warns for each unprotected stage without inferring review/check requirements from nested provider data', async () => {
  mocks.branch.mockImplementation(async ({ branch }) => ({
    data: {
      name: branch,
      protected: false,
      protection: { required_status_checks: { contexts: ['private-check'] } },
      protection_url: 'private-url',
    },
  }));
  const data = await read();
  for (const id of ['branch-protection-1', 'branch-protection-2']) {
    expect(check(data, id)).toMatchObject({
      status: 'warning',
      detail: expect.stringContaining(
        'requiring pull requests, reviews and CI checks',
      ),
    });
    expect(check(data, id).detail).toContain(
      'Keep the App out of bypass lists',
    );
  }
  expect(JSON.stringify(data)).not.toContain('private-');
  expect(mocks.branch).toHaveBeenCalledTimes(2);
});

it.each([undefined, null, 'true', 'false', 0, 1])(
  'does not infer protection from a missing or malformed branch flag (%s)',
  async (protectedFlag) => {
    mocks.branch.mockImplementation(async ({ branch }) => ({
      data: { name: branch, protected: protectedFlag },
    }));
    const data = await read();
    for (const id of ['branch-protection-1', 'branch-protection-2'])
      expect(check(data, id).status).toBe('unknown');
  },
);

it.each([undefined, 'private-renamed-branch', 'PRIVATE-DEV'])(
  'does not attribute protection to a missing or redirected branch name (%s)',
  async (name) => {
    mocks.branch.mockResolvedValueOnce({ data: { name, protected: true } });
    const data = await read();
    expect(check(data, 'branch-protection-1').status).toBe('unknown');
    expect(check(data, 'branch-protection-2').status).toBe('passed');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it.each([401, 403, 404, 429, 500])(
  'retains independent protection results when a branch read fails (%s)',
  async (status) => {
    mocks.branch.mockRejectedValueOnce({ status, message: 'private-upstream' });
    const data = await read();
    expect(check(data, 'branch-protection-1').status).toBe('unknown');
    expect(check(data, 'branch-protection-2').status).toBe('passed');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it('does not trust protection when repository identity cannot be verified', async () => {
  for (const response of [
    { data: { full_name: 'private-other/repository' } },
    { data: {} },
  ]) {
    mocks.repo.mockResolvedValueOnce(response);
    const data = await read();
    for (const id of ['branch-protection-1', 'branch-protection-2'])
      expect(check(data, id).status).toBe('unknown');
  }
  mocks.repo.mockRejectedValueOnce({ status: 403 });
  expect(check(await read(), 'branch-protection-1').status).toBe('unknown');
});

it('keeps concurrent inspections independent and rereads protection on refresh', async () => {
  let completeFirst: (value: unknown) => void = () => {};
  mocks.branch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        completeFirst = resolve;
      }),
  );
  const first = read();
  await vi.waitFor(() => expect(mocks.branch).toHaveBeenCalledTimes(2));
  mocks.branch.mockImplementation(async ({ branch }) => ({
    data: { name: branch, protected: false },
  }));
  const second = await read();
  completeFirst({ data: { name: pipeline.stages[0].branch, protected: true } });
  expect(check(await first, 'branch-protection-1').status).toBe('passed');
  expect(check(second, 'branch-protection-1').status).toBe('warning');
  expect(check(await read(), 'branch-protection-1').status).toBe('warning');
});

it.each([
  { archived: true },
  { disabled: true },
  { allow_squash_merge: false },
  { allow_merge_commit: true },
  { allow_rebase_merge: true },
])('reports incompatible repository settings: %j', async (patch) => {
  mocks.repo.mockResolvedValue({
    data: {
      full_name: pipeline.repository,
      allow_squash_merge: true,
      allow_merge_commit: false,
      allow_rebase_merge: false,
      ...patch,
    },
  });
  expect(check(await read(), 'merge-settings').status).toBe('failed');
});

it('refuses a renamed or redirected repository identity', async () => {
  mocks.repo.mockResolvedValue({ data: { full_name: 'other/repository' } });
  expect(check(await read(), 'repository').status).toBe('failed');
});

it('does not infer success from missing merge settings', async () => {
  mocks.repo.mockResolvedValue({ data: { full_name: pipeline.repository } });
  expect(check(await read(), 'merge-settings').status).toBe('unknown');
});

it('leaves repository reads unknown on 403 because rate limits can also cause that response', async () => {
  mocks.repo.mockRejectedValue({ status: 403, message: 'private-rate-limit' });
  expect(check(await read(), 'repository').status).toBe('unknown');
});

it.each(['processing', 'processed', 'failed'] as const)(
  'reports signed webhook %s evidence separately from reconciliation',
  async (outcome) => {
    mocks.get.mockImplementation(async (_pk: string, sk: string) =>
      sk === 'WEBHOOK'
        ? {
            receiptId: 'private-receipt',
            outcome,
            event: 'push',
            receivedAt: '2026-01-01T00:00:00Z',
            finishedAt:
              outcome === 'processing' ? undefined : '2026-01-01T00:01:00Z',
            version: 1,
            payload: 'private-payload',
          }
        : sk === 'GITHUB'
          ? {
              checkedAt: '2026-01-01T00:02:00Z',
              alerts: [
                { kind: 'branch_deleted', message: 'private-branch' },
                { kind: 'branch_moved', acknowledgedAt: '2026-01-01' },
              ],
              version: 1,
            }
          : undefined,
    );
    const data = await read();
    expect(check(data, 'webhook-delivery').status).toBe(
      outcome === 'processing'
        ? 'warning'
        : outcome === 'failed'
          ? 'failed'
          : 'passed',
    );
    expect(data.reconciliation).toEqual({
      checkedAt: '2026-01-01T00:02:00Z',
      unacknowledgedAlerts: 1,
    });
    expect(check(data, 'reconciliation').status).toBe('warning');
    expect(data.webhook?.outcome).toBe(outcome);
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it('enforces pipeline-scoped manager access before any GitHub read, including inactive pipelines', async () => {
  const request = () =>
    api(
      new Request(
        `http://localhost:5173/api/pipelines/${pipeline.id}/integration-health`,
      ),
    );
  mocks.role = 'developer';
  mocks.email = 'outsider@example.com';
  expect((await request()).status).toBe(403);
  const member = {
    ...pipeline,
    members: ['manager@example.com', 'member@example.com'],
  };
  mocks.get.mockImplementation(async (_pk: string, sk: string) =>
    sk === `PIPELINE#${pipeline.id}` ? member : undefined,
  );
  mocks.email = 'member@example.com';
  expect((await request()).status).toBe(403);
  expect(mocks.app).not.toHaveBeenCalled();
  expect(mocks.webhook).not.toHaveBeenCalled();
  expect(mocks.deliveries).not.toHaveBeenCalled();
  expect(mocks.branch).not.toHaveBeenCalled();
  expect(mocks.protection).not.toHaveBeenCalled();
  expect(mocks.rules).not.toHaveBeenCalled();
  mocks.email = 'manager@example.com';
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  mocks.role = 'admin';
  mocks.email = 'admin@example.com';
  expect((await request()).status).toBe(200);
});

it('returns stage requirements through the authorized API and redacts provider rule details', async () => {
  mocks.protection.mockResolvedValue({ data: { url: 'private-url' } });
  mocks.rules.mockResolvedValue({
    headers: {},
    data: [
      {
        type: 'pull_request',
        ruleset_source: 'private-org',
        parameters: {
          required_approving_review_count: 2,
          require_code_owner_review: true,
          bypass_actors: ['private-actor'],
        },
      },
      {
        type: 'required_status_checks',
        parameters: {
          required_status_checks: [
            { context: 'private-check', integration_id: 123 },
          ],
        },
      },
      {
        type: 'workflows',
        parameters: {
          workflows: [
            {
              path: '.github/workflows/private-ci.yml',
              repository_id: 98765,
              ref: 'refs/heads/private-main',
            },
          ],
        },
      },
    ],
  });
  const response = await api(
    new Request(
      `http://localhost:5173/api/pipelines/${pipeline.id}/integration-health`,
    ),
  );
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(check(data, 'branch-reviews-1')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining(
      'At least 2 approving review(s) required by active branch rules',
    ),
  });
  expect(check(data, 'branch-checks-2')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining(
      'Named required status checks observed in active branch rules',
    ),
  });
  expect(check(data, 'branch-code-owners-1')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining(
      'Code-owner approval is required by active branch rules',
    ),
  });
  expect(check(data, 'branch-workflows-2')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining(
      'Required workflows observed in active branch rules',
    ),
  });
  expect(JSON.stringify(data)).not.toContain('private-');
  expect(JSON.stringify(data)).not.toContain('98765');
  for (const stage of pipeline.stages) {
    const args = {
      owner: 'private-owner',
      repo: 'private-repo',
      branch: stage.branch,
      request: { timeout: 4000 },
    };
    expect(mocks.protection).toHaveBeenCalledWith(args);
    expect(mocks.rules).toHaveBeenCalledWith({
      ...args,
      per_page: 100,
      page: 1,
    });
  }
});

it('reports the strongest observed review count and accepts modern classic check contexts', async () => {
  mocks.protection.mockResolvedValue({
    data: {
      url: 'private-url',
      required_pull_request_reviews: { required_approving_review_count: 3 },
      required_status_checks: { checks: [{ context: 'private-check' }] },
    },
  });
  mocks.rules.mockResolvedValue({
    data: [
      {
        type: 'pull_request',
        parameters: { required_approving_review_count: 1 },
      },
    ],
    headers: {},
  });
  const data = await read();
  expect(check(data, 'branch-reviews-1')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining(
      'At least 3 approving review(s) required by classic branch protection',
    ),
  });
  expect(check(data, 'branch-checks-1').status).toBe('passed');
});

it('keeps file-based approval and workflows separate from general approvals and status checks', async () => {
  mocks.protection.mockResolvedValue({
    data: {
      url: 'private-url',
      required_pull_request_reviews: {
        required_approving_review_count: 0,
        require_code_owner_reviews: true,
      },
      required_status_checks: { contexts: [], checks: [] },
    },
  });
  mocks.rules.mockResolvedValue({
    data: [
      {
        type: 'pull_request',
        parameters: {
          required_approving_review_count: 0,
          require_code_owner_review: false,
        },
      },
      {
        type: 'workflows',
        parameters: {
          workflows: [{ path: 'private-workflow.yml', repository_id: 123 }],
        },
      },
    ],
    headers: {},
  });
  const data = await read();
  expect(check(data, 'branch-reviews-1')).toMatchObject({
    status: 'warning',
    detail: expect.stringContaining('No positive approving-review count'),
  });
  expect(check(data, 'branch-checks-1')).toMatchObject({
    status: 'warning',
    detail: expect.stringContaining('No named required status checks'),
  });
  expect(check(data, 'branch-code-owners-1')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining('required by classic branch protection'),
  });
  expect(check(data, 'branch-workflows-1').status).toBe('passed');
  expect(JSON.stringify(data)).not.toContain('private-');
});

it.each([401, 403, 404, 429, 500])(
  'keeps failed requirement reads unknown and independent (%s)',
  async (status) => {
    mocks.protection.mockRejectedValueOnce({
      status,
      message: 'private-error',
    });
    mocks.rules.mockRejectedValueOnce({
      status,
      response: { data: 'private-body' },
    });
    const data = await read();
    for (const id of ['branch-reviews-1', 'branch-checks-1'])
      expect(check(data, id)).toMatchObject({
        status: 'unknown',
        detail: expect.stringContaining('including 404'),
      });
    for (const id of ['branch-code-owners-1', 'branch-workflows-1'])
      expect(check(data, id).status).toBe('unknown');
    for (const id of [
      'branch-reviews-2',
      'branch-checks-2',
      'repository',
      'branch-1',
    ])
      expect(check(data, id).status).toBe('passed');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it('retains positive requirements when the other protection system is unavailable', async () => {
  mocks.protection.mockRejectedValue({ status: 404 });
  mocks.rules.mockResolvedValue({
    data: [
      {
        type: 'pull_request',
        parameters: { required_approving_review_count: 1 },
      },
    ],
    headers: {},
  });
  let data = await read();
  expect(check(data, 'branch-reviews-1').status).toBe('passed');
  expect(check(data, 'branch-checks-1').status).toBe('unknown');
  mocks.protection.mockResolvedValue({
    data: {
      url: 'private-url',
      required_status_checks: { contexts: ['private-check'] },
    },
  });
  mocks.rules.mockRejectedValue({ status: 403 });
  data = await read();
  expect(check(data, 'branch-reviews-1').status).toBe('unknown');
  expect(check(data, 'branch-checks-1').status).toBe('passed');
});

it.each([
  {
    data: Array.from({ length: 100 }, () => ({ type: 'creation' })),
    headers: {},
  },
  { data: [], headers: { link: '<private-next>; rel="next"' } },
  {
    data: [
      { type: 'pull_request', parameters: {} },
      { type: 'required_status_checks', parameters: {} },
    ],
    headers: {},
  },
  { data: [null], headers: {} },
  { data: null, headers: {} },
])(
  'does not establish absence from partial or malformed rule evidence',
  async (rules) => {
    mocks.protection.mockResolvedValue({ data: { url: 'private-url' } });
    mocks.rules.mockResolvedValue(rules);
    const data = await read();
    for (const id of ['branch-reviews-1', 'branch-checks-1'])
      expect(check(data, id).status).toBe('unknown');
  },
);

it.each([
  null,
  {},
  {
    url: 'private-url',
    required_pull_request_reviews: {},
    required_status_checks: {},
  },
  {
    url: 'private-url',
    required_pull_request_reviews: { required_approving_review_count: '1' },
    required_status_checks: { contexts: [''] },
  },
])('keeps missing or malformed classic evidence unknown', async (classic) => {
  mocks.protection.mockResolvedValue({ data: classic });
  const data = await read();
  for (const id of ['branch-reviews-1', 'branch-checks-1'])
    expect(check(data, id).status).toBe('unknown');
});

it('skips requirements for unverified repository or stage identities', async () => {
  mocks.repo.mockResolvedValueOnce({
    data: { full_name: 'private-other/repo' },
  });
  let data = await read();
  expect(mocks.protection).not.toHaveBeenCalled();
  expect(mocks.rules).not.toHaveBeenCalled();
  expect(check(data, 'branch-reviews-1').status).toBe('unknown');
  expect(check(data, 'branch-conversation-resolution-1').status).toBe(
    'unknown',
  );
  mocks.branch.mockResolvedValueOnce({
    data: { name: 'private-redirect', protected: true },
  });
  data = await read();
  expect(mocks.protection).toHaveBeenCalledTimes(1);
  expect(mocks.rules).toHaveBeenCalledTimes(1);
  expect(check(data, 'branch-checks-1').status).toBe('unknown');
  expect(check(data, 'branch-conversation-resolution-1').status).toBe(
    'unknown',
  );
  expect(check(data, 'branch-checks-2').status).toBe('passed');
});

it('keeps concurrent requirement snapshots isolated and rereads after changes', async () => {
  let finish: (value: unknown) => void = () => {};
  mocks.protection.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = read();
  await vi.waitFor(() => expect(mocks.protection).toHaveBeenCalledTimes(2));
  mocks.protection.mockResolvedValue({ data: { url: 'private-url' } });
  mocks.rules.mockResolvedValue({
    data: [
      {
        type: 'workflows',
        parameters: {
          workflows: [{ path: 'private-workflow.yml', repository_id: 123 }],
        },
      },
    ],
    headers: {},
  });
  const second = await read();
  finish({
    data: {
      url: 'private-url',
      required_pull_request_reviews: {
        required_approving_review_count: 1,
        require_code_owner_reviews: true,
      },
      required_status_checks: { contexts: ['private-check'] },
    },
  });
  const firstSnapshot = await first;
  expect(check(firstSnapshot, 'branch-reviews-1').status).toBe('passed');
  expect(check(firstSnapshot, 'branch-code-owners-1').status).toBe('passed');
  expect(check(firstSnapshot, 'branch-workflows-1').status).toBe('warning');
  expect(check(second, 'branch-reviews-1').status).toBe('warning');
  expect(check(second, 'branch-code-owners-1').status).toBe('warning');
  expect(check(second, 'branch-workflows-1').status).toBe('passed');
  expect(check(await read(), 'branch-reviews-1').status).toBe('warning');
});

it('retains positive evidence on a full rules page without claiming the other requirement absent', async () => {
  mocks.protection.mockResolvedValue({ data: { url: 'private-url' } });
  mocks.rules.mockResolvedValue({
    headers: {},
    data: [
      {
        type: 'pull_request',
        parameters: { required_approving_review_count: 2 },
      },
      ...Array.from({ length: 99 }, () => ({ type: 'creation' })),
    ],
  });
  const data = await read();
  expect(check(data, 'branch-reviews-1').status).toBe('passed');
  expect(check(data, 'branch-checks-1').status).toBe('unknown');
});

it('bounds requirement reads to two calls per stage at the maximum pipeline size', async () => {
  const stages = Array.from({ length: 8 }, (_, index) => ({
    name: `Stage ${index}`,
    branch: `private-stage-${index}`,
  }));
  const data = await integrationHealth({ ...pipeline, stages });
  expect(mocks.protection).toHaveBeenCalledTimes(8);
  expect(mocks.rules).toHaveBeenCalledTimes(8);
  expect(
    data.checks.filter((row) =>
      /^branch-(reviews|checks|code-owners|workflows|stale-reviews|last-push|conversation-resolution)-/.test(
        row.id,
      ),
    ),
  ).toHaveLength(56);
});

it('reports workflows independently of classic reads and retains positive evidence on partial pages', async () => {
  mocks.protection.mockRejectedValue({ status: 404 });
  mocks.rules.mockResolvedValue({ headers: {}, data: [] });
  let data = await read();
  expect(check(data, 'branch-workflows-1').status).toBe('warning');
  expect(check(data, 'branch-code-owners-1').status).toBe('unknown');

  mocks.rules.mockResolvedValue({
    headers: { link: '<private-page>; rel="next"' },
    data: [
      {
        type: 'workflows',
        parameters: {
          workflows: [{ path: 'private-workflow.yml', repository_id: 123 }],
        },
      },
      { type: 'pull_request', parameters: { require_code_owner_review: true } },
    ],
  });
  data = await read();
  expect(check(data, 'branch-workflows-1').status).toBe('passed');
  expect(check(data, 'branch-code-owners-1').status).toBe('passed');
  expect(JSON.stringify(data)).not.toContain('private-');
});

it.each([
  { data: [], headers: { link: '<private-page>; rel="next"' } },
  {
    data: Array.from({ length: 100 }, () => ({ type: 'creation' })),
    headers: {},
  },
  {
    data: [
      {
        type: 'workflows',
        parameters: {
          workflows: [
            { path: '', repository_id: 123 },
            { path: 'private-workflow.yml' },
          ],
        },
      },
      {
        type: 'pull_request',
        parameters: { require_code_owner_review: 'false' },
      },
    ],
    headers: {},
  },
])(
  'keeps workflow and code-owner results unknown on partial or malformed rules reads',
  async (rules) => {
    mocks.protection.mockResolvedValue({ data: { url: 'private-url' } });
    mocks.rules.mockResolvedValue(rules);
    const data = await read();
    expect(check(data, 'branch-code-owners-1').status).toBe('unknown');
    expect(check(data, 'branch-workflows-1').status).toBe('unknown');
  },
);

it.each([
  { contexts: [], checks: [{ context: '' }] },
  { contexts: [null], checks: [] },
  { contexts: [], checks: 'private-malformed' },
  { contexts: 'private-malformed', checks: [] },
])(
  'does not let an empty check representation mask malformed evidence in the other',
  async (required_status_checks) => {
    mocks.protection.mockResolvedValue({
      data: { url: 'private-url', required_status_checks },
    });
    expect(check(await read(), 'branch-checks-1').status).toBe('unknown');
  },
);

it('reports provider approval counts without an arbitrary application maximum', async () => {
  mocks.protection.mockResolvedValue({
    data: {
      url: 'private-url',
      required_pull_request_reviews: { required_approving_review_count: 10 },
    },
  });
  expect(check(await read(), 'branch-reviews-1')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining('At least 10 approving review(s)'),
  });
});

it.each(['classic', 'rules'] as const)(
  'reports independent review freshness settings from %s through the API',
  async (source) => {
    mocks.protection.mockResolvedValue({
      data: { url: 'private-url', required_pull_request_reviews: null },
    });
    const flags = { require_last_push_approval: true };
    if (source === 'classic')
      mocks.protection.mockResolvedValue({
        data: {
          url: 'private-url',
          required_pull_request_reviews: {
            ...flags,
            dismiss_stale_reviews: false,
            required_approving_review_count: 0,
          },
        },
      });
    else
      mocks.rules.mockResolvedValue({
        data: [
          {
            type: 'pull_request',
            parameters: {
              ...flags,
              dismiss_stale_reviews_on_push: false,
              required_approving_review_count: 0,
            },
          },
        ],
        headers: {},
      });
    const response = await api(
      new Request(
        `http://localhost:5173/api/pipelines/${pipeline.id}/integration-health`,
      ),
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(check(data, 'branch-stale-reviews-1').status).toBe('warning');
    expect(check(data, 'branch-last-push-1')).toMatchObject({
      status: 'passed',
      detail: expect.stringContaining(
        source === 'classic'
          ? 'classic branch protection'
          : 'active branch rules',
      ),
    });
    expect(check(data, 'branch-reviews-1').status).toBe('warning');
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it('does not conflate stale-review dismissal with latest-push approval or a required review count', async () => {
  mocks.protection.mockResolvedValue({
    data: {
      url: 'private-url',
      required_pull_request_reviews: {
        dismiss_stale_reviews: true,
        require_last_push_approval: false,
        required_approving_review_count: 0,
      },
    },
  });
  const data = await read();
  expect(check(data, 'branch-stale-reviews-1')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining(
      'does not establish a positive required approval count',
    ),
  });
  expect(check(data, 'branch-last-push-1').status).toBe('warning');
  expect(check(data, 'branch-reviews-1').status).toBe('warning');
});

it.each([401, 403, 404, 429, 500])(
  'leaves review freshness unknown on denied or failed reads (%s)',
  async (status) => {
    mocks.protection.mockRejectedValue({ status, message: 'private-error' });
    mocks.rules.mockRejectedValue({ status, message: 'private-error' });
    const data = await read();
    for (const kind of ['stale-reviews', 'last-push'])
      expect(check(data, `branch-${kind}-1`)).toMatchObject({
        status: 'unknown',
        detail: expect.stringContaining('retry'),
      });
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it.each([undefined, null, 'true', 'false', 0, 1])(
  'does not treat missing or malformed freshness flags as disabled (%s)',
  async (flag) => {
    mocks.protection.mockResolvedValue({
      data: {
        url: 'private-url',
        required_pull_request_reviews: {
          dismiss_stale_reviews: flag,
          require_last_push_approval: flag,
        },
      },
    });
    mocks.rules.mockResolvedValue({
      data: [
        {
          type: 'pull_request',
          parameters: {
            dismiss_stale_reviews_on_push: flag,
            require_last_push_approval: flag,
          },
        },
      ],
      headers: {},
    });
    const data = await read();
    for (const kind of ['stale-reviews', 'last-push'])
      expect(check(data, `branch-${kind}-1`).status).toBe('unknown');
  },
);

it('requires complete evidence for absence and retains positive freshness evidence on partial rules pages', async () => {
  mocks.protection.mockRejectedValue({ status: 404 });
  mocks.rules.mockResolvedValue({ data: [], headers: {} });
  for (const kind of ['stale-reviews', 'last-push'])
    expect(check(await read(), `branch-${kind}-1`).status).toBe('unknown');
  mocks.protection.mockResolvedValue({ data: { url: 'private-url' } });
  mocks.rules.mockResolvedValue({
    data: [
      {
        type: 'pull_request',
        parameters: {
          dismiss_stale_reviews_on_push: false,
          require_last_push_approval: false,
        },
      },
    ],
    headers: { link: '<private-next>; rel="next"' },
  });
  let data = await read();
  for (const kind of ['stale-reviews', 'last-push'])
    expect(check(data, `branch-${kind}-1`).status).toBe('unknown');
  mocks.rules.mockResolvedValue({
    data: [
      {
        type: 'pull_request',
        parameters: {
          dismiss_stale_reviews_on_push: true,
          require_last_push_approval: true,
        },
      },
      ...Array.from({ length: 99 }, () => ({ type: 'creation' })),
    ],
    headers: {},
  });
  data = await read();
  for (const kind of ['stale-reviews', 'last-push'])
    expect(check(data, `branch-${kind}-1`).status).toBe('passed');
});

it('combines multiple freshness rules without letting malformed or disabled settings hide a requirement', async () => {
  mocks.protection.mockRejectedValue({ status: 403 });
  mocks.rules.mockResolvedValue({
    data: [
      {
        type: 'pull_request',
        parameters: {
          dismiss_stale_reviews_on_push: false,
          require_last_push_approval: 'false',
        },
      },
      null,
      {
        type: 'pull_request',
        parameters: {
          dismiss_stale_reviews_on_push: true,
          require_last_push_approval: true,
        },
      },
    ],
    headers: {},
  });
  const data = await read();
  for (const kind of ['stale-reviews', 'last-push'])
    expect(check(data, `branch-${kind}-1`).status).toBe('passed');
});

it('does not attribute freshness settings to an unverified repository or branch', async () => {
  mocks.branch.mockResolvedValue({
    data: { name: 'private-renamed', protected: true },
  });
  const data = await read();
  for (const kind of ['stale-reviews', 'last-push'])
    expect(check(data, `branch-${kind}-1`).status).toBe('unknown');
  expect(mocks.protection).not.toHaveBeenCalled();
  expect(mocks.rules).not.toHaveBeenCalled();
});

it('keeps simultaneous freshness inspections and subsequent refreshes independent', async () => {
  let finish!: (value: unknown) => void;
  mocks.protection.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = read();
  await vi.waitFor(() => expect(mocks.protection).toHaveBeenCalledTimes(2));
  mocks.protection.mockResolvedValue({ data: { url: 'private-url' } });
  const second = await read();
  finish({
    data: {
      url: 'private-url',
      required_pull_request_reviews: {
        dismiss_stale_reviews: true,
        require_last_push_approval: true,
      },
    },
  });
  const previous = await first;
  for (const kind of ['stale-reviews', 'last-push']) {
    expect(check(previous, `branch-${kind}-1`).status).toBe('passed');
    expect(check(second, `branch-${kind}-1`).status).toBe('warning');
    expect(check(await read(), `branch-${kind}-1`).status).toBe('warning');
  }
});

it('reports conversation resolution by stage through the redacted API', async () => {
  mocks.protection.mockImplementation(async ({ branch }) => ({
    data: {
      url: 'private-url',
      required_conversation_resolution: { enabled: branch === 'private-dev' },
    },
  }));
  mocks.rules.mockImplementation(async ({ branch }) => ({
    data:
      branch === 'private-main'
        ? [
            {
              type: 'pull_request',
              ruleset_source: 'private-ruleset',
              parameters: { required_review_thread_resolution: true },
            },
          ]
        : [],
  }));
  const response = await api(
    new Request(
      `http://localhost:5173/api/pipelines/${pipeline.id}/integration-health`,
    ),
  );
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(check(data, 'branch-conversation-resolution-1')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining('classic branch protection'),
  });
  expect(check(data, 'branch-conversation-resolution-2')).toMatchObject({
    status: 'passed',
    detail: expect.stringContaining('active branch rules'),
  });
  expect(JSON.stringify(data)).not.toContain('private-');
});

it.each([undefined, null, false, {}, { enabled: 'false' }])(
  'keeps conversation resolution unknown with incomplete classic evidence (%j)',
  async (required_conversation_resolution) => {
    mocks.protection.mockResolvedValue({
      data: { url: 'private-url', required_conversation_resolution },
    });
    expect(check(await read(), 'branch-conversation-resolution-1').status).toBe(
      'unknown',
    );
  },
);

it.each([403, 404, 429, 500])(
  'keeps conversation resolution unknown on denied or failed reads (%s)',
  async (status) => {
    mocks.protection.mockRejectedValue({
      status,
      message: 'private-protection-error',
    });
    mocks.rules.mockRejectedValue({ status, message: 'private-rules-error' });
    const data = await read();
    expect(check(data, 'branch-conversation-resolution-1')).toMatchObject({
      status: 'unknown',
      detail: expect.stringContaining('retry'),
    });
    expect(JSON.stringify(data)).not.toContain('private-');
  },
);

it('requires complete evidence for a warning while preserving positive rules on partial pages', async () => {
  mocks.protection.mockResolvedValue({
    data: {
      url: 'private-url',
      required_conversation_resolution: { enabled: false },
    },
  });
  const result = async () =>
    check(await read(), 'branch-conversation-resolution-1').status;
  expect(await result()).toBe('warning');
  mocks.rules.mockResolvedValue({
    data: [
      {
        type: 'pull_request',
        parameters: { required_review_thread_resolution: 'false' },
      },
    ],
  });
  expect(await result()).toBe('unknown');
  const disabled = {
    type: 'pull_request',
    parameters: { required_review_thread_resolution: false },
  };
  mocks.rules.mockResolvedValue({
    data: [disabled],
    headers: { link: '<private-next>; rel="next"' },
  });
  expect(await result()).toBe('unknown');
  mocks.rules.mockResolvedValue({
    data: [
      disabled,
      null,
      {
        type: 'pull_request',
        parameters: { required_review_thread_resolution: true },
      },
    ],
    headers: { link: '<private-next>; rel="next"' },
  });
  expect(await result()).toBe('passed');
});

it('keeps conversation resolution snapshots independent across concurrent refreshes', async () => {
  let finish!: (value: unknown) => void;
  mocks.rules.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mocks.protection.mockResolvedValue({
    data: {
      url: 'private-url',
      required_conversation_resolution: { enabled: false },
    },
  });
  const first = read();
  await vi.waitFor(() => expect(mocks.rules).toHaveBeenCalledTimes(2));
  const second = await read();
  finish({
    data: [
      {
        type: 'pull_request',
        parameters: { required_review_thread_resolution: true },
      },
    ],
  });
  for (const [snapshot, expected] of [
    [await first, 'passed'],
    [second, 'warning'],
    [await read(), 'warning'],
  ] as const) {
    expect(check(snapshot, 'branch-conversation-resolution-1').status).toBe(
      expected,
    );
    expect(check(snapshot, 'branch-conversation-resolution-2').status).toBe(
      'warning',
    );
  }
});
