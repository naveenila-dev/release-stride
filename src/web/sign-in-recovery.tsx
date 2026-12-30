import React from 'react';
import { signInFailure } from '../shared/sign-in-recovery';

export function SignInRecovery({ error }: { error: string | null }) {
  const failure = signInFailure(error);
  return (
    <main className="login">
      <section
        className="login-card sign-in-recovery"
        aria-labelledby="sign-in-failure"
      >
        <a
          className="organization-brand"
          href="/"
          aria-label="ReleaseStride home"
        >
          <img
            className="brand-logo"
            src="/branding/release-stride-logo.svg"
            alt="ReleaseStride"
          />
        </a>
        <h1 id="sign-in-failure">{failure.title}</h1>
        <p>Sign-in recovery · {failure.code}</p>
        <ol>
          {failure.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p>
          These are possible causes; this page does not verify your account or
          provider settings. Share the recovery code and time of the attempt
          with your administrator. Keep credentials, cookies and callback URLs
          containing codes private.
        </p>
        <a className="button primary" href="/api/auth/signin?callbackUrl=%2F">
          Retry sign-in →
        </a>
        <p>
          <a href="/">Return to ReleaseStride</a>
        </p>
      </section>
      <div className="login-art" aria-hidden="true">
        <span>DEVELOP</span>
        <i />
        <span>REVIEW</span>
        <i />
        <span>RELEASE</span>
      </div>
    </main>
  );
}
