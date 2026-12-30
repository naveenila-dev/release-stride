import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULT_INSTALLATION } from '../deployment/environments.mjs';

const { stackName, secretName } = DEFAULT_INSTALLATION;
const guide = 'docs/aws-deployment.md';
const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Captured output may contain credentials: callers receive only named diagnostics.
function execute(command, args, { env, visible = false } = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    env,
    stdio: visible ? 'inherit' : 'pipe',
  });
  return {
    ok: !result.error && result.status === 0,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

export function validateConfig(config) {
  if (
    !config ||
    typeof config !== 'object' ||
    Array.isArray(config) ||
    typeof config.authSecret !== 'string' ||
    config.authSecret.length < 32 ||
    !Array.isArray(config.adminEmails) ||
    !config.adminEmails.length ||
    config.adminEmails.some(
      (email) => typeof email !== 'string' || !emailPattern.test(email),
    )
  ) {
    throw new Error(
      `Repair authSecret and adminEmails in ${secretName}; existing configuration was not changed.`,
    );
  }
  if (
    config.appUrl &&
    (typeof config.appUrl !== 'string' ||
      !/^https:\/\/[a-z0-9]+\.cloudfront\.net$/.test(config.appUrl))
  ) {
    throw new Error(
      `Repair appUrl in ${secretName}; expected the deployed HTTPS CloudFront origin.`,
    );
  }
  for (const [first, second] of [
    ['googleClientId', 'googleClientSecret'],
    ['githubClientId', 'githubClientSecret'],
    ['githubAppId', 'githubPrivateKey'],
  ]) {
    if (
      Boolean(config[first]) !== Boolean(config[second]) ||
      [first, second].some(
        (key) => config[key] && typeof config[key] !== 'string',
      )
    ) {
      throw new Error(
        `Configure both ${first} and ${second} in ${secretName}, or leave both blank.`,
      );
    }
  }
}

export async function install(
  args = process.argv.slice(2),
  { run = execute, env = process.env, log = console.log } = {},
) {
  const { values } = parseArgs({
    args,
    options: {
      apply: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      'admin-email': { type: 'string' },
      'google-domain': { type: 'string' },
    },
  });
  if (values.help) {
    log(
      'Usage: npm run install:aws -- [--apply] [--admin-email you@company.com] [--google-domain company.com]\nSet AWS_PROFILE and AWS_REGION first. Without --apply, only read-only checks run.\nThis command installs the default ReleaseStride stack; named maintainer environments use deploy:env.',
    );
    return;
  }
  const region = env.AWS_REGION;
  if (!region || !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region))
    throw new Error(
      'Set AWS_REGION explicitly to the intended AWS region, then retry.',
    );
  const commandEnv = {
    ...env,
    AWS_REGION: region,
    AWS_DEFAULT_REGION: region,
    AWS_PAGER: '',
    AWS_CLI_AUTO_PROMPT: 'off',
  };
  const call = (command, commandArgs, visible = false) =>
    run(command, commandArgs, { env: commandEnv, visible });
  for (const [command, commandArgs, pattern, minimum] of [
    ['node', ['--version'], /^v(\d+)\./, 26],
    ['npm', ['--version'], /^(\d+)\./, 11],
    ['git', ['--version'], /^git version (\d+)\./, 2],
    ['aws', ['--version'], /^aws-cli\/(\d+)\./, 2],
  ]) {
    const result = call(command, commandArgs);
    const match = result.stdout.trim().match(pattern);
    if (!result.ok || !match || Number(match[1]) < minimum)
      throw new Error(`Install ${command} version ${minimum}+ and retry.`);
    log(`${command}: version check passed`);
  }
  const aws = (commandArgs, missingPattern) => {
    const result = call('aws', [...commandArgs, '--output', 'json']);
    if (!result.ok) {
      if (missingPattern?.test(result.stderr)) return undefined;
      throw new Error(
        `AWS ${commandArgs[0]} ${commandArgs[1]} failed. Check profile/session, region and permissions; then retry. Provider output was withheld.`,
      );
    }
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw new Error(
        `AWS ${commandArgs[0]} returned an invalid response; no configuration was changed.`,
      );
    }
  };
  const identity = aws(['sts', 'get-caller-identity']);
  if (!/^\d{12}$/.test(identity.Account))
    throw new Error(
      'AWS returned an invalid account ID. Check the selected profile.',
    );
  log(
    `Target: account ${identity.Account}, region ${region}, stack ${stackName}`,
  );
  const secret = aws(
    ['secretsmanager', 'get-secret-value', '--secret-id', secretName],
    /\(ResourceNotFoundException\)/,
  );
  let config;
  if (secret) {
    try {
      config = JSON.parse(secret.SecretString);
    } catch {
      throw new Error(
        `Repair the JSON text in ${secretName}; its contents were not printed or changed.`,
      );
    }
    validateConfig(config);
    log(`Existing ${secretName} configuration will be preserved.`);
  } else {
    if (!emailPattern.test(values['admin-email'] ?? ''))
      throw new Error(
        'Next: rerun with --admin-email you@company.com to create the missing configuration.',
      );
    const domain = values['google-domain'];
    if (
      domain &&
      (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]{2,}$/i.test(domain) ||
        domain.toLowerCase() === 'gmail.com')
    ) {
      throw new Error(
        'Use a Google Workspace domain, or omit --google-domain for individual email admission.',
      );
    }
    log(`Configuration is missing; --apply will create ${secretName}.`);
  }
  const bootstrap = aws(
    ['cloudformation', 'describe-stacks', '--stack-name', 'CDKToolkit'],
    /\(ValidationError\).*does not exist/,
  );
  const stack = aws(
    ['cloudformation', 'describe-stacks', '--stack-name', stackName],
    /\(ValidationError\).*does not exist/,
  );
  for (const response of [bootstrap, stack]) {
    if (
      response &&
      ![
        'CREATE_COMPLETE',
        'UPDATE_COMPLETE',
        'UPDATE_ROLLBACK_COMPLETE',
      ].includes(response.Stacks?.[0]?.StackStatus)
    ) {
      throw new Error(
        'A CloudFormation stack is busy or requires recovery. Inspect its events before retrying installation.',
      );
    }
  }
  log(
    `CDK bootstrap: ${bootstrap ? 'present (CDK will check compatibility)' : 'missing; --apply will bootstrap this account/region'}`,
  );
  const appUrl = stack?.Stacks?.[0]?.Outputs?.find(
    (output) => output.OutputKey === 'AppUrl',
  )?.OutputValue;
  if (appUrl && !/^https:\/\/[a-z0-9]+\.cloudfront\.net$/.test(appUrl))
    throw new Error(
      'Unexpected stack AppUrl; inspect the selected stack before retrying.',
    );
  if (config?.appUrl && config.appUrl !== appUrl)
    throw new Error(
      `Configured appUrl does not match this stack. Verify the account/region and repair ${secretName} before retrying.`,
    );
  const callbacks = (origin) => {
    log(
      `App: ${origin}\nGoogle callback: ${origin}/api/auth/callback/google\nGitHub callback: ${origin}/api/auth/callback/github\nGitHub webhook: ${origin}/api/webhooks/github`,
    );
  };
  if (appUrl) callbacks(appUrl);
  else
    log(
      'Callback URLs will use the generated HTTPS CloudFront origin; exact URLs are printed after deployment.',
    );
  log(
    `Deployment needs CloudFormation, IAM/PassRole, Lambda, API Gateway, CloudFront, S3, DynamoDB, CodeBuild, Logs and Secrets Manager permissions. See ${guide}.`,
  );
  log(
    'Charges can include secrets, storage, backups, logs, traffic and worker builds. Set an AWS Budget alert.',
  );
  log(
    'Cleanup: npx cdk destroy. DynamoDB, frontend S3, configuration secret and CDK bootstrap resources remain and may incur charges; review them separately.',
  );
  if (!values.apply) {
    log(
      'Checks passed; no resources changed. Next: rerun this command with --apply to build, configure, bootstrap and deploy.',
    );
    return;
  }
  const required = (command, commandArgs, step) => {
    if (!call(command, commandArgs, true).ok)
      throw new Error(
        `${step} failed. Fix the reported problem and rerun install:aws with the same arguments; existing configuration is preserved.`,
      );
  };
  required('npm', ['run', 'typecheck'], 'Type checking');
  required('npm', ['test'], 'Tests');
  required('npm', ['run', 'test:deployment'], 'Deployment tests');
  required('npm', ['run', 'build'], 'Build');
  if (!secret) {
    const configureArgs = [
      'scripts/configure.mjs',
      '--admin-email',
      values['admin-email'],
    ];
    if (values['google-domain'])
      configureArgs.push('--google-domain', values['google-domain']);
    // SDK failures can include request details: do not stream configuration output.
    if (!call('node', configureArgs).ok)
      throw new Error(
        'Configuration creation failed. Check Secrets Manager permissions and retry; existing configuration is preserved.',
      );
  }
  required(
    'npx',
    ['--no-install', 'cdk', 'bootstrap', `aws://${identity.Account}/${region}`],
    'CDK bootstrap',
  );
  required('npm', ['run', 'deploy'], 'Deployment or app URL update');
  const deployed = aws([
    'cloudformation',
    'describe-stacks',
    '--stack-name',
    stackName,
  ]);
  const origin = deployed.Stacks?.[0]?.Outputs?.find(
    (output) => output.OutputKey === 'AppUrl',
  )?.OutputValue;
  if (!origin || !/^https:\/\/[a-z0-9]+\.cloudfront\.net$/.test(origin))
    throw new Error(
      'Deployment completed without a valid AppUrl. Inspect stack outputs before configuring callbacks.',
    );
  callbacks(origin);
  const currentSecret = aws([
    'secretsmanager',
    'get-secret-value',
    '--secret-id',
    secretName,
  ]);
  let current;
  try {
    current = JSON.parse(currentSecret.SecretString);
  } catch {
    throw new Error(
      `Read the configuration in ${secretName} and follow ${guide}, steps 5–8. Secret contents were withheld.`,
    );
  }
  validateConfig(current);
  if (!current.googleClientId && !current.githubClientId) {
    log(
      `Next: configure a sign-in provider in ${guide}, steps 5–6. Store credentials only in ${secretName}, then configure the GitHub App in step 7.`,
    );
  } else if (!current.githubAppId || !current.githubWebhookSecret) {
    log(
      `Next: complete GitHub App credentials and webhook setup in ${guide}, step 7. Repository access is separate from sign-in.`,
    );
  } else {
    log(
      `Next: verify provider callback registrations, install the GitHub App on your repository, then sign in and create your first pipeline (${guide}, steps 7–9).`,
    );
  }
  log(
    'Rerunning installation does not register providers or verify live GitHub delivery.',
  );
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    await install();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
