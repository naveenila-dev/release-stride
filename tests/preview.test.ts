import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { build } from 'esbuild';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createPreview } from '../src/preview/server';
import { DemoNotice, PreviewReset } from '../src/web/demo-preview';

const origin = 'https://preview.example';
let directory: string, webDirectory: string, workerFile: URL;
const previews: ReturnType<typeof createPreview>[] = [];
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'release-stride-preview-'));
  webDirectory = join(directory, 'web');
  await mkdir(join(webDirectory, 'assets'), { recursive: true });
  await writeFile(
    join(webDirectory, 'index.html'),
    '<html>Preview fixture</html>',
  );
  await writeFile(
    join(webDirectory, 'assets', 'test.js'),
    'console.log("preview");',
  );
  await writeFile(join(directory, 'secret.js'), 'private-test-content');
  await symlink(
    join(directory, 'secret.js'),
    join(webDirectory, 'assets', 'escape.js'),
  );
  workerFile = pathToFileURL(join(directory, 'worker.cjs'));
  await build({
    entryPoints: ['src/preview/worker.ts'],
    outfile: workerFile.pathname,
    bundle: true,
    platform: 'node',
    target: 'node26',
    format: 'cjs',
    logLevel: 'silent',
  });
});
afterEach(async () => {
  await Promise.all(previews.splice(0).map((preview) => preview.close()));
  vi.unstubAllEnvs();
});
afterAll(() => rm(directory, { recursive: true, force: true }));
function preview(extra: Partial<Parameters<typeof createPreview>[0]> = {}) {
  const app = createPreview({
    origin,
    workerFile,
    webDirectory,
    maxSessions: 2,
    ...extra,
  });
  previews.push(app);
  return app;
}
function call(
  app: ReturnType<typeof createPreview>,
  path: string,
  cookie = '',
  data?: unknown,
  headers: Record<string, string> = {},
) {
  return app.handle(
    new Request(origin + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        cookie,
        ...(data === undefined
          ? {}
          : { origin, 'content-type': 'application/json' }),
        ...headers,
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
  );
}
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');

it('isolates concurrent visitors, scenario resets, locks and selective promotions', async () => {
  const app = preview();
  const [first, second] = await Promise.all([
    call(app, '/api/me'),
    call(app, '/api/me'),
  ]);
  const a = cookieOf(first),
    b = cookieOf(second);
  expect(a).not.toBe(b);
  expect(await first.json()).toMatchObject({
    demo: true,
    preview: true,
    user: { role: 'admin' },
  });
  const untouched = await (await call(app, '/api/pipelines/demo', b)).json();
  expect(
    (await call(app, '/api/demo-scenario', a, { scenario: 'selective' }))
      .status,
  ).toBe(200);
  const board = await (await call(app, '/api/pipelines/demo', a)).json();
  const body = {
    itemIds: board.items.slice(0, 2).map((item: { id: string }) => item.id),
    sourceIndex: 0,
  };
  expect((await call(app, '/api/pipelines/demo/advance', a, body)).status).toBe(
    200,
  );
  expect((await call(app, '/api/pipelines/demo/advance', a, body)).status).toBe(
    200,
  );
  const advanced = await (await call(app, '/api/pipelines/demo', a)).json();
  expect(
    advanced.items.map((item: { stageIndex: number }) => item.stageIndex),
  ).toEqual([1, 1, 0]);
  expect(await (await call(app, '/api/pipelines/demo', b)).json()).toEqual(
    untouched,
  );
  expect(
    (await call(app, '/api/demo-scenario', b, { scenario: 'conflict' })).status,
  ).toBe(200);
  expect(await (await call(app, '/api/demo-scenario', a)).json()).toEqual({
    scenario: 'selective',
  });
  expect(await (await call(app, '/api/pipelines/demo', a)).json()).toEqual(
    advanced,
  );
});

it('preserves owner-to-manager conflict handoff in an isolated visitor', async () => {
  const app = preview();
  const cookie = cookieOf(await call(app, '/api/me'));
  await call(app, '/api/demo-scenario', cookie, { scenario: 'conflict' });
  const developer = `${cookie}; demo-role=developer`;
  expect(
    (
      await call(
        app,
        '/api/pipelines/demo/promotions/demo-conflict/submit-resolution',
        developer,
        {},
      )
    ).status,
  ).toBe(200);
  const body = { itemIds: ['demo-0'], sourceIndex: 0 };
  expect(
    (await call(app, '/api/pipelines/demo/advance', developer, body)).status,
  ).toBe(403);
  expect(
    (await call(app, '/api/pipelines/demo/advance', cookie, body)).status,
  ).toBe(200);
  const board = await (await call(app, '/api/pipelines/demo', cookie)).json();
  expect(board.items[0].stageIndex).toBe(1);
  expect(board.requests[0].status).toBe('resolved');
});

it('strips inherited live configuration, Lambda flags, runtime injections and credentials', async () => {
  vi.stubEnv('DEMO_MODE', 'false');
  vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', 'live-function');
  vi.stubEnv('CONFIG_SECRET_ARN', 'invalid-live-secret');
  vi.stubEnv('AWS_PROFILE', 'invalid-live-profile');
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'private-key');
  vi.stubEnv('NODE_OPTIONS', '--require=/missing-injected-module');
  const app = preview();
  const response = await call(app, '/api/me');
  expect(response.status).toBe(200);
  const cookie = cookieOf(response);
  expect(await response.json()).toMatchObject({ demo: true, preview: true });
  const health = await (
    await call(app, '/api/pipelines/demo/integration-health', cookie)
  ).json();
  expect(health.simulated).toBe(true);
  expect(JSON.stringify(health)).not.toContain('private-key');
  expect(
    await (
      await call(app, '/api/github/installation', cookie, {
        repository: 'acme/example',
      })
    ).json(),
  ).toMatchObject({ simulated: true });
  const before = await (await call(app, '/api/pipelines', cookie)).json();
  const setup = await call(app, '/api/pipelines/preflight', cookie, {
    repository: 'acme/example',
    installationId: 1,
    stages: [
      { name: 'QA', branch: 'qa' },
      { name: 'Production', branch: 'main' },
    ],
  });
  expect(setup.status).toBe(200);
  expect(await setup.json()).toEqual({
    simulated: true,
    branches: [
      { branch: 'qa', sourceBranch: 'main' },
      { branch: 'main', sourceBranch: null },
    ],
  });
  expect(await (await call(app, '/api/pipelines', cookie)).json()).toEqual(
    before,
  );
});

it('expires state and rejects stale mutations rather than applying them to new fixtures', async () => {
  let now = Date.now();
  const app = preview({ now: () => now });
  const initial = await call(app, '/api/me'),
    cookie = cookieOf(initial);
  await call(app, '/api/demo-scenario', cookie, { scenario: 'grouped' });
  now += 31 * 60_000;
  const stale = await call(app, '/api/demo-scenario', cookie, {
    scenario: 'selective',
  });
  expect(stale.status).toBe(409);
  expect(await stale.text()).toContain('expired');
  const fresh = await call(app, '/api/demo-scenario', cookie);
  expect(cookieOf(fresh)).not.toBe(cookie);
  expect(await fresh.json()).toEqual({ scenario: 'overview' });
});

it('resets just one visitor and returns its role to administrator', async () => {
  const app = preview();
  const a = cookieOf(await call(app, '/api/me')),
    b = cookieOf(await call(app, '/api/me'));
  await call(app, '/api/demo-scenario', a, { scenario: 'selective' });
  await call(app, '/api/demo-scenario', b, { scenario: 'grouped' });
  const reset = await call(
    app,
    '/api/preview/reset',
    a + '; demo-role=developer',
    {},
  );
  expect(reset.status).toBe(200);
  expect(reset.headers.getSetCookie()).toEqual(
    expect.arrayContaining([
      expect.stringContaining('Max-Age=0'),
      expect.stringContaining('demo-role=admin'),
    ]),
  );
  expect(await (await call(app, '/api/demo-scenario', b)).json()).toEqual({
    scenario: 'grouped',
  });
  expect(
    (await call(app, '/api/demo-scenario', a, { scenario: 'conflict' })).status,
  ).toBe(409);
});

it('bounds active visitors without evicting existing sessions and leaves health and assets available', async () => {
  const app = preview({ maxSessions: 1 });
  const cookie = cookieOf(await call(app, '/api/me'));
  const full = await call(
    app,
    '/api/me',
    '__Host-release-stride-preview=forged',
  );
  expect(full.status).toBe(503);
  expect(full.headers.get('retry-after')).toBe('60');
  expect((await call(app, '/api/me', cookie)).status).toBe(200);
  expect((await call(app, '/api/health')).status).toBe(200);
  expect((await call(app, '/')).status).toBe(200);
});

it('bounds concurrent requests and releases pending requests on shutdown', async () => {
  // First establish a real session, then use a small worker fixture that responds
  // only to its first request to model a stuck simulation.
  const file = join(directory, 'stuck.cjs');
  await writeFile(
    file,
    `const p = require('node:worker_threads').parentPort; let first = true; p.on('message', ({id}) => { if(first) { first = false; p.postMessage({ id, status: 200, headers: [], body: '{}' }); } });`,
  );
  const app = preview({ workerFile: pathToFileURL(file) });
  const cookie = cookieOf(await call(app, '/api/me'));
  const pending = Array.from({ length: 8 }, () => call(app, '/api/me', cookie));
  expect((await call(app, '/api/me', cookie)).status).toBe(429);
  await app.close();
  expect(
    (await Promise.all(pending)).every((response) => response.status === 409),
  ).toBe(true);
});

it('bounds mutations and ends the session once the interaction limit is reached', async () => {
  const app = preview(),
    cookie = cookieOf(await call(app, '/api/me'));
  for (let i = 0; i < 200; i++)
    expect(
      (await call(app, '/api/demo-role', cookie, { role: 'admin' })).status,
    ).toBe(200);
  const response = await call(app, '/api/demo-role', cookie, { role: 'admin' });
  expect(response.status).toBe(409);
  expect(await response.text()).toContain('interaction limit');
});

it('blocks live integration entry points, cross-site requests and oversized input before allocating a visitor', async () => {
  const app = preview({ maxSessions: 1 });
  for (const path of [
    '/api/auth/signin',
    '/api/auth/callback/google',
    '/api/webhooks/github',
  ])
    expect((await call(app, path, '', {})).status).toBe(404);
  expect(
    (
      await call(app, '/api/me', '', undefined, {
        'sec-fetch-site': 'cross-site',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await call(
        app,
        '/api/demo-role',
        '',
        {},
        { origin: 'https://other.example' },
      )
    ).status,
  ).toBe(403);
  expect(
    (await call(app, '/api/demo-role', '', { value: 'a'.repeat(32_768) }))
      .status,
  ).toBe(413);
  expect(
    (await app.handle(new Request('https://other.example/api/me'))).status,
  ).toBe(403);
  const response = await call(app, '/api/me');
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie()[0];
  for (const flag of [
    '__Host-',
    'Secure',
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=',
  ])
    expect(cookie).toContain(flag);
});

it('serves only built UI assets, prevents symlink escapes and marks all responses private', async () => {
  const app = preview();
  const page = await call(app, '/');
  expect(await page.text()).toContain('Preview fixture');
  expect(page.headers.get('cache-control')).toBe('no-store');
  expect(page.headers.get('content-security-policy')).toContain(
    "connect-src 'self'",
  );
  expect(page.headers.get('x-frame-options')).toBe('DENY');
  expect((await call(app, '/assets/test.js')).headers.get('content-type')).toBe(
    'text/javascript',
  );
  for (const path of [
    '/.env',
    '/assets/test.js.map',
    '/assets/escape.js',
    '/api/../secret.js',
  ])
    expect((await call(app, path)).status).toBe(404);
});

it('rejects unsafe preview origins and distinguishes local and visitor-isolated UI', () => {
  for (const value of [
    'http://public.example',
    origin + '/',
    origin + '/path',
    'https://user:secret@preview.example',
  ])
    expect(() => preview({ origin: value })).toThrow('origin');
  const html = renderToStaticMarkup(
    React.createElement(DemoNotice, { preview: true }),
  );
  for (const text of [
    'PREVIEW SIMULATION',
    'invented data only',
    'isolated',
    '30 minutes',
  ])
    expect(html).toContain(text);
  expect(renderToStaticMarkup(React.createElement(DemoNotice, {}))).toContain(
    'LOCAL DEMO',
  );
  expect(renderToStaticMarkup(React.createElement(PreviewReset))).toContain(
    'Start fresh preview',
  );
});
