import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEnvironment, ENVIRONMENT_NAMES } from '../deployment/environments.mjs';
import { validateDeploymentSource, deploymentAccessTemplate } from '../scripts/aws-environments.mjs';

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
