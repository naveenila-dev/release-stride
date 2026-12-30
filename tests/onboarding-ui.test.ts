import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ChecklistSnapshot, FirstRunChecklist } from '../src/web/onboarding';
import { onboarding } from '../src/server/onboarding';
import type { Config } from '../src/server/config';
it('explains incomplete provider verification, simulation, callback origins and action effects', () => {
  const data = onboarding({} as Config, null, 'http://localhost:5173', true);
  const html = renderToStaticMarkup(
    React.createElement(ChecklistSnapshot, { data }),
  );
  expect(html).toContain('SIMULATED');
  expect(html).toContain('0 of 7 steps recorded');
  expect(html).toContain(
    'do not verify live provider settings or webhook delivery',
  );
  expect(html).toContain('AWS Git worker');
  expect(html).toContain('branch protections');
  expect(html).toContain('http://localhost:5173/api/auth/callback/github');
  expect(html).toContain('Simulated only in this demo');
  expect(html).toContain('not a deployed application');
  expect(html).toContain('Google: simulated');
  expect(html).toContain('GitHub: simulated');
  expect(html).toContain('App origin: simulated');
});
it('renders actionable partial-provider and callback diagnostics without credentials', () => {
  const data = onboarding(
    {
      googleClientId: 'sensitive-client',
      googleClientSecret: '',
      githubClientId: 'sensitive-client',
      githubClientSecret: 'sensitive-secret',
      appUrl: 'https://private.example',
    } as Config,
    null,
    'https://release.example',
    false,
  );
  const html = renderToStaticMarkup(
    React.createElement(ChecklistSnapshot, { data }),
  );
  expect(html).toContain('Google: incomplete');
  expect(html).toContain('GitHub: present');
  expect(html).toContain('App origin: mismatch');
  expect(html).toContain('googleClientId / googleClientSecret');
  expect(html).toContain('https://release.example/api/auth/callback/google');
  expect(html).toContain('verified email');
  expect(html).toContain('wait up to 60 seconds');
  expect(html).not.toContain('sensitive-');
  expect(html).not.toContain('private.example');
});
it('offers the guide, example and downloadable workflow and keeps both workflow copies identical', () => {
  const html = renderToStaticMarkup(
    React.createElement(FirstRunChecklist, {
      pipelineId: '',
      onCreatePipeline() {},
      onCreateItem() {},
      onPromotions() {},
    }),
  );
  expect(html).toContain('Disposable example repository');
  expect(html).toContain('First release guide');
  expect(html).toContain('href="/examples/first-release-ci.yml"');
  const example = readFileSync(
    new URL(
      '../examples/first-release/.github/workflows/ci.yml',
      import.meta.url,
    ),
    'utf8',
  );
  expect(
    readFileSync(
      new URL('../docs/public/examples/first-release-ci.yml', import.meta.url),
      'utf8',
    ),
  ).toBe(example);
});
