import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
it('cannot enable local demo authentication inside Lambda', async () => {
  const result = await promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      "import { demo } from './src/server/config.ts'; console.log(demo)",
    ],
    {
      env: {
        ...process.env,
        DEMO_MODE: 'true',
        AWS_LAMBDA_FUNCTION_NAME: 'deployed-function',
      },
    },
  );
  expect(result.stdout.trim()).toBe('false');
});
