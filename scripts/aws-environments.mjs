import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { getEnvironment } from '../deployment/environments.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const usage = `Usage:
  AWS_PROFILE=<profile> AWS_ACCOUNT_ID=<12-digit-id> bash scripts/bootstrap-aws.sh <dev|qa|stage|prod> --repository owner/repo --admin-email you@example.com [--google-domain example.com] [--oidc-repository owner@OWNER_ID/repo@REPO_ID]
  AWS_PROFILE=<profile> AWS_ACCOUNT_ID=<12-digit-id> bash scripts/deploy.sh <dev|qa>
  bash scripts/deploy.sh <dev|qa|stage|prod> --ci   # Protected GitHub Actions job only
--oidc-repository also accepts repo:owner@OWNER_ID/repo@REPO_ID:environment:<GitHub-environment> matching the selected target.
AWS_REGION defaults to the selected environment's configured region.`;

function deploymentOidcSubject(environment, repository) {
  const subject =
    typeof repository === 'string' &&
    /^repo:([^:]+):environment:([^:]+)$/.exec(repository);
  if (subject) {
    if (subject[2] !== environment.githubEnvironment) {
      throw new Error(
        `--oidc-repository subject must use environment:${environment.githubEnvironment} for ${environment.name}.`,
      );
    }
    repository = subject[1];
  }
  if (
    typeof repository !== 'string' ||
    !/^[\w.-]+(?:@\d+)?\/[\w.-]+(?:@\d+)?$/.test(repository)
  ) {
    throw new Error(
      `Invalid --oidc-repository. Use owner/repo, owner@OWNER_ID/repo@REPO_ID, or repo:owner@OWNER_ID/repo@REPO_ID:environment:${environment.githubEnvironment}.`,
    );
  }
  return `repo:${repository}:environment:${environment.githubEnvironment}`;
}

export function bootstrapArguments(environment, account, region) {
  return [
    '--no-install',
    'cdk',
    'bootstrap',
    `aws://${account}/${region}`,
    '--app',
    'node infra/bootstrap.mjs',
    '--qualifier',
    environment.bootstrapQualifier,
    '--toolkit-stack-name',
    `ReleaseStride-CDKToolkit-${environment.name}`,
  ];
}

function run(
  command,
  args,
  { capture = false, allowFailure = false, input } = {},
) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: process.env,
    encoding: 'utf8',
    stdio: capture
      ? ['pipe', 'pipe', 'pipe']
      : [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
    input,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    if (capture && result.stderr) process.stderr.write(result.stderr);
    throw new Error(
      `${command} failed (exit ${result.status ?? result.signal}).`,
    );
  }
  return capture ? result : undefined;
}

export function validateDeploymentSource(
  environment,
  { ci, env, branch, head, dirty },
) {
  if (ci) {
    if (
      env.GITHUB_ACTIONS !== 'true' ||
      env.GITHUB_EVENT_NAME !== 'push' ||
      env.GITHUB_REF !== `refs/heads/${environment.branch}` ||
      env.GITHUB_SHA !== head
    ) {
      throw new Error(
        'CI deployment requires the exact checked commit from a push to the mapped branch.',
      );
    }
  } else {
    if (environment.name === 'stage' || environment.name === 'prod') {
      throw new Error(
        'Staging and production deploy through GitHub Actions with environment approval.',
      );
    }
    if (branch !== environment.branch)
      throw new Error(
        `Switch to ${environment.branch} before deploying ${environment.name}.`,
      );
  }
  if (dirty)
    throw new Error('Commit or stash local changes before deployment.');
}

export function deploymentAccessTemplate(
  environment,
  { account, region, repository, partition = 'aws' },
) {
  const roleArn = (role) =>
    `arn:${partition}:iam::${account}:role/cdk-${environment.bootstrapQualifier}-${role}-role-${account}-${region}`;
  return {
    AWSTemplateFormatVersion: '2010-09-09',
    Description: `ReleaseStride ${environment.name} GitHub Actions deployment access`,
    Resources: {
      GitHubDeployRole: {
        Type: 'AWS::IAM::Role',
        Properties: {
          RoleName: `ReleaseStride-${environment.name}-GitHubDeploy`,
          MaxSessionDuration: 3600,
          AssumeRolePolicyDocument: {
            Version: '2012-10-17',
            Statement: [
              {
                Effect: 'Allow',
                Principal: {
                  Federated: `arn:${partition}:iam::${account}:oidc-provider/token.actions.githubusercontent.com`,
                },
                Action: 'sts:AssumeRoleWithWebIdentity',
                Condition: {
                  StringEquals: {
                    'token.actions.githubusercontent.com:aud':
                      'sts.amazonaws.com',
                    'token.actions.githubusercontent.com:sub':
                      deploymentOidcSubject(environment, repository),
                  },
                },
              },
            ],
          },
          Policies: [
            {
              PolicyName: 'DeploySelectedEnvironment',
              PolicyDocument: {
                Version: '2012-10-17',
                Statement: [
                  {
                    Effect: 'Allow',
                    Action: 'sts:AssumeRole',
                    Resource: ['deploy', 'file-publishing', 'lookup'].map(
                      roleArn,
                    ),
                  },
                  {
                    Effect: 'Allow',
                    Action: [
                      'secretsmanager:DescribeSecret',
                      'secretsmanager:GetSecretValue',
                      'secretsmanager:PutSecretValue',
                    ],
                    Resource: `arn:${partition}:secretsmanager:${region}:${account}:secret:${environment.secretName}-??????`,
                  },
                ],
              },
            },
          ],
          Tags: [
            { Key: 'Application', Value: 'ReleaseStride' },
            { Key: 'Environment', Value: environment.name },
          ],
        },
      },
    },
    Outputs: {
      DeployRoleArn: { Value: { 'Fn::GetAtt': ['GitHubDeployRole', 'Arn'] } },
    },
  };
}

async function bootstrap(environment, values, identity) {
  if (!values.repository || !/^[\w.-]+\/[\w.-]+$/.test(values.repository))
    throw new Error('--repository owner/repo is required.');
  if (
    !values['admin-email'] ||
    !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values['admin-email'])
  )
    throw new Error('--admin-email is required.');
  const repository = values['oidc-repository'] ?? values.repository;
  const region = process.env.AWS_REGION;
  const partition = identity.Arn.split(':')[1];
  if (partition !== 'aws')
    throw new Error(
      'This CloudFront application currently supports the AWS commercial partition.',
    );
  const template = deploymentAccessTemplate(environment, {
    account: identity.Account,
    region,
    repository,
    partition,
  });
  const directory = resolve(root, '.local', 'deployment');
  await mkdir(directory, { recursive: true });

  // Explicit target and qualifier keep bootstrap assets and roles separate for each environment.
  run('npx', bootstrapArguments(environment, identity.Account, region));

  const providerArn = `arn:${partition}:iam::${identity.Account}:oidc-provider/token.actions.githubusercontent.com`;
  const provider = run(
    'aws',
    [
      'iam',
      'get-open-id-connect-provider',
      '--open-id-connect-provider-arn',
      providerArn,
      '--output',
      'json',
    ],
    { capture: true, allowFailure: true },
  );
  if (provider.status !== 0) {
    if (!provider.stderr.includes('NoSuchEntity'))
      throw new Error(
        `Cannot inspect the GitHub OIDC provider: ${provider.stderr.trim()}`,
      );
    const path = resolve(directory, 'github-oidc.json');
    await writeFile(
      path,
      JSON.stringify(
        {
          AWSTemplateFormatVersion: '2010-09-09',
          Resources: {
            GitHubOidc: {
              Type: 'AWS::IAM::OIDCProvider',
              DeletionPolicy: 'Retain',
              UpdateReplacePolicy: 'Retain',
              Properties: {
                Url: 'https://token.actions.githubusercontent.com',
                ClientIdList: ['sts.amazonaws.com'],
              },
            },
          },
        },
        null,
        2,
      ),
    );
    run('aws', [
      'cloudformation',
      'deploy',
      '--stack-name',
      'ReleaseStride-GitHubOidc',
      '--template-file',
      path,
      '--capabilities',
      'CAPABILITY_IAM',
      '--no-fail-on-empty-changeset',
    ]);
  } else if (
    !JSON.parse(provider.stdout).ClientIDList?.includes('sts.amazonaws.com')
  ) {
    throw new Error(
      'Existing GitHub OIDC provider must include audience sts.amazonaws.com.',
    );
  }

  const path = resolve(directory, `${environment.name}-access.json`);
  await writeFile(path, JSON.stringify(template, null, 2));
  run('aws', [
    'cloudformation',
    'deploy',
    '--stack-name',
    `ReleaseStride-${environment.name}-DeploymentAccess`,
    '--template-file',
    path,
    '--capabilities',
    'CAPABILITY_NAMED_IAM',
    '--no-fail-on-empty-changeset',
  ]);
  const configure = [
    'scripts/configure.mjs',
    '--environment',
    environment.name,
    '--admin-email',
    values['admin-email'],
  ];
  if (values['google-domain'])
    configure.push('--google-domain', values['google-domain']);
  run(process.execPath, configure);
  const settings = {
    environment: environment.name,
    repository: values.repository,
    accountId: identity.Account,
    region,
    roleArn: `arn:${partition}:iam::${identity.Account}:role/ReleaseStride-${environment.name}-GitHubDeploy`,
  };
  await writeFile(
    resolve(directory, `${environment.name}.json`),
    `${JSON.stringify(settings, null, 2)}\n`,
  );
  console.log(
    `Ready: ${environment.name} in ${identity.Account}/${region}.\nNext: node scripts/setup-github-environments.mjs ${environment.name} --repository ${values.repository}${['stage', 'prod'].includes(environment.name) ? ' --reviewers APPROVER_LOGIN' : ''}`,
  );
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ci: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      repository: { type: 'string' },
      'admin-email': { type: 'string' },
      'google-domain': { type: 'string' },
      'oidc-repository': { type: 'string' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const [command, name, ...extra] = positionals;
  if (!['bootstrap', 'deploy'].includes(command) || !name || extra.length)
    throw new Error(usage);
  const environment = getEnvironment(name);
  if (Number(process.versions.node.split('.')[0]) < 26)
    throw new Error('Use Node.js 26 or newer, matching the app runtime.');
  process.env.AWS_REGION ||= environment.region;
  process.env.AWS_DEFAULT_REGION = process.env.AWS_REGION;
  if (!/^\d{12}$/.test(process.env.AWS_ACCOUNT_ID || ''))
    throw new Error(
      'Set AWS_ACCOUNT_ID to the expected 12-digit target account.',
    );
  if (command === 'deploy') {
    validateDeploymentSource(environment, {
      ci: values.ci,
      env: process.env,
      branch: run('git', ['branch', '--show-current'], {
        capture: true,
      }).stdout.trim(),
      head: run('git', ['rev-parse', 'HEAD'], { capture: true }).stdout.trim(),
      dirty: Boolean(
        run('git', ['status', '--porcelain'], { capture: true }).stdout.trim(),
      ),
    });
  }
  const identity = JSON.parse(
    run('aws', ['sts', 'get-caller-identity', '--output', 'json'], {
      capture: true,
    }).stdout,
  );
  if (identity.Account !== process.env.AWS_ACCOUNT_ID)
    throw new Error(
      `AWS account mismatch: expected ${process.env.AWS_ACCOUNT_ID}, got ${identity.Account}.`,
    );
  console.log(
    `${command}: ${environment.name} (${environment.branch}) -> ${identity.Account}/${process.env.AWS_REGION}, stack ${environment.stackName}`,
  );
  if (command === 'bootstrap') {
    await bootstrap(environment, values, identity);
    return;
  }
  // Secrets are provisioned once by bootstrap, never implicitly copied across environments.
  run(
    'aws',
    [
      'secretsmanager',
      'describe-secret',
      '--secret-id',
      environment.secretName,
      '--query',
      'ARN',
      '--output',
      'text',
    ],
    { capture: true },
  );
  if (!values.ci) {
    run('npm', ['run', 'typecheck']);
    run('npm', ['test']);
  }
  run('npm', ['run', 'build']);
  await mkdir(resolve(root, 'dist', 'outputs'), { recursive: true });
  const outputs = `dist/outputs/${name}.json`;
  const args = [
    '--no-install',
    'cdk',
    'deploy',
    environment.stackName,
    '--context',
    `environment=${name}`,
    '--toolkit-stack-name',
    `ReleaseStride-CDKToolkit-${name}`,
    '--outputs-file',
    outputs,
    '--output',
    `cdk.out/${name}`,
  ];
  if (values.ci) args.push('--ci', '--require-approval', 'never');
  run('npx', args);
  run(process.execPath, [
    'scripts/set-app-url.mjs',
    '--environment',
    name,
    '--outputs',
    outputs,
  ]);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
