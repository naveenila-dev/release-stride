import {
  SecretsManagerClient,
  CreateSecretCommand,
  DescribeSecretCommand,
} from '@aws-sdk/client-secrets-manager';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  DEFAULT_INSTALLATION,
  getEnvironment,
} from '../deployment/environments.mjs';

export async function configure(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      environment: { type: 'string' },
      'admin-email': { type: 'string' },
      'google-domain': { type: 'string', default: '' },
    },
  });
  const environment =
    values.environment === undefined
      ? undefined
      : getEnvironment(values.environment);
  const email = values['admin-email']?.trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new Error(
      'Use: npm run configure -- [--environment dev|qa|stage|prod] --admin-email you@company.com [--google-domain company.com]',
    );
  }
  const secretName = environment?.secretName ?? DEFAULT_INSTALLATION.secretName;
  const client = new SecretsManagerClient({
    region: process.env.AWS_REGION || environment?.region,
  });
  try {
    await client.send(new DescribeSecretCommand({ SecretId: secretName }));
    console.log(
      `Configuration secret ${secretName} already exists; it was not changed.`,
    );
  } catch (error) {
    if (error.name !== 'ResourceNotFoundException') throw error;
    await client.send(
      new CreateSecretCommand({
        Name: secretName,
        Description: `ReleaseStride${environment ? ` ${environment.name}` : ''} OAuth and GitHub App configuration`,
        SecretString: JSON.stringify({
          appUrl: '',
          authSecret: randomBytes(48).toString('base64url'),
          adminEmails: [email],
          allowedEmails: [],
          allowedGoogleDomain: values['google-domain'],
          googleClientId: '',
          googleClientSecret: '',
          githubClientId: '',
          githubClientSecret: '',
          githubAppId: '',
          githubPrivateKey: '',
          githubWebhookSecret: randomBytes(32).toString('hex'),
        }),
      }),
    );
    console.log(
      `Created ${secretName}. Provider credentials must be added after deployment.`,
    );
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
)
  await configure();
