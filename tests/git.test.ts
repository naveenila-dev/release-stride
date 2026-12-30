import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cherryPick, git } from '../worker/git.js';
import { promotionOrder } from '../src/shared/dependencies.js';
import type { WorkItem } from '../src/shared/types.js';
const directories: string[] = [];
async function repo() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'pipeline-test-'));
  directories.push(cwd);
  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, ['config', 'user.email', 'tests@example.com']);
  await git(cwd, ['config', 'user.name', 'Tests']);
  await writeFile(path.join(cwd, 'shared.txt'), 'base\n');
  await git(cwd, ['add', '.']);
  await git(cwd, ['commit', '-m', 'base']);
  return { cwd, base: await git(cwd, ['rev-parse', 'HEAD']) };
}
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
describe('real Git selective promotion', () => {
  it('applies a dependent change after its prerequisite even when selected in reverse order', async () => {
    const { cwd, base } = await repo();
    await git(cwd, ['checkout', '-b', 'source']);
    await writeFile(path.join(cwd, 'dependency.txt'), 'prerequisite\n');
    await git(cwd, ['add', '.']);
    await git(cwd, ['commit', '-m', 'prerequisite']);
    const first = await git(cwd, ['rev-parse', 'HEAD']);
    await writeFile(path.join(cwd, 'dependency.txt'), 'dependent change\n');
    await git(cwd, ['add', '.']);
    await git(cwd, ['commit', '-m', 'dependent']);
    const second = await git(cwd, ['rev-parse', 'HEAD']);
    const items = [
      {
        id: 'a',
        key: 'DEP-A',
        pipelineId: 'p',
        status: 'ready',
        stageIndex: 0,
        commitSha: first,
      },
      {
        id: 'b',
        key: 'DEP-B',
        pipelineId: 'p',
        status: 'ready',
        stageIndex: 0,
        commitSha: second,
        dependencyIds: ['a'],
      },
    ] as WorkItem[];
    const ordered = promotionOrder(items, ['b', 'a'], 1);
    await git(cwd, ['checkout', '-b', 'promotion', base]);
    expect(
      await cherryPick(cwd, [
        ...new Set(ordered.map((item) => item.commitSha!)),
      ]),
    ).toEqual({ ok: true });
    expect(await readFile(path.join(cwd, 'dependency.txt'), 'utf8')).toBe(
      'dependent change\n',
    );
    expect(await git(cwd, ['log', '--format=%s', '-2'])).toBe(
      'dependent\nprerequisite',
    );
  });
  it('promotes only selected changes while excluding unrelated source-stage work', async () => {
    const { cwd, base } = await repo();
    await git(cwd, ['checkout', '-b', 'source']);
    await writeFile(path.join(cwd, 'selected.txt'), 'selected');
    await git(cwd, ['add', '.']);
    await git(cwd, ['commit', '-m', 'selected']);
    const selected = await git(cwd, ['rev-parse', 'HEAD']);
    await writeFile(path.join(cwd, 'unselected.txt'), 'unselected');
    await git(cwd, ['add', '.']);
    await git(cwd, ['commit', '-m', 'unselected']);
    await git(cwd, ['checkout', '-b', 'promotion', base]);
    expect(await cherryPick(cwd, [selected])).toEqual({ ok: true });
    expect(await readFile(path.join(cwd, 'selected.txt'), 'utf8')).toBe(
      'selected',
    );
    await expect(
      readFile(path.join(cwd, 'unselected.txt'), 'utf8'),
    ).rejects.toThrow();
  });
  it('records conflict files and aborts the failed cherry-pick without changing target history', async () => {
    const { cwd, base } = await repo();
    await git(cwd, ['checkout', '-b', 'source']);
    await writeFile(path.join(cwd, 'shared.txt'), 'source change\n');
    await git(cwd, ['add', '.']);
    await git(cwd, ['commit', '-m', 'source change']);
    const source = await git(cwd, ['rev-parse', 'HEAD']);
    await git(cwd, ['checkout', '-b', 'target', base]);
    await writeFile(path.join(cwd, 'shared.txt'), 'target change\n');
    await git(cwd, ['add', '.']);
    await git(cwd, ['commit', '-m', 'target change']);
    const target = await git(cwd, ['rev-parse', 'HEAD']);
    await git(cwd, ['checkout', '-b', 'promotion']);
    expect(await cherryPick(cwd, [source])).toEqual({
      ok: false,
      index: 0,
      files: ['shared.txt'],
    });
    expect(await git(cwd, ['rev-parse', 'HEAD'])).toBe(target);
    expect(await git(cwd, ['rev-parse', 'target'])).toBe(target);
    expect(await git(cwd, ['status', '--porcelain'])).toBe('');
  });
});
