import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Config } from '../src/server/config';
import { SignInRecovery } from '../src/web/sign-in-recovery';
import { signInFailure } from '../src/shared/sign-in-recovery';

const state = vi.hoisted(() => ({ config: {} as Config }));
vi.mock('../src/server/config.js', () => ({
  demo: false,
  config: async () => state.config,
}));
import { authRoute } from '../src/server/auth';
const origin = 'https://release.example';
beforeEach(() => {
  state.config = {
    authSecret: 'test-secret-at-least-thirty-two-characters',
    googleClientId: 'test-client',
    googleClientSecret: 'test-secret',
    githubClientId: '',
    githubClientSecret: '',
  } as Config;
});

it('routes Auth.js access and configuration errors to the public root recovery screen', async () => {
  for (const error of ['AccessDenied', 'Configuration']) {
    const response = await authRoute(
      new Request(`${origin}/api/auth/error?error=${error}`),
    );
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get('location')!, origin).href).toBe(
      `${origin}/?error=${error}`,
    );
  }
});

it('routes sign-in failures to recovery while preserving the normal provider form and CSRF handling', async () => {
  for (const error of ['OAuthCallbackError', 'MissingCSRF']) {
    const response = await authRoute(
      new Request(`${origin}/api/auth/signin?error=${error}`),
    );
    expect(response.headers.get('location')).toBe(`${origin}/?error=${error}`);
  }
  const response = await authRoute(
    new Request(`${origin}/api/auth/signin?callbackUrl=%2F`),
  );
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain('Sign in with Google');
  expect(html).toContain('name="csrfToken"');
  const denied = await authRoute(
    new Request(`${origin}/api/auth/signin/google`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'callbackUrl=%2F',
    }),
  );
  expect(denied.headers.get('location')).toContain('error=MissingCSRF');
});

it('gives setup recovery instead of an empty provider form when no credential pair is complete', async () => {
  state.config.googleClientSecret = '';
  const response = await authRoute(new Request(`${origin}/api/auth/signin`));
  expect(response.headers.get('location')).toBe(
    `${origin}/?error=Configuration`,
  );
});

it('never reflects untrusted errors, callback destinations or credentials in recovery output', async () => {
  for (const error of [
    '<script>private-token</script>',
    '__proto__',
    'constructor',
    '',
    null,
  ]) {
    expect(signInFailure(error).code).toBe('Unknown');
    const html = renderToStaticMarkup(
      React.createElement(SignInRecovery, { error }),
    );
    expect(html).not.toContain('private-token');
    expect(html).toContain('href="/api/auth/signin?callbackUrl=%2F"');
    expect(html).toContain('href="/"');
  }
  const response = await authRoute(
    new Request(
      `${origin}/api/auth/signin?error=private-token&callbackUrl=https://untrusted.example`,
    ),
  );
  expect(response.headers.get('location')).toBe(`${origin}/?error=Unknown`);
});

it('explains verified private emails, disabled accounts and separate repository access without confirming account state', () => {
  const html = renderToStaticMarkup(
    React.createElement(SignInRecovery, { error: 'AccessDenied' }),
  );
  expect(html).toContain('verified email');
  expect(html).toContain('can stay private');
  expect(html).toContain('account is disabled');
  expect(html).toContain('separate GitHub App');
  expect(html).toContain('does not verify your account');
  expect(html).toContain('aria-labelledby="sign-in-failure"');
});
