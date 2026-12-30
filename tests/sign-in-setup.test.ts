import { expect, it, vi } from 'vitest';
import type { Config } from '../src/server/config.js';
import { credentialPair, signInSetup } from '../src/server/sign-in-setup.js';

const captured = vi.hoisted(() => ({
  settings: undefined as any,
  config: {} as Config,
}));
vi.mock('@auth/core', () => ({
  Auth: async (_request: Request, settings: unknown) => {
    captured.settings = settings;
    return new Response();
  },
}));
vi.mock('../src/server/config.js', () => ({
  demo: false,
  config: async () => captured.config,
}));
import { authRoute } from '../src/server/auth.js';

const origin = 'https://release.example.com';
const config = {
  appUrl: origin,
  googleClientId: 'private-id',
  googleClientSecret: 'private-secret',
  githubClientId: '',
  githubClientSecret: '',
} as Config;

it('distinguishes missing, partial and nonblank pairs consistently for both providers', async () => {
  for (const id of ['google', 'github'] as const) {
    for (const [clientId, clientSecret, state] of [
      ['', '', 'missing'],
      [' ', '\n', 'missing'],
      ['private-id', '', 'incomplete'],
      ['', 'private-secret', 'incomplete'],
      ['private-id', ' ', 'incomplete'],
      ['private-id', 'private-secret', 'present'],
    ] as const) {
      captured.config = {
        ...config,
        googleClientId: '',
        googleClientSecret: '',
        [`${id}ClientId`]: clientId,
        [`${id}ClientSecret`]: clientSecret,
      };
      expect(credentialPair(clientId, clientSecret)).toBe(state);
      const report = signInSetup(captured.config, origin, false);
      expect(
        report.providers.find((provider) => provider.id === id)?.state,
      ).toBe(state);
      expect(JSON.stringify(report)).not.toContain('private-');
      await authRoute(new Request(origin + '/api/auth/providers'));
      expect(
        captured.settings.providers.map((provider: any) => provider.id),
      ).toEqual(state === 'present' ? [id] : []);
    }
  }
});

it('keeps a complete provider enabled when the other provider is incomplete', async () => {
  captured.config = { ...config, githubClientId: 'private-id' };
  await authRoute(new Request(origin + '/api/auth/providers'));
  expect(
    captured.settings.providers.map((provider: any) => provider.id),
  ).toEqual(['google']);
});

it('reports missing and mismatching origins without reflecting configured URLs', () => {
  expect(signInSetup(config, origin, false).origin.state).toBe('matching');
  for (const appUrl of [
    '',
    'https://private-host.example',
    origin + '/',
    'invalid',
  ]) {
    const report = signInSetup({ ...config, appUrl }, origin, false);
    expect(report.origin.state).toBe(appUrl ? 'mismatch' : 'missing');
    expect(JSON.stringify(report)).not.toContain('private-host');
  }
});

it('labels every provider and origin simulated even with configured credentials', () => {
  const report = signInSetup(config, origin, true);
  expect(
    report.providers.every((provider) => provider.state === 'simulated'),
  ).toBe(true);
  expect(report.origin.state).toBe('simulated');
});
