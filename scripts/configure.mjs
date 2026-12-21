import { SecretsManagerClient, CreateSecretCommand, DescribeSecretCommand } from '@aws-sdk/client-secrets-manager';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
const { values } = parseArgs({ options: { 'admin-email': { type: 'string' }, 'google-domain': { type: 'string', default: '' } } });
const email = values['admin-email']?.toLowerCase();
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Use: npm run configure -- --admin-email you@company.com [--google-domain company.com]');
const client = new SecretsManagerClient({});
try { await client.send(new DescribeSecretCommand({ SecretId: 'git-pipeline/config' })); console.log('Configuration secret already exists; it was not changed.'); }
catch (e) {
  if (e.name !== 'ResourceNotFoundException') throw e;
  await client.send(new CreateSecretCommand({ Name: 'git-pipeline/config', Description: 'ReleaseStride OAuth and GitHub App configuration', SecretString: JSON.stringify({ appUrl: '', authSecret: randomBytes(48).toString('base64url'), adminEmails: [email], allowedEmails: [], allowedGoogleDomain: values['google-domain'], googleClientId: '', googleClientSecret: '', githubClientId: '', githubClientSecret: '', githubAppId: '', githubPrivateKey: '', githubWebhookSecret: randomBytes(32).toString('hex') }) }));
  console.log('Created git-pipeline/config. Provider credentials must be added after deployment.');
}
