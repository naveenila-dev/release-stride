import { beforeEach, expect, it, vi } from 'vitest';
import type { IntegrationHealth, Pipeline } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({ config: vi.fn(), get: vi.fn(), app: vi.fn(), repo: vi.fn(), branch: vi.fn(), role: 'admin', email: 'manager@example.com' }));
vi.mock('../src/server/config.js', () => ({ demo: false, config: mocks.config }));
vi.mock('../src/server/store.js', async original => ({ ...await original<typeof import('../src/server/store.js')>(), get: mocks.get }));
vi.mock('../src/server/auth.js', () => ({ currentUser: async () => ({ id: 'user', email: mocks.email, role: mocks.role }), authRoute: vi.fn() }));
vi.mock('@octokit/rest', () => ({ Octokit: class { apps = { getInstallation: mocks.app }; repos = { get: mocks.repo, getBranch: mocks.branch }; } }));
import { integrationHealth } from '../src/server/integration-health.js';
import { api } from '../src/server/api.js';
const pipeline: Pipeline = { id: 'private-pipeline', name: 'private-name', repository: 'private-owner/private-repo', installationId: 12345, stages: [{ name: 'Internal', branch: 'private-dev' }, { name: 'Production', branch: 'private-main' }], members: ['manager@example.com'], releaseManagers: ['manager@example.com'], active: false, createdAt: '', version: 1 };
const read = () => integrationHealth(pipeline);
const check = (data: IntegrationHealth, id: string) => data.checks.find(row => row.id === id)!;
beforeEach(() => {
  vi.resetAllMocks(); mocks.role = 'admin'; mocks.email = 'manager@example.com';
  mocks.config.mockResolvedValue({ githubAppId: 'private-app', githubPrivateKey: 'private-key', githubWebhookSecret: 'private-secret', githubClientSecret: 'private-oauth' });
  mocks.app.mockResolvedValue({ data: { suspended_at: null, permissions: { contents: 'write', pull_requests: 'write', administration: 'write', metadata: 'read', checks: 'read', statuses: 'read' }, events: ['push', 'pull_request', 'delete'] } });
  mocks.repo.mockResolvedValue({ data: { full_name: pipeline.repository, archived: false, disabled: false, allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false } });
  mocks.branch.mockResolvedValue({ data: { commit: { sha: 'private-commit' } } });
  mocks.get.mockImplementation(async (_pk: string, sk: string) => sk === `PIPELINE#${pipeline.id}` ? pipeline : undefined);
});

it('checks approved installation permissions and every configured branch with bounded read requests', async () => {
  const data = await read();
  expect(check(data, 'installation').status).toBe('passed');
  expect(check(data, 'repository').status).toBe('passed');
  expect(check(data, 'merge-settings').status).toBe('passed');
  expect(check(data, 'permission-checks').status).toBe('passed');
  expect(check(data, 'permission-deployments').status).toBe('warning');
  expect(check(data, 'permission-actions').status).toBe('warning');
  expect(mocks.app).toHaveBeenCalledWith({ installation_id: 12345, request: { timeout: 4000 } });
  expect(mocks.branch.mock.calls.map(([arg]) => arg.branch)).toEqual(['private-dev', 'private-main']);
  expect(mocks.branch.mock.calls.every(([arg]) => arg.request.timeout === 4000)).toBe(true);
  expect(check(data, 'webhook-delivery')).toMatchObject({ status: 'unknown', detail: expect.stringContaining('Manual reconciliation does not prove') });
  expect(JSON.stringify(data)).not.toContain('private-');
});

it('recognizes approved deployment tracking permissions', async () => {
  mocks.app.mockResolvedValue({ data: { permissions: { deployments: 'read', actions: 'write' } } });
  const data = await read();
  expect(check(data, 'permission-deployments').status).toBe('passed');
  expect(check(data, 'permission-actions').status).toBe('passed');
});

it('does not contact GitHub for missing credentials and distinguishes OAuth from repository access', async () => {
  mocks.config.mockResolvedValue({ githubClientId: 'oauth', githubClientSecret: 'secret' });
  const data = await read();
  expect(check(data, 'credentials').status).toBe('failed');
  expect(check(data, 'credentials').detail).toContain('OAuth sign-in');
  expect(check(data, 'webhook-secret').status).toBe('failed');
  expect(check(data, 'github-access').status).toBe('unknown');
  expect(mocks.app).not.toHaveBeenCalled(); expect(mocks.repo).not.toHaveBeenCalled();
});

it('reports suspension, reduced grants and missing event subscriptions without treating them as healthy', async () => {
  mocks.app.mockResolvedValue({ data: { suspended_at: '2026-01-01', permissions: { contents: 'read', checks: 'write' }, events: ['push'] } });
  const data = await read();
  expect(check(data, 'installation').status).toBe('failed');
  expect(check(data, 'permission-contents')).toMatchObject({ status: 'failed', detail: expect.stringContaining('approve updated permissions') });
  expect(check(data, 'permission-checks').status).toBe('passed');
  expect(check(data, 'permission-statuses').status).toBe('failed');
  expect(check(data, 'subscriptions').status).toBe('failed');
});

it.each([401, 404, 429, 500])('keeps independent results and redacts upstream installation errors (%s)', async status => {
  mocks.app.mockRejectedValue({ status, message: 'private-token', request: { headers: { authorization: 'private-key' } } });
  const data = await read();
  expect(check(data, 'installation').status).toBe([401, 404].includes(status) ? 'failed' : 'unknown');
  expect(check(data, 'repository').status).toBe('passed');
  expect(JSON.stringify(data)).not.toContain('private-');
});

it('does not misreport unreadable branches as deleted when repository access fails', async () => {
  mocks.repo.mockRejectedValue({ status: 404, message: 'private-error' });
  mocks.branch.mockRejectedValue({ status: 404 });
  const data = await read();
  expect(check(data, 'repository').status).toBe('failed');
  expect(check(data, 'merge-settings').status).toBe('unknown');
  expect(check(data, 'branch-1').status).toBe('unknown');
  expect(JSON.stringify(data)).not.toContain('private-');
});

it('distinguishes missing stage branches from successful reads and transient failures', async () => {
  mocks.branch.mockRejectedValueOnce({ status: 404 }).mockRejectedValueOnce({ status: 503 });
  const data = await read();
  expect(check(data, 'branch-1').status).toBe('failed');
  expect(check(data, 'branch-2').status).toBe('unknown');
});

it.each([{ archived: true }, { disabled: true }, { allow_squash_merge: false }, { allow_merge_commit: true }, { allow_rebase_merge: true }])('reports incompatible repository settings: %j', async patch => {
  mocks.repo.mockResolvedValue({ data: { full_name: pipeline.repository, allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false, ...patch } });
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

it.each(['processing', 'processed', 'failed'] as const)('reports signed webhook %s evidence separately from reconciliation', async outcome => {
  mocks.get.mockImplementation(async (_pk: string, sk: string) => sk === 'WEBHOOK'
    ? { receiptId: 'private-receipt', outcome, event: 'push', receivedAt: '2026-01-01T00:00:00Z', finishedAt: outcome === 'processing' ? undefined : '2026-01-01T00:01:00Z', version: 1, payload: 'private-payload' }
    : sk === 'GITHUB' ? { checkedAt: '2026-01-01T00:02:00Z', alerts: [{ kind: 'branch_deleted', message: 'private-branch' }, { kind: 'branch_moved', acknowledgedAt: '2026-01-01' }], version: 1 } : undefined);
  const data = await read();
  expect(check(data, 'webhook-delivery').status).toBe(outcome === 'processing' ? 'warning' : outcome === 'failed' ? 'failed' : 'passed');
  expect(data.reconciliation).toEqual({ checkedAt: '2026-01-01T00:02:00Z', unacknowledgedAlerts: 1 });
  expect(check(data, 'reconciliation').status).toBe('warning');
  expect(data.webhook?.outcome).toBe(outcome);
  expect(JSON.stringify(data)).not.toContain('private-');
});

it('enforces pipeline-scoped manager access before any GitHub read, including inactive pipelines', async () => {
  const request = () => api(new Request(`http://localhost:5173/api/pipelines/${pipeline.id}/integration-health`));
  mocks.role = 'developer'; mocks.email = 'outsider@example.com';
  expect((await request()).status).toBe(403);
  const member = { ...pipeline, members: ['manager@example.com', 'member@example.com'] };
  mocks.get.mockImplementation(async (_pk: string, sk: string) => sk === `PIPELINE#${pipeline.id}` ? member : undefined);
  mocks.email = 'member@example.com';
  expect((await request()).status).toBe(403);
  expect(mocks.app).not.toHaveBeenCalled();
  mocks.email = 'manager@example.com';
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  mocks.role = 'admin'; mocks.email = 'admin@example.com';
  expect((await request()).status).toBe(200);
});
