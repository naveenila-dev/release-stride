import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEnvironment, ENVIRONMENT_NAMES } from '../deployment/environments.mjs';
import { validateDeploymentSource, deploymentAccessTemplate, bootstrapArguments } from '../scripts/aws-environments.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('bootstrap app passes CLI stack selection without application assets', () => {
  const outdir = mkdtempSync(join(tmpdir(), 'release-stride-bootstrap-'));
  try {
    const environment = getEnvironment('dev');
    const args = bootstrapArguments(environment, '123456789012', environment.region);
    const app = args[args.indexOf('--app') + 1];
    assert.equal(app, 'node infra/bootstrap.mjs');
    const result = spawnSync(process.execPath, ['node_modules/aws-cdk/bin/cdk', 'synth',
      '--app', app, '--output', outdir, '--no-lookups', '--quiet'], {
      cwd: new URL('../', import.meta.url), encoding: 'utf8', env: { ...process.env, CDK_OUTDIR: outdir }
    });
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8'));
    const stacks = Object.values(manifest.artifacts ?? {}).filter(artifact => artifact.type === 'aws:cloudformation:stack');
    assert.equal(stacks.length, 1);
    const template = JSON.parse(readFileSync(join(outdir, stacks[0].properties.templateFile), 'utf8'));
    assert.deepEqual(template.Resources ?? {}, {});
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});

const sha = 'abc123';
for (const name of ENVIRONMENT_NAMES) {
  const environment = getEnvironment(name);
  test(`${name}: CI deploy accepts only its push commit`, () => {
    const source = { ci: true, branch: '', head: sha, dirty: false,
      env: { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF: `refs/heads/${environment.branch}`, GITHUB_SHA: sha } };
    assert.doesNotThrow(() => validateDeploymentSource(environment, source));
    for (const patch of [{ GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REF: 'refs/heads/work/1' }, { GITHUB_SHA: 'old' }, { GITHUB_ACTIONS: 'false' }]) {
      assert.throws(() => validateDeploymentSource(environment, { ...source, env: { ...source.env, ...patch } }));
    }
    assert.throws(() => validateDeploymentSource(environment, { ...source, dirty: true }));
  });
  test(`${name}: AWS trust and permissions select one environment`, () => {
    const template = deploymentAccessTemplate(environment, { account: '123456789012', region: environment.region, repository: 'example/app' });
    const properties = template.Resources.GitHubDeployRole.Properties;
    const trust = properties.AssumeRolePolicyDocument.Statement[0];
    assert.equal(trust.Condition.StringEquals['token.actions.githubusercontent.com:sub'], `repo:example/app:environment:${environment.githubEnvironment}`);
    assert.equal(trust.Condition.StringEquals['token.actions.githubusercontent.com:aud'], 'sts.amazonaws.com');
    const grants = properties.Policies[0].PolicyDocument.Statement;
    assert.ok(grants[0].Resource.every(arn => arn.includes(`cdk-${environment.bootstrapQualifier}-`)));
    assert.ok(grants[1].Resource.endsWith(`${environment.secretName}-??????`));
    assert.equal(grants[1].Action.includes('secretsmanager:CreateSecret'), false);
  });
}
test('local deploys enforce the branch and approval boundary', () => {
  const source = { ci: false, env: {}, head: sha, branch: 'dev', dirty: false };
  assert.doesNotThrow(() => validateDeploymentSource(getEnvironment('dev'), source));
  assert.throws(() => validateDeploymentSource(getEnvironment('qa'), source));
  for (const name of ['stage', 'prod']) assert.throws(() => validateDeploymentSource(getEnvironment(name), { ...source, branch: getEnvironment(name).branch }));
});
