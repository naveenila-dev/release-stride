import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  ENVIRONMENT_NAMES,
  getEnvironment,
} from '../deployment/environments.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const cdk = fileURLToPath(
  new URL('../node_modules/aws-cdk/bin/cdk', import.meta.url),
);

// Synthesis validates local build assets and templates, never a live account.
export function synthesizeOffline({ run = spawnSync, env = process.env } = {}) {
  const offlineEnv = Object.fromEntries(
    Object.entries(env).filter(([key]) => !/^(AWS_|CDK_)/i.test(key)),
  );
  Object.assign(offlineEnv, {
    CDK_DEFAULT_ACCOUNT: '111111111111',
    AWS_CONFIG_FILE: '/dev/null',
    AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
    AWS_EC2_METADATA_DISABLED: 'true',
  });
  for (const name of ['standard', ...ENVIRONMENT_NAMES]) {
    const region =
      name === 'standard' ? 'us-east-1' : getEnvironment(name).region;
    const args = [
      cdk,
      'synth',
      '--no-lookups',
      '--quiet',
      '--ci',
      '--output',
      `dist/cdk-${name}`,
    ];
    if (name !== 'standard') args.push('--context', `environment=${name}`);
    const result = run(process.execPath, args, {
      cwd: root,
      stdio: 'inherit',
      env: { ...offlineEnv, CDK_DEFAULT_REGION: region },
    });
    if (result.error)
      throw new Error(`Offline synthesis failed for ${name}.`, {
        cause: result.error,
      });
    if (result.status !== 0)
      throw new Error(
        `Offline synthesis failed for ${name} (${result.signal ?? result.status}).`,
      );
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    synthesizeOffline();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
