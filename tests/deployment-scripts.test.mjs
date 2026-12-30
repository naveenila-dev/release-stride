import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getEnvironment,
  ENVIRONMENT_NAMES,
} from '../deployment/environments.mjs';
import {
  validateDeploymentSource,
  deploymentAccessTemplate,
  bootstrapArguments,
} from '../scripts/aws-environments.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('bootstrap app passes CLI stack selection without application assets', () => {
  const outdir = mkdtempSync(join(tmpdir(), 'release-stride-bootstrap-'));
  try {
    const environment = getEnvironment('dev');
    const args = bootstrapArguments(
      environment,
      '123456789012',
      environment.region,
    );
    const app = args[args.indexOf('--app') + 1];
    assert.equal(app, 'node infra/bootstrap.mjs');
    const result = spawnSync(
      process.execPath,
      [
        'node_modules/aws-cdk/bin/cdk',
        'synth',
        '--app',
        app,
        '--output',
        outdir,
        '--no-lookups',
        '--quiet',
      ],
      {
        cwd: new URL('../', import.meta.url),
        encoding: 'utf8',
        env: { ...process.env, CDK_OUTDIR: outdir },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(
      readFileSync(join(outdir, 'manifest.json'), 'utf8'),
    );
    const stacks = Object.values(manifest.artifacts ?? {}).filter(
      (artifact) => artifact.type === 'aws:cloudformation:stack',
    );
    assert.equal(stacks.length, 1);
    const template = JSON.parse(
      readFileSync(join(outdir, stacks[0].properties.templateFile), 'utf8'),
    );
    assert.deepEqual(template.Resources ?? {}, {});
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});

const sha = 'abc123';
for (const name of ENVIRONMENT_NAMES) {
  const environment = getEnvironment(name);
  test(`${name}: CI deploy accepts only its push commit`, () => {
    const source = {
      ci: true,
      branch: '',
      head: sha,
      dirty: false,
      env: {
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: `refs/heads/${environment.branch}`,
        GITHUB_SHA: sha,
      },
    };
    assert.doesNotThrow(() => validateDeploymentSource(environment, source));
    for (const patch of [
      { GITHUB_EVENT_NAME: 'pull_request' },
      { GITHUB_REF: 'refs/heads/work/1' },
      { GITHUB_SHA: 'old' },
      { GITHUB_ACTIONS: 'false' },
    ]) {
      assert.throws(() =>
        validateDeploymentSource(environment, {
          ...source,
          env: { ...source.env, ...patch },
        }),
      );
    }
    assert.throws(() =>
      validateDeploymentSource(environment, { ...source, dirty: true }),
    );
  });
  test(`${name}: AWS trust and permissions select one environment`, () => {
    const template = deploymentAccessTemplate(environment, {
      account: '123456789012',
      region: environment.region,
      repository: 'example/app',
    });
    const properties = template.Resources.GitHubDeployRole.Properties;
    const trust = properties.AssumeRolePolicyDocument.Statement[0];
    assert.equal(
      trust.Condition.StringEquals['token.actions.githubusercontent.com:sub'],
      `repo:example/app:environment:${environment.githubEnvironment}`,
    );
    assert.equal(
      trust.Condition.StringEquals['token.actions.githubusercontent.com:aud'],
      'sts.amazonaws.com',
    );
    const grants = properties.Policies[0].PolicyDocument.Statement;
    assert.ok(
      grants[0].Resource.every((arn) =>
        arn.includes(`cdk-${environment.bootstrapQualifier}-`),
      ),
    );
    assert.ok(grants[1].Resource.endsWith(`${environment.secretName}-??????`));
    assert.equal(
      grants[1].Action.includes('secretsmanager:CreateSecret'),
      false,
    );
  });
  test(`${name}: OIDC accepts repository segments and matching full environment subjects`, () => {
    for (const repository of ['example/app', 'example@123/app@456']) {
      const subject = `repo:${repository}:environment:${environment.githubEnvironment}`;
      for (const input of [repository, subject]) {
        const template = deploymentAccessTemplate(environment, {
          account: '123456789012',
          region: environment.region,
          repository: input,
        });
        const trust =
          template.Resources.GitHubDeployRole.Properties
            .AssumeRolePolicyDocument.Statement[0];
        assert.deepEqual(trust.Condition, {
          StringEquals: {
            'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
            'token.actions.githubusercontent.com:sub': subject,
          },
        });
      }
    }
    for (const other of ENVIRONMENT_NAMES.filter((other) => other !== name)) {
      const repository = `repo:example@123/app@456:environment:${getEnvironment(other).githubEnvironment}`;
      assert.throws(
        () => deploymentAccessTemplate(environment, { repository }),
        {
          message: `--oidc-repository subject must use environment:${environment.githubEnvironment} for ${name}.`,
        },
      );
    }
    if (environment.githubEnvironment !== name) {
      assert.throws(
        () =>
          deploymentAccessTemplate(environment, {
            repository: `repo:example/app:environment:${name}`,
          }),
        /subject must use environment:/,
      );
    }
  });
}

test('QA OIDC trust accepts the complete immutable subject from workflow diagnostics', () => {
  const repository =
    'repo:naveenila-dev@355588435/release-stride@1504983540:environment:qa';
  const template = deploymentAccessTemplate(getEnvironment('qa'), {
    account: '123456789012',
    region: 'ap-southeast-2',
    repository,
  });
  const trust =
    template.Resources.GitHubDeployRole.Properties.AssumeRolePolicyDocument
      .Statement[0];
  assert.equal(
    trust.Condition.StringEquals['token.actions.githubusercontent.com:sub'],
    repository,
  );
});

test('OIDC rejects malformed, wildcard, and custom subjects', () => {
  for (const repository of [
    undefined,
    null,
    123,
    '',
    ' ',
    'example/app ',
    ' example/app',
    'example@abc/app@456',
    'example@123/app@',
    'example/*',
    'repo:example/*:environment:qa',
    'repo:example/app:environment:*',
    'repo:example/app',
    'example/app:environment:qa',
    'repo:example/app:ref:refs/heads/qa',
    'repo:example/app:pull_request',
    'repo:example/app:environment:qa:ref:refs/heads/qa',
    'repo:repo:example/app:environment:qa',
  ]) {
    assert.throws(
      () => deploymentAccessTemplate(getEnvironment('qa'), { repository }),
      /--oidc-repository/,
      String(repository),
    );
  }
});
test('local deploys enforce the branch and approval boundary', () => {
  const source = { ci: false, env: {}, head: sha, branch: 'dev', dirty: false };
  assert.doesNotThrow(() =>
    validateDeploymentSource(getEnvironment('dev'), source),
  );
  assert.throws(() => validateDeploymentSource(getEnvironment('qa'), source));
  for (const name of ['stage', 'prod'])
    assert.throws(() =>
      validateDeploymentSource(getEnvironment(name), {
        ...source,
        branch: getEnvironment(name).branch,
      }),
    );
});
