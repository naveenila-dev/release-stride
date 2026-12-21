import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ send: vi.fn(), client: vi.fn(), readFile: vi.fn() }));
vi.mock('@aws-sdk/client-secrets-manager', () => {
  class Command { constructor(public input: Record<string, unknown>) {} }
  return {
    SecretsManagerClient: class { constructor(options: unknown) { mocks.client(options); } send = mocks.send; },
    DescribeSecretCommand: Command, CreateSecretCommand: Command, GetSecretValueCommand: Command, PutSecretValueCommand: Command
  };
});
vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }));

// Dynamic paths let the JavaScript CLI entry points also be exercised by TypeScript tests.
const configureModule = '../scripts/configure.mjs';
const urlModule = '../scripts/set-app-url.mjs';
const keyModule = '../scripts/set-github-key.mjs';
const { configure } = await import(configureModule);
const { setAppUrl } = await import(urlModule);
const { setGithubKey } = await import(keyModule);
const appUrl = 'https://d123example.cloudfront.net';
const configuration = { appUrl: 'https://old.cloudfront.net', authSecret: 'keep-existing-session-secret', googleClientId: 'keep-provider' };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('AWS_REGION', '');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  mocks.send.mockResolvedValue({ SecretString: JSON.stringify(configuration) });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('environment configuration secrets', () => {
  it('creates separate session and webhook secrets for all four environments', async () => {
    const secrets = [];
    for (const name of ['dev', 'qa', 'stage', 'prod']) {
      mocks.send.mockRejectedValueOnce({ name: 'ResourceNotFoundException' });
      await configure(['--environment', name, '--admin-email', 'Admin@Example.com']);
      const [describe, create] = mocks.send.mock.calls.slice(-2).map(([command]) => command.input);
      expect(describe.SecretId).toBe(`release-stride/${name}/config`);
      expect(create.Name).toBe(`release-stride/${name}/config`);
      const secret = JSON.parse(create.SecretString);
      expect(secret.adminEmails).toEqual(['admin@example.com']);
      expect(secret.appUrl).toBe('');
      secrets.push(secret);
    }
    expect(new Set(secrets.map(secret => secret.authSecret)).size).toBe(4);
    expect(new Set(secrets.map(secret => secret.githubWebhookSecret)).size).toBe(4);
    expect(mocks.client).toHaveBeenCalledWith({ region: 'ap-southeast-2' });
  });

  it('preserves existing configuration and the legacy default', async () => {
    await configure(['--admin-email', 'admin@example.com']);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].input).toEqual({ SecretId: 'git-pipeline/config' });
  });

  it('does not create configuration when an existing secret cannot be inspected', async () => {
    mocks.send.mockRejectedValueOnce({ name: 'AccessDeniedException' });
    await expect(configure(['--environment', 'prod', '--admin-email', 'admin@example.com'])).rejects.toMatchObject({ name: 'AccessDeniedException' });
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});

describe('post-deployment configuration updates', () => {
  it('updates only the selected stack secret and preserves its other fields', async () => {
    mocks.readFile.mockResolvedValue(JSON.stringify({
      'ReleaseStride-qa': { AppUrl: appUrl, Environment: 'qa', ConfigSecretName: 'release-stride/qa/config' },
      'ReleaseStride-prod': { AppUrl: 'https://dproduction.cloudfront.net' }
    }));
    await setAppUrl(['--environment', 'qa']);
    expect(mocks.readFile).toHaveBeenCalledWith('dist/outputs/qa.json', 'utf8');
    expect(mocks.send.mock.calls[0][0].input).toEqual({ SecretId: 'release-stride/qa/config' });
    const update = mocks.send.mock.calls[1][0].input;
    expect(update.SecretId).toBe('release-stride/qa/config');
    expect(JSON.parse(update.SecretString)).toEqual({ ...configuration, appUrl });
  });

  it.each([
    { 'ReleaseStride-dev': { AppUrl: appUrl, Environment: 'dev' } },
    { 'ReleaseStride-prod': { AppUrl: appUrl, Environment: 'stage', ConfigSecretName: 'release-stride/prod/config' } },
    { 'ReleaseStride-prod': { AppUrl: appUrl, Environment: 'prod', ConfigSecretName: 'release-stride/stage/config' } },
    { 'ReleaseStride-prod': { AppUrl: 'https://attacker.example', Environment: 'prod', ConfigSecretName: 'release-stride/prod/config' } }
  ])('rejects outputs for a different environment or URL before contacting AWS', async outputs => {
    mocks.readFile.mockResolvedValue(JSON.stringify(outputs));
    await expect(setAppUrl(['--environment', 'prod', '--outputs', 'selected.json'])).rejects.toThrow();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('honors an explicit region and legacy outputs', async () => {
    vi.stubEnv('AWS_REGION', 'us-west-2');
    mocks.readFile.mockResolvedValue(JSON.stringify({ GitPipeline: { AppUrl: appUrl } }));
    await setAppUrl([]);
    expect(mocks.readFile).toHaveBeenCalledWith('dist/outputs.json', 'utf8');
    expect(mocks.client).toHaveBeenCalledWith({ region: 'us-west-2' });
    expect(mocks.send.mock.calls[1][0].input.SecretId).toBe('git-pipeline/config');
  });

  it('stores a PEM only in the selected environment without logging its contents', async () => {
    const key = '-----BEGIN PRIVATE KEY-----\nexample-private-key\n-----END PRIVATE KEY-----';
    mocks.readFile.mockResolvedValue(key);
    await setGithubKey(['downloaded.pem', '--environment', 'stage']);
    expect(mocks.send.mock.calls[0][0].input.SecretId).toBe('release-stride/stage/config');
    const update = mocks.send.mock.calls[1][0].input;
    expect(update.SecretId).toBe('release-stride/stage/config');
    expect(JSON.parse(update.SecretString)).toEqual({ ...configuration, githubPrivateKey: key });
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('example-private-key'));
  });
});

it.each([configure, setAppUrl, setGithubKey])('rejects unknown environments before reading files or contacting AWS', async run => {
  await expect(run(['--environment', 'production'])).rejects.toThrow('Unknown environment');
  expect(mocks.readFile).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});
