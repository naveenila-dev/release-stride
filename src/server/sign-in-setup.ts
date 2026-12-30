import type { SignInSetup } from '../shared/types.js';
import type { Config } from './config.js';

// Diagnostics and Auth.js registration must agree about usable credential pairs.
export function credentialPair(
  clientId: string,
  clientSecret: string,
): 'missing' | 'incomplete' | 'present' {
  const id = !!clientId?.trim(),
    secret = !!clientSecret?.trim();
  return id && secret ? 'present' : id || secret ? 'incomplete' : 'missing';
}

export function signInSetup(
  c: Config,
  origin: string,
  simulated: boolean,
): SignInSetup {
  return {
    providers: (['google', 'github'] as const).map((id) => {
      const state = credentialPair(c[`${id}ClientId`], c[`${id}ClientSecret`]);
      return {
        id,
        name: id === 'google' ? 'Google' : 'GitHub',
        state: simulated ? 'simulated' : state,
        detail: simulated
          ? 'Demo authentication bypasses this provider; configure it for a live installation.'
          : state === 'missing'
            ? `Optional: configure both ${id}ClientId and ${id}ClientSecret in Secrets Manager to enable this provider.`
            : state === 'incomplete'
              ? `Repair the ${id}ClientId / ${id}ClientSecret pair in Secrets Manager, or clear both to disable this provider. Both nonblank values are required.`
              : 'Both credential fields are present. Their validity and provider registration remain unverified; test a fresh sign-in.',
      };
    }),
    origin: {
      state: simulated
        ? 'simulated'
        : !c.appUrl
          ? 'missing'
          : c.appUrl === origin
            ? 'matching'
            : 'mismatch',
      detail: simulated
        ? 'Local callback URLs are examples only; no live sign-in is tested.'
        : c.appUrl === origin
          ? 'Configured appUrl matches this runtime origin. Verify each exact callback URL in the provider console.'
          : 'Set appUrl in Secrets Manager to the deployed origin (scheme and host, without a path or trailing slash). For local development, keep deployed appUrl and register the local callbacks separately. Verify APP_URL for this runtime.',
    },
    guidance: [
      'Enable at least one provider. After secret changes, wait up to 60 seconds for cached configuration to refresh, then start a fresh sign-in.',
      'For redirect or callback errors, compare the exact callback below with the provider registration, including scheme, host and path. Check provider audience/consent restrictions.',
      'For access denied, use a verified email admitted by administrator/allowed email configuration, a saved pipeline membership, or the configured Google hosted domain. GitHub sign-in checks verified account emails, including private emails; a public profile email is not required.',
      'Sign-in identifies an app member. Repository access uses the separate GitHub App installation; signing in with GitHub does not grant repository access.',
    ],
  };
}
