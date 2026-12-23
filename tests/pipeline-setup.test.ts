import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ repo: vi.fn(), branch: vi.fn(), createRef: vi.fn(), save: vi.fn(), reconcile: vi.fn(), role: 'admin' }));
vi.mock('../src/server/config.js', () => ({ demo: false, config: async () => ({ githubAppId: 'app', githubPrivateKey: 'private-key' }) }));
vi.mock('../src/server/auth.js', () => ({ currentUser: async () => ({ id: 'admin', email: 'admin@example.com', role: mocks.role }), authRoute: vi.fn() }));
vi.mock('../src/server/store.js', async original => ({ ...await original<typeof import('../src/server/store.js')>(), list: async () => [], save: mocks.save }));
vi.mock('../src/server/reconciliation.js', () => ({ reconcileGithub: mocks.reconcile }));
vi.mock('@octokit/rest', () => ({ Octokit: class { repos = { get: mocks.repo, getBranch: mocks.branch }; git = { createRef: mocks.createRef }; } }));
import { api } from '../src/server/api.js';

const input = { name: 'First pipeline', repository: 'example/repo', installationId: 123, members: ['admin@example.com'], stages: [{ name: 'Development', branch: 'dev' }, { name: 'Production', branch: 'main' }] };
const create = () => api(new Request('http://localhost:5173/api/pipelines', { method: 'POST', headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' }, body: JSON.stringify(input) }));

beforeEach(() => {
  vi.resetAllMocks(); mocks.role = 'admin';
  mocks.save.mockResolvedValue(undefined);
  mocks.repo.mockResolvedValue({ data: { full_name: input.repository, allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false } });
  mocks.branch.mockResolvedValue({ data: { commit: { sha: 'a'.repeat(40) } } });
});

it('returns setup recovery to the administrator without persisting a failed pipeline', async () => {
  mocks.repo.mockRejectedValue({ status: 404, message: 'private-token', response: { data: 'private-payload' } });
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
  expect(mocks.save).toHaveBeenCalledWith('ORG', expect.stringMatching(/^PIPELINE#/), expect.objectContaining(input));
  expect(mocks.createRef).not.toHaveBeenCalled();
});
