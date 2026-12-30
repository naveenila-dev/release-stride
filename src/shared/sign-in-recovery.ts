const failures = {
  AccessDenied: {
    title: 'Sign-in was not approved',
    steps: [
      'Use a verified email that your administrator has admitted through pipeline membership or installation settings. Ask the administrator to check whether your account is disabled.',
      'For Google, verify the email on your account. For GitHub, verify the admitted address in account email settings; it can stay private and does not have to be your primary email.',
      'If you canceled provider consent, retry and approve sign-in. Repository access uses a separate GitHub App installation; installing that App does not grant sign-in access.',
    ],
  },
  Configuration: {
    title: 'Sign-in setup needs attention',
    steps: [
      'Ask the installation administrator to check that at least one Google or GitHub OAuth client ID and secret pair is complete and valid, and that authSecret is configured in Secrets Manager.',
      'The administrator should compare the deployed appUrl and runtime origin with the exact provider callback registration: /api/auth/callback/google or /api/auth/callback/github. Check provider audience and consent restrictions.',
      'After configuration changes, wait up to 60 seconds for cached settings to refresh, then retry. If it still fails, ask the operator to inspect server logs privately.',
    ],
  },
  OAuthCallbackError: {
    title: 'The provider could not complete sign-in',
    steps: [
      'Retry sign-in from this browser and complete provider consent. Allow cookies for this site and avoid reusing an old callback tab.',
      'If the problem continues, ask the administrator to check provider availability, consent restrictions, OAuth credentials and the exact callback registration for this app origin.',
    ],
  },
  MissingCSRF: {
    title: 'The sign-in request expired',
    steps: [
      'Retry sign-in from this browser. Allow cookies for this site and complete the fresh sign-in flow rather than reusing an old provider form.',
    ],
  },
  Unknown: {
    title: 'Sign-in could not be completed',
    steps: [
      'Retry sign-in. If it still fails, ask your installation administrator to check provider configuration and server logs privately.',
    ],
  },
} as const;

// Public guidance is static: query parameters never become messages or links.
export function signInFailure(error: string | null) {
  const code =
    error && Object.hasOwn(failures, error)
      ? (error as keyof typeof failures)
      : 'Unknown';
  return { code, ...failures[code] };
}
