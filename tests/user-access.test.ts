import { beforeEach, expect, it, vi } from 'vitest';
import type { AuthConfig } from '@auth/core';
import type { Config } from '../src/server/config.js';
import type { RegisteredUser, UserAccessAction } from '../src/shared/types.js';

const state = vi.hoisted(() => ({
  records: new Map<string, any>(),
  tokens: new Map<string, any>(),
  settings: undefined as AuthConfig | undefined,
  save: vi.fn(),
  configuration: {} as Config,
}));
vi.mock('../src/server/config.js', () => ({
  demo: false,
  config: async () => state.configuration,
}));
vi.mock('@auth/core', () => ({
  Auth: async (request: Request, settings: AuthConfig) => {
    state.settings = settings;
    const token = state.tokens.get(request.headers.get('cookie') ?? '');
    if (!token) return Response.json({});
    return Response.json(
      await (settings.callbacks!.session as any)({ session: {}, token }),
    );
  },
}));
vi.mock('../src/server/store.js', async (original) => ({
  ...(await original<typeof import('../src/server/store.js')>()),
  get: async (pk: string, sk: string) =>
    structuredClone(state.records.get(`${pk}|${sk}`)),
  list: async (pk: string, prefix: string) =>
    [...state.records]
      .filter(([key]) => key.startsWith(`${pk}|${prefix}`))
      .map(([, value]) => structuredClone(value)),
  save: state.save,
}));
import {
  authRoute,
  admitted,
  currentUser,
  registerUser,
} from '../src/server/auth.js';
import { api } from '../src/server/api.js';
import { AppError } from '../src/server/domain.js';

const email = 'member@example.com',
  adminEmail = 'admin@example.com';
const target = (): RegisteredUser => state.records.get(`ORG|USER#${email}`);
const request = (session: string) =>
  new Request('http://localhost:5173/api/me', { headers: { cookie: session } });
async function issue(userEmail = email, provider = 'google', id = 'member') {
  await authRoute(new Request('http://localhost:5173/api/auth/providers'));
  const token = await (state.settings!.callbacks!.jwt as any)({
    token: { name: 'Member' },
    user: { email: userEmail },
    account: { provider, providerAccountId: id },
    profile: {},
  });
  state.tokens.set(id, token);
  return token;
}
async function access(
  action: UserAccessAction,
  version = target().version,
  actor = 'admin',
  targetEmail = email,
  origin = 'http://localhost:5173',
) {
  return api(
    new Request('http://localhost:5173/api/users/access', {
      method: 'POST',
      headers: { origin, cookie: actor, 'content-type': 'application/json' },
      body: JSON.stringify({ email: targetEmail, action, version }),
    }),
  );
}
beforeEach(async () => {
  state.records.clear();
  state.tokens.clear();
  state.save.mockReset();
  state.configuration = {
    adminEmails: [adminEmail],
    allowedEmails: [email],
    allowedGoogleDomain: 'example.com',
    googleClientId: '',
    googleClientSecret: '',
    githubClientId: '',
    githubClientSecret: '',
    authSecret: 'test-session-secret-test-session-secret',
  } as Config;
  state.records.set(`ORG|USER#${email}`, {
    id: 'google:member',
    email,
    name: 'Member',
    role: 'developer',
    version: 1,
  });
  state.records.set('ORG|PIPELINE#p', {
    id: 'p',
    members: [email],
    releaseManagers: [email],
    active: true,
    version: 1,
  });
  state.save.mockImplementation(async (pk, sk, entity, expected) => {
    const key = `${pk}|${sk}`,
      saved = state.records.get(key);
    if (expected === undefined ? !!saved : saved?.version !== expected)
      throw new AppError(409, 'Data changed.');
    state.records.set(key, structuredClone(entity));
  });
  await issue(adminEmail, 'google', 'admin');
  await issue();
});

it('revokes existing sessions across providers while allowing fresh sign-in', async () => {
  await issue(email, 'github', 'github');
  expect((await currentUser(request('member'))).email).toBe(email);
  expect((await access('revoke-sessions')).status).toBe(200);
  expect(target()).toMatchObject({ sessionVersion: 1, role: 'developer' });
  for (const id of ['member', 'github'])
    expect((await api(request(id))).status).toBe(401);
  await issue(email, 'github', 'fresh');
  expect((await api(request('fresh'))).status).toBe(200);
  const events = [...state.records.values()].filter((record) => record.message);
  expect(events[0].message).toContain('revoke-sessions');
});

it('treats legacy tokens without a generation as version zero until revocation', async () => {
  delete state.tokens.get('member').sessionVersion;
  expect((await api(request('member'))).status).toBe(200);
  await access('revoke-sessions');
  expect((await api(request('member'))).status).toBe(401);
});

it('disables admission despite allowlists, hosted domains and pipeline membership; enabling does not revive old sessions', async () => {
  const pipeline = structuredClone(state.records.get('ORG|PIPELINE#p'));
  expect((await access('disable')).status).toBe(200);
  expect(
    await admitted(
      state.configuration,
      email.toUpperCase(),
      'google',
      'example.com',
    ),
  ).toBe(false);
  expect(await admitted(state.configuration, email, 'github')).toBe(false);
  expect((await api(request('member'))).status).toBe(401);
  await issue(email, 'google', 'while-disabled');
  expect((await api(request('while-disabled'))).status).toBe(401);
  expect((await access('enable')).status).toBe(200);
  expect((await api(request('member'))).status).toBe(401);
  expect((await api(request('while-disabled'))).status).toBe(401);
  expect(
    await admitted(state.configuration, email, 'google', 'example.com'),
  ).toBe(true);
  await issue(email, 'google', 'fresh');
  expect((await api(request('fresh'))).status).toBe(200);
  expect(state.records.get('ORG|PIPELINE#p')).toEqual(pipeline);
});

it('removes saved administrator access and cannot restore it from a stale session role', async () => {
  state.records.set(`ORG|USER#${email}`, { ...target(), role: 'admin' });
  expect((await currentUser(request('member'))).role).toBe('admin');
  expect((await access('revoke-admin')).status).toBe(200);
  expect((await api(request('member'))).status).toBe(401);
  const identity = await registerUser(
    { id: 'google:member', email, name: 'Old profile', role: 'admin' },
    target().sessionVersion,
  );
  expect(identity.role).toBe('developer');
  expect(target().role).toBe('developer');
  await issue(email, 'google', 'fresh');
  expect((await currentUser(request('fresh'))).role).toBe('developer');
  expect(state.records.get('ORG|PIPELINE#p').releaseManagers).toEqual([email]);
});

it('protects configured recovery administrators and blocks self-disable/demotion', async () => {
  await currentUser(request('admin'));
  const recovery = state.records.get(`ORG|USER#${adminEmail}`);
  for (const action of ['disable', 'revoke-admin'] as const)
    expect(
      (await access(action, recovery.version, 'admin', adminEmail)).status,
    ).toBe(409);
  state.records.set(`ORG|USER#${email}`, { ...target(), role: 'admin' });
  for (const action of ['disable', 'revoke-admin'] as const)
    expect((await access(action, target().version, 'member')).status).toBe(409);
  expect(target().disabled).toBeUndefined();
});

it('lets an operator recover a disabled account by configuring it as a recovery administrator', async () => {
  await access('disable');
  state.configuration.adminEmails.push(email);
  await issue(email, 'google', 'recovery');
  expect((await currentUser(request('recovery'))).role).toBe('admin');
});

it('requires administrator access, the right origin, and a fresh saved user version', async () => {
  expect((await access('disable', 1, 'member')).status).toBe(403);
  expect(
    (await access('disable', 1, 'admin', email, 'https://evil.example')).status,
  ).toBe(403);
  expect((await access('disable', 99)).status).toBe(409);
  expect(
    (await access('disable', 1, 'admin', 'missing@example.com')).status,
  ).toBe(404);
  expect(target().disabled).toBeUndefined();
  const results = await Promise.all([
    access('disable', 1),
    access('revoke-sessions', 1),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  expect(target().sessionVersion).toBe(1);
});

it('preserves revocation state during profile refresh and rejects a concurrent revoke instead of overwriting it', async () => {
  state.records.set(`ORG|USER#${email}`, {
    ...target(),
    sessionVersion: 3,
    disabled: false,
  });
  await registerUser(
    { id: 'github:member', email, name: 'Updated', role: 'developer' },
    3,
  );
  expect(target()).toMatchObject({ sessionVersion: 3, disabled: false });
  state.save.mockImplementationOnce(async () => {
    state.records.set(`ORG|USER#${email}`, {
      ...target(),
      sessionVersion: 4,
      version: target().version + 1,
    });
    throw new AppError(409, 'Concurrent revoke.');
  });
  await expect(
    registerUser(
      { id: 'google:member', email, name: 'Stale update', role: 'developer' },
      3,
    ),
  ).rejects.toMatchObject({ status: 401 });
  expect(target()).toMatchObject({ sessionVersion: 4, name: 'Updated' });
});

it('prevents granting administrator privileges to a disabled account', async () => {
  await access('disable');
  const response = await api(
    new Request('http://localhost:5173/api/users/admin', {
      method: 'POST',
      headers: {
        origin: 'http://localhost:5173',
        cookie: 'admin',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ email }),
    }),
  );
  expect(response.status).toBe(409);
  expect(target().role).toBe('developer');
});
