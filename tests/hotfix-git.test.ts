import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, cherryPick } from '../worker/git.js';
import { promotionItems } from '../src/server/promotion-items.js';
import type { Pipeline, Promotion, WorkItem } from '../src/shared/types.js';
const directories: string[] = [];
async function setup(conflict = false) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'hotfix-git-'));
  directories.push(cwd);
  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, ['config', 'user.email', 'tests@example.com']);
  await git(cwd, ['config', 'user.name', 'Tests']);
  await writeFile(path.join(cwd, 'shared.txt'), 'base\n');
  await git(cwd, ['add', '.']);
  await git(cwd, ['commit', '-m', 'production base']);
  const baseline = await git(cwd, ['rev-parse', 'HEAD']);
  await git(cwd, ['checkout', '-b', 'dev']);
  await writeFile(
    path.join(cwd, 'unreleased.txt'),
    'held back from production\n',
  );
  if (conflict)
    await writeFile(path.join(cwd, 'shared.txt'), 'unreleased behavior\n');
  await git(cwd, ['add', '.']);
  await git(cwd, ['commit', '-m', 'unreleased development']);
  const target = await git(cwd, ['rev-parse', 'HEAD']);
  await git(cwd, ['checkout', '-b', 'work/000042', baseline]);
  await writeFile(path.join(cwd, 'shared.txt'), 'incident fixed\n');
  await git(cwd, ['add', '.']);
  await git(cwd, ['commit', '-m', 'urgent production fix']);
  await git(cwd, ['checkout', 'main']);
  await git(cwd, ['merge', '--squash', 'work/000042']);
  await git(cwd, ['commit', '-m', 'reviewed production hotfix']);
  const production = await git(cwd, ['rev-parse', 'HEAD']);
  const pipeline: Pipeline = {
    id: 'p',
    name: 'Test',
    repository: 'example/repo',
    installationId: 1,
    stages: ['dev', 'qa', 'main'].map((branch) => ({ name: branch, branch })),
    members: [],
    active: true,
    version: 1,
    createdAt: '',
  };
  const item: WorkItem = {
    id: 'fix',
    pipelineId: 'p',
    key: 'INCIDENT',
    title: 'Fix production',
    type: 'bug',
    ownerId: 'owner',
    ownerEmail: 'owner@example.com',
    branch: 'work/000042',
    status: 'ready',
    stageIndex: 2,
    commitSha: production,
    version: 2,
    createdAt: '',
    hotfix: {
      reason: 'Urgent production incident',
      requestedBy: 'manager@example.com',
      policyApprovedBy: 'manager@example.com',
      policyApprovedAt: '',
      baselineSha: baseline,
      productionSha: production,
      appliedStages: { '2': { sha: production, prNumber: 42, mergedAt: '' } },
    },
  };
  const job: Promotion = {
    id: 'backport',
    pipelineId: 'p',
    itemIds: [item.id],
    targetIndex: 0,
    kind: 'hotfix_backport',
    sourceSha: production,
    status: 'running',
    requestedBy: 'manager@example.com',
    branch: 'promotion/backport',
    createdAt: '',
    version: 1,
  };
  return { cwd, baseline, production, target, pipeline, item, job };
}
afterEach(async () => {
  for (const cwd of directories.splice(0))
    await rm(cwd, { recursive: true, force: true });
});
it('starts production work at the production baseline, then backports only its squash commit onto an earlier stage', async () => {
  const f = await setup();
  await expect(
    readFile(path.join(f.cwd, 'unreleased.txt'), 'utf8'),
  ).rejects.toThrow();
  expect(await git(f.cwd, ['show', 'work/000042^:shared.txt'])).toBe('base');
  const items = promotionItems([f.item], f.job, f.pipeline);
  await git(f.cwd, ['checkout', '-b', f.job.branch, f.target]);
  expect(
    await cherryPick(
      f.cwd,
      items.map((item) => item.commitSha!),
    ),
  ).toEqual({ ok: true });
  expect(await readFile(path.join(f.cwd, 'shared.txt'), 'utf8')).toBe(
    'incident fixed\n',
  );
  expect(await readFile(path.join(f.cwd, 'unreleased.txt'), 'utf8')).toBe(
    'held back from production\n',
  );
  expect(await git(f.cwd, ['rev-parse', 'HEAD^'])).toBe(f.target);
  expect(await git(f.cwd, ['rev-parse', 'main'])).toBe(f.production);
  expect(await git(f.cwd, ['rev-parse', 'dev'])).toBe(f.target);
});
it('retains both stage histories and exposes conflicts for the existing resolution workflow', async () => {
  const f = await setup(true),
    items = promotionItems([f.item], f.job, f.pipeline);
  await git(f.cwd, ['checkout', '-b', f.job.branch, f.target]);
  expect(
    await cherryPick(
      f.cwd,
      items.map((item) => item.commitSha!),
    ),
  ).toEqual({ ok: false, index: 0, files: ['shared.txt'] });
  expect(await git(f.cwd, ['rev-parse', 'HEAD'])).toBe(f.target);
  expect(await git(f.cwd, ['rev-parse', 'main'])).toBe(f.production);
  expect(await git(f.cwd, ['status', '--porcelain'])).toBe('');
});
it('fails closed when a hotfix is already present rather than inventing propagation evidence', async () => {
  const f = await setup();
  await git(f.cwd, ['checkout', '-b', f.job.branch, f.production]);
  await expect(
    cherryPick(
      f.cwd,
      promotionItems([f.item], f.job, f.pipeline).map(
        (item) => item.commitSha!,
      ),
    ),
  ).rejects.toThrow('already be present or empty');
  expect(await git(f.cwd, ['rev-parse', 'HEAD'])).toBe(f.production);
  expect(f.item.hotfix!.appliedStages['0']).toBeUndefined();
});
