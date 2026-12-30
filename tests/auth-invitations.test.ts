import { beforeAll, expect, it, vi } from 'vitest';
import type { AuthConfig } from '@auth/core';
const captured = vi.hoisted(() => ({
  settings: undefined as AuthConfig | undefined,
}));
vi.mock('@auth/core', () => ({
  Auth: async (_request: Request, settings: AuthConfig) => {
    captured.settings = settings;
    return new Response();
  },
}));
import { authRoute } from '../src/server/auth.js';
import { save } from '../src/server/store.js';
const invited = 'oauth-invited@example.net';
beforeAll(async () => {
  await save('ORG', 'PIPELINE#oauth', {
    id: 'oauth',
    name: 'OAuth',
    repository: 'org/repo',
    installationId: 1,
    stages: [],
    members: [invited],
    active: true,
    version: 1,
    createdAt: '',
  });
  await authRoute(new Request('http://localhost:5173/api/auth/session'));
});
it('admits an invited Google email only after provider verification', async () => {
  const signIn = captured.settings!.callbacks!.signIn as any;
  expect(
    await signIn({
      user: {},
      account: { provider: 'google' },
      profile: { email: invited, email_verified: false },
    }),
  ).toBe(false);
  expect(
    await signIn({
      user: {},
      account: { provider: 'google' },
      profile: { email: invited, email_verified: true },
    }),
  ).toBe(true);
  expect(
    await signIn({
      user: {},
      account: { provider: 'google' },
      profile: { email: 'uninvited@example.net', email_verified: true },
    }),
  ).toBe(false);
});
it('admits an invited verified GitHub email while ignoring an unverified address', async () => {
  const signIn = captured.settings!.callbacks!.signIn as any;
  const fetchMock = vi.spyOn(globalThis, 'fetch');
  try {
    fetchMock.mockResolvedValueOnce(
      Response.json([{ email: invited, verified: false, primary: true }]),
    );
    expect(
      await signIn({
        user: {},
        account: { provider: 'github', access_token: 'test' },
      }),
    ).toBe(false);
    fetchMock.mockResolvedValueOnce(
      Response.json([
        { email: invited.toUpperCase(), verified: true, primary: false },
      ]),
    );
    const user: any = {};
    expect(
      await signIn({
        user,
        account: { provider: 'github', access_token: 'test' },
      }),
    ).toBe(true);
    expect(user.email).toBe(invited);
  } finally {
    fetchMock.mockRestore();
  }
});
it('recognizes pipeline invitations when creating the authenticated session', async () => {
  const session = captured.settings!.callbacks!.session as any;
  const result = await session({
    session: {},
    token: { sub: 'google:123', email: invited, provider: 'google' },
  });
  expect(result.user).toMatchObject({
    email: invited,
    id: 'google:123',
    role: 'developer',
  });
  expect(
    (
      await session({
        session: {},
        token: {
          sub: 'google:456',
          email: 'uninvited@example.net',
          provider: 'google',
        },
      })
    ).user,
  ).toBeUndefined();
});
