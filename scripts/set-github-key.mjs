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

export async function setGithubKey(args = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { environment: { type: 'string' } },
  });
  const environment =
    values.environment === undefined
      ? undefined
      : getEnvironment(values.environment);
  if (positionals.length !== 1) {
    throw new Error(
      'Use: node scripts/set-github-key.mjs [--environment dev|qa|stage|prod] /path/to/downloaded-private-key.pem',
    );
  }
  const key = await readFile(positionals[0], 'utf8');
  if (!key.includes('PRIVATE KEY-----'))
    throw new Error('Expected a PEM private key.');
  const secretName = environment?.secretName ?? DEFAULT_INSTALLATION.secretName;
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
  config.githubPrivateKey = key;
  await client.send(
    new PutSecretValueCommand({
      SecretId: secretName,
      SecretString: JSON.stringify(config),
    }),
  );
  console.log(
    `Stored the GitHub App private key in ${secretName}. Its contents were not printed.`,
  );
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
)
  await setGithubKey();
