import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  SecretsManagerClient,
  GetSecretValueCommand,
  PutSecretValueCommand,
} from '@aws-sdk/client-secrets-manager';
import {
  DEFAULT_INSTALLATION,
  getEnvironment,
} from '../deployment/environments.mjs';

export async function setAppUrl(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: { environment: { type: 'string' }, outputs: { type: 'string' } },
  });
  const environment =
    values.environment === undefined
      ? undefined
      : getEnvironment(values.environment);
  const stackName = environment?.stackName ?? DEFAULT_INSTALLATION.stackName;
  const secretName = environment?.secretName ?? DEFAULT_INSTALLATION.secretName;
  const outputFile =
    values.outputs ??
    (environment
      ? `dist/outputs/${values.environment}.json`
      : 'dist/outputs.json');
  const outputs = JSON.parse(await readFile(outputFile, 'utf8'));
  const stack = outputs[stackName];
  if (!stack || typeof stack !== 'object' || Array.isArray(stack)) {
    throw new Error(
      `Expected stack ${stackName} in ${outputFile}; refusing to update ${secretName}.`,
    );
  }
  if (
    (environment && stack.Environment !== values.environment) ||
    (stack.ConfigSecretName !== undefined &&
      stack.ConfigSecretName !== secretName)
  ) {
    throw new Error(`Deployment outputs do not match ${secretName}.`);
  }
  const appUrl = stack.AppUrl;
  if (
    typeof appUrl !== 'string' ||
    !/^https:\/\/[a-z0-9]+\.cloudfront\.net$/.test(appUrl)
  ) {
    throw new Error(
      'Unexpected app URL; expected the deployed HTTPS CloudFront origin.',
    );
  }
  const client = new SecretsManagerClient({
    region: process.env.AWS_REGION || environment?.region,
  });
  const secret = await client.send(
    new GetSecretValueCommand({ SecretId: secretName }),
  );
  if (!secret.SecretString)
    throw new Error(
      `Configuration secret ${secretName} must contain JSON text.`,
    );
  const config = JSON.parse(secret.SecretString);
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw new Error(`Invalid configuration in ${secretName}.`);
  config.appUrl = appUrl;
  await client.send(
    new PutSecretValueCommand({
      SecretId: secretName,
      SecretString: JSON.stringify(config),
    }),
  );
  console.log(
    `App: ${appUrl}\nGoogle callback: ${appUrl}/api/auth/callback/google\nGitHub callback: ${appUrl}/api/auth/callback/github\nAdd provider credentials to ${secretName}. Cached settings refresh within 60 seconds.`,
  );
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
)
  await setAppUrl();
