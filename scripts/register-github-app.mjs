import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  SecretsManagerClient,
  GetSecretValueCommand,
  PutSecretValueCommand,
  UpdateSecretVersionStageCommand,
} from '@aws-sdk/client-secrets-manager';
import {
  DEFAULT_INSTALLATION,
  getEnvironment,
} from '../deployment/environments.mjs';

const permissions = Object.freeze({
  contents: 'write',
  pull_requests: 'write',
  administration: 'write',
  checks: 'read',
  statuses: 'read',
  deployments: 'read',
  actions: 'read',
  metadata: 'read',
});
const events = ['push', 'pull_request', 'delete'];
const guide = 'docs/aws-deployment.md#guided-github-app-registration';
const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );

export function appManifest(origin, redirectUrl) {
  return {
    name: 'ReleaseStride',
    url: origin,
    redirect_url: redirectUrl,
    public: false,
    hook_attributes: { url: `${origin}/api/webhooks/github`, active: true },
    default_permissions: { ...permissions },
    default_events: [...events],
    request_oauth_on_install: false,
  };
}

// Only the administrator's browser visits this temporary loopback listener.
// Private keys and webhook secrets never pass through its pages.
export async function receiveManifestCode({
  origin,
  organization,
  onReady,
  signal = AbortSignal.timeout(10 * 60_000),
}) {
  const state = randomBytes(32).toString('hex');
  const registrationPath = `/register/${randomBytes(32).toString('hex')}`;
  let localOrigin,
    consumed = false;
  let acceptCode, rejectCode;
  const result = new Promise((accept, reject) => {
    acceptCode = accept;
    rejectCode = reject;
  });
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; form-action https://github.com; frame-ancestors 'none'; base-uri 'none'",
    );
    const reply = (status, message) => {
      response.writeHead(status);
      response.end(message);
    };
    if (request.headers.host !== new URL(localOrigin).host)
      return reply(403, 'Unexpected host.');
    if (request.method !== 'GET')
      return reply(405, 'Use the registration link printed in the terminal.');
    const url = new URL(request.url, localOrigin);
    if (url.pathname === registrationPath && !consumed) {
      const action = `https://github.com/${organization ? `organizations/${organization}/settings` : 'settings'}/apps/new?state=${state}`;
      return reply(
        200,
        `<!doctype html><html lang="en"><meta charset="utf-8"><title>Register ReleaseStride GitHub App</title>
        <h1>Register repository access</h1><p>Target: ${escapeHtml(origin)}. Review the App name and permissions in GitHub.</p>
        <p>This creates a private GitHub App and stores its credentials in the AWS configuration selected in your terminal.
        Sign-in is configured separately. After registration, install the App on selected repositories.
        Keep reviews, checks and branch protections enabled.</p>
        <form method="post" action="${escapeHtml(action)}"><input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(appManifest(origin, `${localOrigin}/callback`)))}">
        <button type="submit">Review and create in GitHub</button></form></html>`,
      );
    }
    if (url.pathname !== '/callback')
      return reply(404, 'Use the registration link printed in the terminal.');
    const codes = url.searchParams.getAll('code'),
      states = url.searchParams.getAll('state');
    if (
      states.length !== 1 ||
      states[0] !== state ||
      codes.length !== 1 ||
      !/^[a-zA-Z0-9]{1,200}$/.test(codes[0])
    ) {
      return reply(
        400,
        'Invalid registration callback. Return to the original GitHub registration page.',
      );
    }
    if (consumed)
      return reply(
        409,
        'This callback was already received. Check your terminal.',
      );
    consumed = true;
    reply(
      200,
      'Registration callback received. Return to your terminal to confirm that credentials were saved and follow the installation steps.',
    );
    acceptCode(codes[0]);
  });
  const abort = () =>
    rejectCode(new Error('Registration timed out or was canceled.'));
  try {
    await new Promise((accept, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        accept();
      });
    });
    server.on('error', () =>
      rejectCode(new Error('Could not start the local registration listener.')),
    );
    localOrigin = `http://127.0.0.1:${server.address().port}`;
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else onReady(`${localOrigin}${registrationPath}`);
    return await result;
  } finally {
    signal.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  }
}

function readConfiguration(secret) {
  let config;
  try {
    config = JSON.parse(secret.SecretString);
  } catch {
    /* Return a safe diagnostic below. */
  }
  if (
    !config ||
    typeof config !== 'object' ||
    Array.isArray(config) ||
    !secret.VersionId
  ) {
    throw new Error(
      'Expected a versioned JSON configuration secret. Run installation first or repair it in Secrets Manager.',
    );
  }
  let url;
  try {
    url = new URL(config.appUrl);
  } catch {
    /* Return a safe diagnostic below. */
  }
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.origin !== config.appUrl ||
    url.username ||
    url.password
  ) {
    throw new Error(
      'Set appUrl to the deployed HTTPS origin without a path or trailing slash before registering the App.',
    );
  }
  if (config.githubAppId || config.githubPrivateKey) {
    throw new Error(
      'GitHub App credentials already exist or are incomplete. Use the manual setup to inspect or repair them; registration will not replace an existing App.',
    );
  }
  return config;
}

export async function registerGithubApp(
  args = process.argv.slice(2),
  {
    env = process.env,
    log = console.log,
    client,
    fetch: request = globalThis.fetch,
    receiveCode = receiveManifestCode,
  } = {},
) {
  const { values } = parseArgs({
    args,
    options: {
      apply: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      environment: { type: 'string' },
      organization: { type: 'string' },
    },
  });
  if (values.help) {
    log(
      `Usage: npm run register:github -- [--apply] [--organization YOUR_ORG] [--environment dev|qa|stage|prod]\nSet AWS_PROFILE and AWS_REGION for the installation first. Without --apply, only configuration is read.\nWith --apply, open the printed loopback URL in a browser on this computer and approve creation in GitHub within 10 minutes. See ${guide}.`,
    );
    return;
  }
  const environment =
    values.environment === undefined
      ? undefined
      : getEnvironment(values.environment);
  const organization = values.organization;
  if (
    organization !== undefined &&
    !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(organization)
  ) {
    throw new Error(
      'Use a GitHub organization login for --organization, without a URL or slashes.',
    );
  }
  const region = env.AWS_REGION || environment?.region;
  if (!region || !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region))
    throw new Error('Set AWS_REGION explicitly to the intended AWS region.');
  const secretName = environment?.secretName ?? DEFAULT_INSTALLATION.secretName;
  client ??= new SecretsManagerClient({ region });
  const read = async () => {
    try {
      return await client.send(
        new GetSecretValueCommand({ SecretId: secretName }),
      );
    } catch {
      throw new Error(
        'Could not read configuration. Check the AWS profile/session, region and secretsmanager:GetSecretValue permission.',
      );
    }
  };
  const secret = await read();
  const config = readConfiguration(secret);
  // The returned ARN identifies the account actually read, even with cross-account profiles.
  if (
    typeof secret.ARN !== 'string' ||
    !/^arn:[a-z-]+:secretsmanager:[a-z0-9-]+:\d{12}:secret:/.test(secret.ARN)
  ) {
    throw new Error(
      'AWS did not return the configuration secret ARN. Inspect the selected account and region.',
    );
  }
  log(`Target: ${secret.ARN}, region ${region}, app ${config.appUrl}`);
  log(
    `App owner: ${organization ? `organization ${organization}` : 'your signed-in personal GitHub account'}. A private App can only be installed by its owner; use --organization for organization repositories.`,
  );
  log(
    'Repository permissions: Contents and Pull requests write (branches/PRs); Administration write (collaborator invitations); Checks, Commit statuses, Deployments, Actions and Metadata read (diagnostics/discovery). Events: Push, Pull request, deletion. Workflows permission is not requested.',
  );
  log(
    'Keep required reviews, checks and branch protections; do not grant bypass access. App sign-in remains separately configured.',
  );
  if (!values.apply) {
    log(
      'Checks passed; no resources changed. Rerun with --apply to review and create the GitHub App and save its credentials.',
    );
    return;
  }
  log(
    'Creation stores the App ID, private key and generated webhook secret. It replaces the initial placeholder webhook secret. No repository is installed automatically.',
  );
  let appCreated = false;
  try {
    const code = await receiveCode({
      origin: config.appUrl,
      organization,
      onReady: (url) =>
        log(`Open on this computer (expires in 10 minutes): ${url}`),
    });
    if (typeof code !== 'string' || !/^[a-zA-Z0-9]{1,200}$/.test(code))
      throw new Error('Invalid registration code.');
    // Conversion is one-time: do not retry automatically or follow redirects with a code.
    const response = await request(
      `https://api.github.com/app-manifests/${code}/conversions`,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
          'User-Agent': 'ReleaseStride-setup',
        },
      },
    );
    appCreated = true;
    if (response.status !== 201)
      throw new Error('GitHub did not complete registration.');
    const app = await response.json();
    if (
      !Number.isSafeInteger(app.id) ||
      app.id < 1 ||
      typeof app.pem !== 'string' ||
      !app.pem.includes('PRIVATE KEY-----') ||
      typeof app.webhook_secret !== 'string' ||
      !app.webhook_secret.trim() ||
      typeof app.slug !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(app.slug)
    ) {
      throw new Error('GitHub returned incomplete App credentials.');
    }
    const latest = await read();
    if (latest.VersionId !== secret.VersionId)
      throw new Error('Configuration changed during registration.');
    // Stage the credentials before switching AWSCURRENT. RemoveFromVersionId makes
    // the switch fail if another writer changed the current version meanwhile.
    const versionId = randomUUID();
    const stage = `registration-${versionId}`;
    await client.send(
      new PutSecretValueCommand({
        SecretId: secret.ARN,
        ClientRequestToken: versionId,
        VersionStages: [stage],
        SecretString: JSON.stringify({
          ...config,
          githubAppId: String(app.id),
          githubPrivateKey: app.pem,
          githubWebhookSecret: app.webhook_secret,
        }),
      }),
    );
    await client.send(
      new UpdateSecretVersionStageCommand({
        SecretId: secret.ARN,
        VersionStage: 'AWSCURRENT',
        MoveToVersionId: versionId,
        RemoveFromVersionId: secret.VersionId,
      }),
    );
    log(
      `Saved GitHub App credentials in ${secretName}. Credential values were not printed. Allow up to 60 seconds for configuration refresh.`,
    );
    // Cleanup is cosmetic; a failure must not imply the completed save failed.
    try {
      await client.send(
        new UpdateSecretVersionStageCommand({
          SecretId: secret.ARN,
          VersionStage: stage,
          RemoveFromVersionId: versionId,
        }),
      );
    } catch {
      log(
        'Credentials are current; a temporary registration version label remains in Secrets Manager and can be removed manually.',
      );
    }
    log(
      `Next: open https://github.com/apps/${app.slug}/installations/new and select repositories. Record the installation ID from the installation settings URL, then create a pipeline and check integration health and Recent deliveries. See ${guide}.`,
    );
  } catch {
    throw new Error(
      `${appCreated ? 'GitHub registration or credential storage did not complete.' : 'Registration did not complete.'} Inspect your GitHub App settings before trying again; an App may already exist. If so, finish the manual setup instead of creating another App. Check AWS permissions and configuration changes; any staged registration secret version is retained for operator recovery. Provider details and credentials were withheld. See ${guide}.`,
    );
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    await registerGithubApp();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
