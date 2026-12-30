import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DeploymentSnapshot } from '../src/web/deployments';
import type { DeploymentTracking } from '../src/shared/types';
const data: DeploymentTracking = {
  simulated: false,
  checkedAt: '2026-12-24T00:00:00Z',
  stageIndex: 1,
  branch: 'main',
  headSha: 'exact-sha',
  commitUrl: 'https://github.com/team/repo/commit/exact-sha',
  partial: false,
  warnings: [],
  deployments: [
    {
      id: 1,
      environment: 'production',
      sha: 'exact-sha',
      createdAt: '2026-12-24T00:00:00Z',
      state: 'deployment_failed',
      detail: 'failure',
      logUrl: 'https://logs.example',
      environmentUrl: 'https://app.example',
    },
  ],
  workflows: [
    {
      id: 1,
      name: 'CI',
      sha: 'exact-sha',
      state: 'success',
      url: 'https://github.com/team/repo/actions/runs/1',
    },
  ],
};
const render = (overrides: Partial<DeploymentTracking> = {}) =>
  renderToStaticMarkup(
    React.createElement(DeploymentSnapshot, {
      data: { ...data, ...overrides },
    }),
  );
describe('deployment evidence content', () => {
  it('distinguishes Git progress, deployment failure and workflow success with commit and environment links', () => {
    const html = render();
    for (const content of [
      'Git stage reached',
      'exact-sha',
      'production',
      'deployment failed',
      'https://logs.example',
      'https://app.example',
      'https://github.com/team/repo/actions/runs/1',
      'Workflow success alone does not establish a successful deployment.',
      'do not verify which version is currently serving traffic',
    ])
      expect(html).toContain(content);
  });
  it('makes absent evidence, partial results, access failures and simulation explicit', () => {
    const html = render({
      deployments: [],
      simulated: true,
      partial: true,
      warnings: ['Deployment evidence unavailable.'],
    });
    for (const content of [
      'SIMULATED',
      'Partial list',
      'Deployment outcome is unknown',
      'Deployment evidence unavailable.',
    ])
      expect(html).toContain(content);
  });
  it('escapes environment names and refuses executable links', () => {
    const html = render({
      commitUrl: 'javascript:alert(1)',
      deployments: [
        {
          ...data.deployments[0],
          environment: '<script>bad</script>',
          logUrl: 'javascript:alert(1)',
          environmentUrl: 'data:text/html,bad',
        },
      ],
      workflows: [{ ...data.workflows[0], url: 'javascript:alert(1)' }],
    });
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
  });
});
