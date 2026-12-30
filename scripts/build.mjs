import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
await mkdir('dist/worker', { recursive: true });
await build({
  entryPoints: ['src/server/lambda.ts'],
  outfile: 'dist/api/index.cjs',
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'cjs',
  sourcemap: true,
});
await build({
  entryPoints: ['src/server/webhook-consumer.ts'],
  outfile: 'dist/api/webhook-consumer.cjs',
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'cjs',
  sourcemap: true,
});
await build({
  entryPoints: ['worker/main.ts'],
  outfile: 'dist/worker/worker.cjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
});
await build({
  entryPoints: ['src/preview/main.ts'],
  outfile: 'dist/preview/server.cjs',
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'cjs',
  sourcemap: true,
});
await build({
  entryPoints: ['src/preview/worker.ts'],
  outfile: 'dist/preview/worker.cjs',
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'cjs',
  sourcemap: true,
});
await writeFile(
  'dist/worker/buildspec.yml',
  'version: 0.2\nphases:\n  install:\n    runtime-versions:\n      nodejs: 22\n  build:\n    commands:\n      - node worker.cjs\n',
);
