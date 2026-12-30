import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthesizeOffline } from '../scripts/synth-offline.mjs';
import {
  ENVIRONMENT_NAMES,
  getEnvironment,
} from '../deployment/environments.mjs';

test('offline synthesis covers all installations without inherited AWS access', () => {
  const calls = [];
  synthesizeOffline({
    env: {
      PATH: '/usr/bin',
      AWS_PROFILE: 'production',
      AWS_ACCESS_KEY_ID: 'example',
      AWS_SECRET_ACCESS_KEY: 'example',
      AWS_SESSION_TOKEN: 'example',
      AWS_WEB_IDENTITY_TOKEN_FILE: '/tmp/token',
      AWS_ROLE_ARN: 'example',
      AWS_CONTAINER_CREDENTIALS_FULL_URI: 'http://localhost/credentials',
      CDK_DEFAULT_ACCOUNT: '999999999999',
      CDK_DEFAULT_REGION: 'eu-west-1',
      CDK_CONTEXT_JSON: '{"environment":"prod"}',
      AWS_CONFIG_FILE: '/tmp/config',
      AWS_SHARED_CREDENTIALS_FILE: '/tmp/credentials',
    },
    run: (command, args, options) => {
      assert.equal(command, process.execPath);
      calls.push({ args, env: options.env });
      return { status: 0 };
    },
  });
  assert.equal(calls.length, 5);
  for (const [index, name] of ['standard', ...ENVIRONMENT_NAMES].entries()) {
    const { args, env } = calls[index];
    assert.deepEqual(args.slice(1), [
      'synth',
      '--no-lookups',
      '--quiet',
      '--ci',
      '--output',
      `dist/cdk-${name}`,
      ...(name === 'standard' ? [] : ['--context', `environment=${name}`]),
    ]);
    assert.deepEqual(env, {
      PATH: '/usr/bin',
      CDK_DEFAULT_ACCOUNT: '111111111111',
      CDK_DEFAULT_REGION:
        name === 'standard' ? 'us-east-1' : getEnvironment(name).region,
      AWS_CONFIG_FILE: '/dev/null',
      AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
      AWS_EC2_METADATA_DISABLED: 'true',
    });
  }
});

for (const result of [
  { status: 1 },
  { status: null, signal: 'SIGTERM' },
  { error: new Error('Cannot start CDK') },
]) {
  test(`offline synthesis stops on failure: ${result.signal ?? result.error?.message ?? result.status}`, () => {
    let calls = 0;
    assert.throws(
      () =>
        synthesizeOffline({
          run: () => {
            calls++;
            return result;
          },
        }),
      /Offline synthesis failed for standard/,
    );
    assert.equal(calls, 1);
  });
}
