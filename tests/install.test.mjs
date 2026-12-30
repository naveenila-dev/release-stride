import { test } from 'node:test';
import assert from 'node:assert/strict';
import { install } from '../scripts/install.mjs';

const origin = 'https://example123.cloudfront.net';
const valid = {
  authSecret: 'private-session-value'.repeat(3),
  adminEmails: ['admin@example.com'],
  appUrl: origin,
  googleClientId: 'private-client',
  googleClientSecret: 'private-credential',
  githubAppId: '',
  githubPrivateKey: '',
};
function fixture({
  config = valid,
  bootstrap = true,
  stack = true,
  failure,
  status = 'CREATE_COMPLETE',
} = {}) {
  const calls = [],
    logs = [];
  let deployed = false,
    configured = false;
  const json = (value) => ({
    ok: true,
    stdout: JSON.stringify(value),
    stderr: '',
  });
  const missing = (code) => ({ ok: false, stdout: '', stderr: code });
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    if (failure?.(command, args))
      return missing('private-credential provider failure');
    if (args[0] === '--version')
      return {
        ok: true,
        stdout: {
          node: 'v26.0.0',
          npm: '11.0.0',
          git: 'git version 2.43.0',
          aws: 'aws-cli/2.20.0',
        }[command],
      };
    if (command === 'aws') {
      if (args[0] === 'sts') return json({ Account: '111111111111' });
      if (args[0] === 'secretsmanager')
        return config === null
          ? configured
            ? json({
                SecretString: JSON.stringify({
                  ...valid,
                  appUrl: '',
                  googleClientId: '',
                  googleClientSecret: '',
                }),
              })
            : missing('(ResourceNotFoundException)')
          : json({
              SecretString:
                typeof config === 'string' ? config : JSON.stringify(config),
            });
      if (args[3] === 'CDKToolkit')
        return bootstrap
          ? json({ Stacks: [{ StackStatus: status }] })
          : missing('(ValidationError) Stack does not exist');
      return stack || deployed
        ? json({
            Stacks: [
              {
                StackStatus: status,
                Outputs: [{ OutputKey: 'AppUrl', OutputValue: origin }],
              },
            ],
          })
        : missing('(ValidationError) Stack does not exist');
    }
    if (command === 'npm' && args[1] === 'deploy') deployed = true;
    if (command === 'node' && args[0] === 'scripts/configure.mjs')
      configured = true;
    return { ok: true, stdout: '', stderr: '' };
  };
  return {
    calls,
    logs,
    run,
    options: {
      run,
      env: { AWS_REGION: 'ap-southeast-2', AWS_PROFILE: 'test-profile' },
      log: (line) => logs.push(line),
    },
  };
}
const writes = (calls) =>
  calls.filter(
    (call) => call.command !== 'aws' && call.args[0] !== '--version',
  );

test('read-only preflight validates an existing installation without printing credentials', async () => {
  const f = fixture();
  await install([], f.options);
  assert.deepEqual(writes(f.calls), []);
  assert.match(f.logs.join('\n'), /no resources changed/);
  assert.match(f.logs.join('\n'), /api\/auth\/callback\/google/);
  assert.doesNotMatch(f.logs.join('\n'), /private-/);
  assert.ok(
    f.calls.every(
      (call) =>
        call.options.env.AWS_PROFILE === 'test-profile' &&
        call.options.env.AWS_DEFAULT_REGION === 'ap-southeast-2',
    ),
  );
});

test('fresh install checks, builds and reuses existing deployment commands in order', async () => {
  const f = fixture({ config: null, stack: false, bootstrap: false });
  await install(['--apply', '--admin-email', 'admin@example.com'], f.options);
  assert.deepEqual(
    writes(f.calls).map((call) => [call.command, ...call.args]),
    [
      ['npm', 'run', 'typecheck'],
      ['npm', 'test'],
      ['npm', 'run', 'test:deployment'],
      ['npm', 'run', 'build'],
      ['node', 'scripts/configure.mjs', '--admin-email', 'admin@example.com'],
      [
        'npx',
        '--no-install',
        'cdk',
        'bootstrap',
        'aws://111111111111/ap-southeast-2',
      ],
      ['npm', 'run', 'deploy'],
    ],
  );
  assert.match(f.logs.join('\n'), /Next: configure a sign-in provider/);
});

test('retry preserves configuration and never invokes configuration creation', async () => {
  const f = fixture();
  await install(['--apply', '--admin-email', 'other@example.com'], f.options);
  assert.ok(
    !f.calls.some((call) => call.args.includes('scripts/configure.mjs')),
  );
  assert.match(f.logs.join('\n'), /configuration will be preserved/);
});

for (const [label, settings, pattern] of [
  [
    'invalid secret JSON',
    { config: 'private-invalid-json' },
    /Repair the JSON/,
  ],
  ['invalid admin', { config: { ...valid, adminEmails: [] } }, /adminEmails/],
  [
    'partial provider',
    { config: { ...valid, googleClientSecret: '' } },
    /Configure both/,
  ],
  [
    'wrong callback origin',
    { config: { ...valid, appUrl: 'https://other.cloudfront.net' } },
    /does not match/,
  ],
  [
    'localhost callback',
    { config: { ...valid, appUrl: 'http://localhost:5173' } },
    /Repair appUrl/,
  ],
  ['busy stack', { status: 'UPDATE_IN_PROGRESS' }, /requires recovery/],
  ['missing admin', { config: null }, /--admin-email/],
  [
    'AWS permission failure',
    { failure: (command, args) => command === 'aws' && args[0] === 'sts' },
    /Check profile/,
  ],
  ['missing CLI', { failure: (command) => command === 'aws' }, /Install aws/],
]) {
  test(`${label} blocks mutations and redacts upstream output`, async () => {
    const f = fixture(settings);
    await assert.rejects(
      install(['--apply'], f.options),
      (error) =>
        pattern.test(error.message) && !error.message.includes('private-'),
    );
    assert.deepEqual(writes(f.calls), []);
  });
}

test('AWS access denied is not interpreted as a missing secret', async () => {
  const f = fixture({
    failure: (command, args) =>
      command === 'aws' && args[0] === 'secretsmanager',
  });
  await assert.rejects(
    install(['--apply'], f.options),
    /secretsmanager get-secret-value failed/,
  );
  assert.deepEqual(writes(f.calls), []);
});

test('failed build stops before creating resources and gives retry guidance', async () => {
  const f = fixture({
    config: null,
    stack: false,
    failure: (command, args) => command === 'npm' && args[1] === 'build',
  });
  await assert.rejects(
    install(['--apply', '--admin-email', 'admin@example.com'], f.options),
    /Build failed.*rerun/,
  );
  assert.ok(
    !f.calls.some(
      (call) =>
        call.command === 'npx' || call.args.includes('scripts/configure.mjs'),
    ),
  );
});

test('missing region blocks even prerequisite commands', async () => {
  const f = fixture();
  await assert.rejects(
    install([], { ...f.options, env: {} }),
    /Set AWS_REGION/,
  );
  assert.equal(f.calls.length, 0);
});

test('configured sign-in reports repository setup as the next step', async () => {
  const f = fixture();
  await install(['--apply'], f.options);
  assert.match(f.logs.join('\n'), /Next: complete GitHub App/);
});

test('complete credentials report first pipeline verification as the next step', async () => {
  const f = fixture({
    config: {
      ...valid,
      githubAppId: '123',
      githubPrivateKey: 'private-key',
      githubWebhookSecret: 'private-webhook',
    },
  });
  await install(['--apply'], f.options);
  assert.match(
    f.logs.join('\n'),
    /Next: verify provider callback registrations/,
  );
  assert.doesNotMatch(f.logs.join('\n'), /private-/);
});
