import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function previewEnvironment(input) {
  return {
    NODE_ENV: 'production',
    ...Object.fromEntries(
      ['PREVIEW_PORT', 'PREVIEW_ORIGIN', 'PREVIEW_HOST']
        .filter((name) => input[name] !== undefined)
        .map((name) => [name, input[name]]),
    ),
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (
    ![
      'dist/preview/server.cjs',
      'dist/preview/worker.cjs',
      'dist/web/index.html',
    ].every((file) => existsSync(resolve(root, file)))
  ) {
    console.error('Build the preview first with npm run build.');
    process.exitCode = 1;
  } else {
    // No .env loading, operator credentials, HOME, profiles or runtime injection.
    const child = spawn(process.execPath, ['dist/preview/server.cjs'], {
      cwd: root,
      env: previewEnvironment(process.env),
      stdio: 'inherit',
    });
    for (const signal of ['SIGINT', 'SIGTERM'])
      process.on(signal, () => child.kill(signal));
    child.on('error', () => {
      console.error('Could not start the preview runtime.');
      process.exitCode = 1;
    });
    child.on('exit', (code, signal) => {
      process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 143);
    });
  }
}
