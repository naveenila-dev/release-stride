import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import {
  registerGithubApp,
  appManifest,
  receiveManifestCode,
} from '../scripts/register-github-app.mjs';
import { getEnvironment } from '../deployment/environments.mjs';

const origin = 'https://release.example.com';
const arn =
  'arn:aws:secretsmanager:ap-southeast-2:111111111111:secret:release-stride/config-abcdef';
const config = {
  appUrl: origin,
  authSecret: 'private-session-secret',
  adminEmails: ['admin@example.com'],
  googleClientId: 'private-google',
  githubClientId: 'private-oauth-id',
  githubClientSecret: 'private-oauth-secret',
  githubAppId: '',
  githubPrivateKey: '',
  githubWebhookSecret: 'private-placeholder',
  futureField: { preserved: true },
};
const app = {
  id: 123,
  slug: 'release-stride-example',
  pem: '-----BEGIN RSA PRIVATE KEY-----\nprivate-pem\n-----END RSA PRIVATE KEY-----',
  webhook_secret: 'private-webhook',
  client_id: 'unused-app-client',
  client_secret: 'unused-app-secret',
};

function fixture({
  configuration = config,
  failure,
  result = app,
  status = 201,
  changeOnRead = false,
  raceOnSave = false,
} = {}) {
  const calls = [],
    logs = [],
    fetches = [],
    callbacks = [];
  let current = 'original-version-00000000000000000',
    reads = 0;
  const versions = new Map([[current, configuration]]);
  const client = {
    send: async (command) => {
      const name = command.constructor.name,
        input = command.input;
      calls.push({ name, input });
      if (failure?.(name, input)) throw new Error('private-upstream-error');
      if (name === 'GetSecretValueCommand') {
        if (++reads > 1 && changeOnRead) current = 'changed-by-another-writer';
        return {
          ARN: arn,
          VersionId: current,
          SecretString: JSON.stringify(configuration),
        };
      }
      if (name === 'PutSecretValueCommand') {
        assert.ok(!input.VersionStages.includes('AWSCURRENT'));
        versions.set(input.ClientRequestToken, JSON.parse(input.SecretString));
        if (raceOnSave) current = 'changed-by-another-writer';
        return { VersionId: input.ClientRequestToken };
      }
      if (name === 'UpdateSecretVersionStageCommand') {
        if (input.VersionStage === 'AWSCURRENT') {
          assert.equal(
            input.RemoveFromVersionId,
            current,
            'concurrent write must block activation',
          );
          current = input.MoveToVersionId;
        }
        return {};
      }
      assert.fail(`Unexpected command ${name}`);
    },
  };
  return {
    calls,
    logs,
    fetches,
    callbacks,
    versions,
    current: () => current,
    options: {
      env: { AWS_REGION: 'ap-southeast-2' },
      log: (line) => logs.push(line),
      client,
      receiveCode: async (options) => {
        callbacks.push(options);
        options.onReady('http://127.0.0.1:1234/register/example');
        return 'temporaryCode123';
      },
      fetch: async (...args) => {
        fetches.push(args);
        return { status, json: async () => result };
      },
    },
  };
}
const writes = (f) =>
  f.calls.filter((call) => call.name !== 'GetSecretValueCommand');

test('manifest configures repository integration without user sign-in, workflow write or organization permissions', () => {
  const manifest = appManifest(origin, 'http://127.0.0.1:1234/callback');
  assert.deepEqual(manifest.default_permissions, {
    contents: 'write',
    pull_requests: 'write',
    administration: 'write',
    checks: 'read',
    statuses: 'read',
    deployments: 'read',
    actions: 'read',
    metadata: 'read',
  });
  assert.deepEqual(manifest.default_events, ['push', 'pull_request', 'delete']);
  assert.deepEqual(manifest.hook_attributes, {
    url: origin + '/api/webhooks/github',
    active: true,
  });
  assert.equal(manifest.public, false);
  assert.equal(manifest.request_oauth_on_install, false);
  assert.equal(manifest.callback_urls, undefined);
});

test('default preflight reads configuration without starting registration, calling GitHub or writing secrets', async () => {
  const f = fixture();
  await registerGithubApp([], f.options);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(writes(f), []);
  assert.equal(f.callbacks.length, 0);
  assert.equal(f.fetches.length, 0);
  assert.match(f.logs.join('\n'), /no resources changed/);
  assert.match(f.logs.join('\n'), /111111111111/);
  assert.doesNotMatch(f.logs.join('\n'), /private-/);
});

test('approved registration preserves unrelated config and activates only the matching configuration version', async () => {
  const f = fixture();
  await registerGithubApp(
    ['--apply', '--organization', 'Example-Team'],
    f.options,
  );
  assert.equal(f.callbacks[0].organization, 'Example-Team');
  assert.equal(f.callbacks[0].origin, origin);
  assert.deepEqual(f.versions.get(f.current()), {
    ...config,
    githubAppId: '123',
    githubPrivateKey: app.pem,
    githubWebhookSecret: app.webhook_secret,
  });
  assert.deepEqual(
    writes(f).map((call) => call.name),
    [
      'PutSecretValueCommand',
      'UpdateSecretVersionStageCommand',
      'UpdateSecretVersionStageCommand',
    ],
  );
  assert.ok(writes(f).every((call) => call.input.SecretId === arn));
  assert.equal(f.fetches.length, 1);
  assert.equal(
    f.fetches[0][0],
    'https://api.github.com/app-manifests/temporaryCode123/conversions',
  );
  assert.equal(f.fetches[0][1].method, 'POST');
  assert.equal(f.fetches[0][1].redirect, 'error');
  assert.ok(f.fetches[0][1].signal instanceof AbortSignal);
  assert.match(
    f.logs.join('\n'),
    /https:\/\/github.com\/apps\/release-stride-example\/installations\/new/,
  );
  assert.doesNotMatch(
    f.logs.join('\n'),
    /private-|unused-app-|temporaryCode123/,
  );
});

for (const environment of ['dev', 'qa', 'stage', 'prod']) {
  test(`${environment}: preflight selects its configuration secret and supports its default region`, async () => {
    const f = fixture();
    await registerGithubApp(['--environment', environment], {
      ...f.options,
      env: {},
    });
    assert.equal(
      f.calls[0].input.SecretId,
      getEnvironment(environment).secretName,
    );
    assert.deepEqual(writes(f), []);
  });
}

for (const [label, settings, pattern] of [
  [
    'existing app',
    {
      configuration: {
        ...config,
        githubAppId: '123',
        githubPrivateKey: app.pem,
      },
    },
    /credentials already exist/,
  ],
  [
    'incomplete app',
    { configuration: { ...config, githubPrivateKey: app.pem } },
    /credentials already exist/,
  ],
  [
    'missing origin',
    { configuration: { ...config, appUrl: '' } },
    /deployed HTTPS origin/,
  ],
  [
    'path in origin',
    { configuration: { ...config, appUrl: origin + '/app' } },
    /deployed HTTPS origin/,
  ],
  [
    'insecure origin',
    { configuration: { ...config, appUrl: 'http://localhost:5173' } },
    /deployed HTTPS origin/,
  ],
  [
    'credentials in URL',
    {
      configuration: {
        ...config,
        appUrl: 'https://private-user:private-pass@example.com',
      },
    },
    /deployed HTTPS origin/,
  ],
  [
    'invalid configuration',
    { configuration: null },
    /versioned JSON configuration/,
  ],
  [
    'read denied',
    { failure: (name) => name === 'GetSecretValueCommand' },
    /Could not read configuration/,
  ],
]) {
  test(`${label}: blocks registration before creating an App`, async () => {
    const f = fixture(settings);
    await assert.rejects(
      registerGithubApp(['--apply'], f.options),
      (error) =>
        pattern.test(error.message) && !error.message.includes('private-'),
    );
    assert.equal(f.callbacks.length, 0);
    assert.equal(f.fetches.length, 0);
    assert.deepEqual(writes(f), []);
  });
}

for (const [label, settings] of [
  ['GitHub failure', { status: 422 }],
  ['invalid credentials', { result: { ...app, pem: '' } }],
  ['invalid App ID', { result: { ...app, id: '123' } }],
  ['missing webhook secret', { result: { ...app, webhook_secret: '' } }],
  ['unsafe install link', { result: { ...app, slug: 'example/../../bad' } }],
  ['concurrent configuration edit', { changeOnRead: true }],
]) {
  test(`${label}: does not write and provides redacted manual recovery guidance`, async () => {
    const f = fixture(settings);
    await assert.rejects(
      registerGithubApp(['--apply'], f.options),
      (error) =>
        /manual setup/.test(error.message) &&
        !/private-|temporaryCode/.test(error.message),
    );
    assert.deepEqual(writes(f), []);
    assert.equal(f.fetches.length, 1);
  });
}

for (const settings of [
  { failure: (name) => name === 'PutSecretValueCommand' },
  {
    failure: (name, input) =>
      name === 'UpdateSecretVersionStageCommand' &&
      input.VersionStage === 'AWSCURRENT',
  },
  { raceOnSave: true },
]) {
  test('failed or concurrent credential activation retains the current configuration and reports recovery', async () => {
    const f = fixture(settings);
    await assert.rejects(
      registerGithubApp(['--apply'], f.options),
      /staged registration secret version is retained/,
    );
    assert.notEqual(f.versions.get(f.current())?.githubAppId, '123');
    assert.doesNotMatch(f.logs.join('\n'), /Saved GitHub App credentials/);
    assert.equal(f.fetches.length, 1);
  });
}

test('label cleanup failure reports successful storage without repeating registration', async () => {
  const f = fixture({
    failure: (name, input) =>
      name === 'UpdateSecretVersionStageCommand' &&
      input.VersionStage !== 'AWSCURRENT',
  });
  await registerGithubApp(['--apply'], f.options);
  assert.equal(f.versions.get(f.current()).githubAppId, '123');
  assert.match(f.logs.join('\n'), /Credentials are current/);
});

test('timeouts, network errors and invalid callbacks do not leak upstream errors or start writes', async () => {
  for (const patch of [
    {
      receiveCode: async () => {
        throw new Error('private-callback-error');
      },
    },
    { receiveCode: async () => '../private-code' },
    {
      fetch: async () => {
        throw new Error('private-network-error');
      },
    },
    {
      fetch: async () => ({
        status: 201,
        json: async () => {
          throw new Error('private-invalid-json');
        },
      }),
    },
  ]) {
    const f = fixture();
    await assert.rejects(
      registerGithubApp(['--apply'], { ...f.options, ...patch }),
      (error) =>
        /Inspect your GitHub App settings/.test(error.message) &&
        !/private-/.test(error.message),
    );
    assert.deepEqual(writes(f), []);
  }
});

test('help, invalid organization and unknown environment require no AWS calls', async () => {
  const f = fixture();
  await registerGithubApp(['--help'], f.options);
  for (const args of [
    ['--organization', 'example/other'],
    ['--environment', 'missing'],
  ]) {
    await assert.rejects(registerGithubApp(args, f.options));
  }
  await assert.rejects(
    registerGithubApp([], { ...f.options, env: {} }),
    /Set AWS_REGION/,
  );
  assert.equal(f.calls.length, 0);
});

function get(url, headers = {}) {
  return new Promise((accept, reject) => {
    const req = httpRequest(url, { headers }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () =>
        accept({
          status: response.statusCode,
          headers: response.headers,
          body,
        }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}
const unescapeHtml = (value) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

for (const organization of [undefined, 'Example-Team']) {
  test(`loopback registration validates host, state and code before returning a callback (${organization ?? 'personal'})`, async () => {
    const controller = new AbortController();
    let ready;
    const readyUrl = new Promise((accept) => {
      ready = accept;
    });
    const result = receiveManifestCode({
      origin,
      organization,
      onReady: ready,
      signal: controller.signal,
    });
    try {
      const url = await readyUrl;
      assert.equal(new URL(url).hostname, '127.0.0.1');
      const page = await get(url);
      assert.equal(page.status, 200);
      assert.equal(page.headers['cache-control'], 'no-store');
      assert.equal(page.headers['referrer-policy'], 'no-referrer');
      assert.match(
        page.headers['content-security-policy'],
        /frame-ancestors 'none'/,
      );
      const action = new URL(
        unescapeHtml(page.body.match(/action="([^"]+)"/)[1]),
      );
      assert.equal(action.origin, 'https://github.com');
      assert.equal(
        action.pathname,
        organization
          ? `/organizations/${organization}/settings/apps/new`
          : '/settings/apps/new',
      );
      const manifest = JSON.parse(
        unescapeHtml(page.body.match(/name="manifest" value="([^"]+)"/)[1]),
      );
      assert.equal(manifest.redirect_url, new URL('/callback', url).href);
      assert.doesNotMatch(page.body, /private-|client_secret/);
      assert.equal((await get(url, { host: 'untrusted.example' })).status, 403);
      assert.equal((await get(new URL('/', url))).status, 404);
      for (const query of [
        'code=abc',
        'state=wrong&code=abc',
        `state=${action.searchParams.get('state')}&code=../bad`,
        `state=${action.searchParams.get('state')}&code=abc&code=def`,
      ]) {
        assert.equal(
          (await get(new URL(`/callback?${query}`, url))).status,
          400,
        );
      }
      const callback = new URL(manifest.redirect_url);
      callback.searchParams.set('state', action.searchParams.get('state'));
      callback.searchParams.set('code', 'acceptedCode123');
      assert.equal((await get(callback)).status, 200);
      assert.equal(await result, 'acceptedCode123');
      await assert.rejects(get(url));
    } finally {
      controller.abort();
      await result.catch(() => {});
    }
  });
}

test('canceled loopback registration closes its listener', async () => {
  const controller = new AbortController();
  let url;
  const result = receiveManifestCode({
    origin,
    signal: controller.signal,
    onReady: (ready) => {
      url = ready;
      controller.abort();
    },
  });
  await assert.rejects(result, /timed out or was canceled/);
  await assert.rejects(get(url));
});
