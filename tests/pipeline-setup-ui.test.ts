import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PipelineForm, RepositorySetupResult } from '../src/web/pipeline-setup';
import { AppInstallationInstructions } from '../src/web/app-installation';

it('offers read-only installation discovery and manual entry before pipeline creation', () => {
  const html = renderToStaticMarkup(
    React.createElement(PipelineForm, { busy: false, onSubmit() {} }),
  );
  expect(html).toContain('Find App installation');
  expect(html).toContain('Need to install or configure repository access?');
  expect(html).toContain('name="installationId"');
  expect(html).toContain(
    'does not install the App or change repository access',
  );
  expect(html).toContain('GitHub sign-in is separate');
  expect(html).toContain('The final branch must already exist');
  expect(html).toContain('Check repository and stages');
  expect(html).toContain('type="button" class="button" disabled=""');
});

it.each([false, true])(
  'shows an existing branch and its planned dependent branch (simulated %s)',
  (simulated) => {
    const html = renderToStaticMarkup(
      React.createElement(RepositorySetupResult, {
        preview: {
          simulated,
          branches: [
            { branch: 'dev', sourceBranch: 'main' },
            { branch: 'main', sourceBranch: null },
          ],
        },
      }),
    );
    expect(html).toContain('<code>dev</code> · Create from <code>main</code>');
    expect(html).toContain('<code>main</code> · Keep existing branch');
    if (simulated) expect(html).toContain('SIMULATED · Example branch plan');
    else expect(html).toContain('Creation checks GitHub again');
  },
);

it('explains GitHub approval and the return to installation discovery', () => {
  const html = renderToStaticMarkup(
    React.createElement(AppInstallationInstructions, {
      guide: {
        simulated: false,
        installationUrl:
          'https://github.com/apps/example-app/installations/new',
      },
    }),
  );
  expect(html).toContain(
    'https://github.com/apps/example-app/installations/new',
  );
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain('organization administrator');
  expect(html).toContain('Find App installation again');
  expect(html).toContain('keep reviews, checks and branch protections enabled');
});

it('shows simulation guidance without a live installation link', () => {
  const html = renderToStaticMarkup(
    React.createElement(AppInstallationInstructions, {
      guide: { simulated: true, installationUrl: null },
    }),
  );
  expect(html).toContain('SIMULATED');
  expect(html).not.toContain('href=');
});
