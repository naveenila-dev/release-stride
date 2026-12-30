import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
export function git(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
) {
  return exec(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'protocol.file.allow=never',
      ...args,
    ],
    {
      cwd,
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' },
      maxBuffer: 2 * 1024 * 1024,
      timeout: 120_000,
    },
  ).then((r) => r.stdout.trim());
}
export async function cherryPick(
  cwd: string,
  shas: string[],
  env = process.env,
): Promise<{ ok: true } | { ok: false; index: number; files: string[] }> {
  for (let index = 0; index < shas.length; index++) {
    if (!/^[a-f0-9]{40}$/.test(shas[index]))
      throw new Error('Invalid commit SHA');
    try {
      await git(cwd, ['cherry-pick', shas[index]], env);
    } catch (e) {
      const files = (
        await git(cwd, ['diff', '--name-only', '--diff-filter=U'], env)
      )
        .split('\n')
        .filter(Boolean);
      if (!files.length) {
        // An empty cherry-pick may already be present. Fail closed rather than claim it advanced.
        await git(cwd, ['cherry-pick', '--abort'], env).catch(() => {});
        throw new Error(
          'Cherry-pick failed without merge conflicts; the commit may already be present or empty.',
        );
      }
      await git(cwd, ['cherry-pick', '--abort'], env);
      return { ok: false, index, files };
    }
  }
  return { ok: true };
}
