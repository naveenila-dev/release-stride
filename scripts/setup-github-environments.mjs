import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { getEnvironment } from '../deployment/environments.mjs';

// Run after bootstrap-aws.sh using a gh login with repository administration access.
function gh(args, input) {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(result.stderr || 'GitHub CLI failed.');
  return result.stdout.trim() ? JSON.parse(result.stdout) : undefined;
}
function api(method, path, body) {
  return gh(
    [
      'api',
      '--method',
      method,
      '-H',
      'X-GitHub-Api-Version: 2026-03-10',
      path,
      ...(body === undefined ? [] : ['--input', '-']),
    ],
    body === undefined ? undefined : JSON.stringify(body),
  );
}
async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      repository: { type: 'string' },
      reviewers: { type: 'string' },
      'prevent-self-review': { type: 'boolean', default: false },
    },
  });
  if (positionals.length !== 1)
    throw new Error(
      'Use: node scripts/setup-github-environments.mjs dev|qa|stage|prod --repository owner/repo [--reviewers login,team:org/slug]',
    );
  const environment = getEnvironment(positionals[0]);
  const settings = JSON.parse(
    await readFile(
      new URL(`../.local/deployment/${environment.name}.json`, import.meta.url),
      'utf8',
    ),
  );
  const repository = values.repository;
  if (
    !repository ||
    repository !== settings.repository ||
    !/^[\w.-]+\/[\w.-]+$/.test(repository)
  )
    throw new Error('--repository must match the bootstrap settings.');
  if (
    settings.environment !== environment.name ||
    !/^\d{12}$/.test(settings.accountId) ||
    !/^[a-z]{2}-[a-z]+-\d+$/.test(settings.region) ||
    settings.roleArn !==
      `arn:aws:iam::${settings.accountId}:role/ReleaseStride-${environment.name}-GitHubDeploy`
  )
    throw new Error('Invalid bootstrap settings.');
  const names =
    values.reviewers
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean) || [];
  if (names.length > 6)
    throw new Error('GitHub supports at most six reviewers.');
  if (['stage', 'prod'].includes(environment.name) && !names.length)
    throw new Error('Staging and production require --reviewers.');
  const reviewers = names.map((name) => {
    const team = /^team:([\w.-]+)\/([\w.-]+)$/.exec(name);
    if (team)
      return {
        type: 'Team',
        id: api('GET', `orgs/${team[1]}/teams/${team[2]}`).id,
      };
    if (!/^[\w-]+$/.test(name)) throw new Error(`Invalid reviewer ${name}.`);
    return { type: 'User', id: api('GET', `users/${name}`).id };
  });
  const path = `repos/${repository}/environments/${environment.githubEnvironment}`;
  let result;
  try {
    result = api('PUT', path, {
      // Do not request reviewer/wait-timer features for automatic environments:
      // private repositories may support environments without those paid features.
      ...(reviewers.length
        ? {
            reviewers,
            prevent_self_review: values['prevent-self-review'],
            can_admins_bypass: false,
          }
        : {}),
      deployment_branch_policy: {
        protected_branches: false,
        custom_branch_policies: true,
      },
    });
  } catch (error) {
    if (/billing plan|supports the required reviewers/i.test(error.message)) {
      throw new Error(
        `GitHub cannot configure approval rules for ${environment.githubEnvironment} on this repository's plan. ` +
          'Private/internal repositories need GitHub Enterprise for environment required reviewers; Pro/Team support these rules only for public repositories. ' +
          'The required approval gate has not been removed. See docs/aws-environments.md for options.\n' +
          error.message,
      );
    }
    throw error;
  }
  if (
    ['stage', 'prod'].includes(environment.name) &&
    !result.protection_rules?.some(
      (rule) => rule.type === 'required_reviewers' && rule.reviewers?.length,
    )
  ) {
    throw new Error(
      'GitHub did not enable required reviewers. Check plan support before deploying.',
    );
  }
  const pages = gh([
    'api',
    '--paginate',
    '--slurp',
    `${path}/deployment-branch-policies?per_page=100`,
  ]);
  const policies = pages.flatMap((page) => page.branch_policies);
  for (const policy of policies) {
    if (
      policy.name !== environment.branch ||
      (policy.type ?? 'branch') !== 'branch'
    )
      api('DELETE', `${path}/deployment-branch-policies/${policy.id}`);
  }
  if (
    !policies.some(
      (policy) =>
        policy.name === environment.branch &&
        (policy.type ?? 'branch') === 'branch',
    )
  ) {
    api('POST', `${path}/deployment-branch-policies`, {
      name: environment.branch,
      type: 'branch',
    });
  }
  for (const [name, value] of Object.entries({
    AWS_ACCOUNT_ID: settings.accountId,
    AWS_REGION: settings.region,
    AWS_DEPLOY_ROLE_ARN: settings.roleArn,
  })) {
    const result = spawnSync(
      'gh',
      [
        'variable',
        'set',
        name,
        '--repo',
        repository,
        '--env',
        environment.githubEnvironment,
        '--body',
        value,
      ],
      { stdio: 'inherit' },
    );
    if (result.error || result.status !== 0)
      throw new Error(`Could not set ${name}.`);
  }
  console.log(
    `Configured ${environment.githubEnvironment}: only ${environment.branch} can deploy${reviewers.length ? ', with explicit approval' : ''}.`,
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
