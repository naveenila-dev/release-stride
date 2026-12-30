import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import {
  healthReport,
  IntegrationHealthSnapshot,
} from '../src/web/integration-health';
import { requirementChecks } from '../src/server/stage-requirements';
import type { IntegrationHealth } from '../src/shared/types';
const data: IntegrationHealth = {
  simulated: false,
  checkedAt: '2026-01-01T00:00:00Z',
  checks: [
    {
      id: 'webhook-delivery',
      title: 'Signed webhook processing',
      status: 'failed',
      detail: 'Restore integration access and redeliver the event.',
    },
  ],
  webhook: {
    event: 'push',
    outcome: 'failed',
    receivedAt: '2026-01-01T00:00:00Z',
  },
  reconciliation: { checkedAt: null, unacknowledgedAlerts: 2 },
};
it('shows actionable failures, timestamps and the distinction between sign-in, delivery and reconciliation', () => {
  const html = renderToStaticMarkup(
    React.createElement(IntegrationHealthSnapshot, { data }),
  );
  for (const value of [
    'Signed webhook processing',
    'failed',
    'redeliver',
    '2026-01-01',
    'Not recorded',
    'Outstanding reconciliation alerts',
    'Sign-in and repository access are configured separately',
    'protections remain authoritative',
  ])
    expect(html).toContain(value);
});
it('labels simulated health and missing deliveries without claiming real verification', () => {
  const html = renderToStaticMarkup(
    React.createElement(IntegrationHealthSnapshot, {
      data: { ...data, simulated: true, webhook: null },
    }),
  );
  expect(html).toContain('SIMULATED');
  expect(html).toContain('no real delivery is verified');
  expect(html).toContain('No matching delivery recorded');
});
it('exports a versioned allowlist rather than unknown API fields or raw webhook/provider metadata', () => {
  const extended = {
    ...data,
    privateKey: 'private-secret',
    repository: 'private-repo',
    checks: [{ ...data.checks[0], response: 'private-response' }],
    webhook: {
      ...data.webhook!,
      payload: 'private-payload',
      receiptId: 'private-id',
    },
    reconciliation: { ...data.reconciliation, alerts: ['private-branch'] },
  };
  const report = healthReport(extended);
  expect(report.schemaVersion).toBe(1);
  expect(report.checks[0].status).toBe('failed');
  expect(JSON.stringify(report)).not.toContain('private-');
});
it('renders and exports stage protection recovery without claiming reviews or checks were verified', () => {
  const snapshot: IntegrationHealth = {
    ...data,
    checks: [
      {
        id: 'branch-protection-1',
        title: 'Stage 1 protection',
        status: 'warning',
        detail:
          'GitHub reports this stage branch as unprotected. Ask a repository administrator to configure branch protection.',
      },
      {
        id: 'branch-protection-2',
        title: 'Stage 2 protection',
        status: 'unknown',
        detail: 'Stage protection could not be verified.',
      },
    ],
  };
  const html = renderToStaticMarkup(
    React.createElement(IntegrationHealthSnapshot, { data: snapshot }),
  );
  for (const value of [
    'Stage 1 protection',
    'unprotected',
    'warning',
    'Stage 2 protection',
    'unknown',
    'Stage numbers follow the pipeline board order',
    'Separate requirement checks inspect classic protection and active branch rules',
    'bypass permissions',
    'refresh after changes',
  ])
    expect(html).toContain(value);
  expect(healthReport(snapshot).checks).toEqual(snapshot.checks);
});
it('renders and exports observed, missing and unknown requirements with their practical limits', () => {
  const snapshot: IntegrationHealth = {
    ...data,
    checks: [
      {
        id: 'branch-reviews-1',
        title: 'Stage 1 approving reviews',
        status: 'passed',
        detail:
          'At least 2 approving review(s) required by active branch rules.',
      },
      {
        id: 'branch-checks-1',
        title: 'Stage 1 required status checks',
        status: 'warning',
        detail:
          'No named required status checks observed. Configure CI requirements.',
      },
      {
        id: 'branch-code-owners-1',
        title: 'Stage 1 code-owner approvals',
        status: 'passed',
        detail: 'Inspect the target branch’s CODEOWNERS file.',
      },
      {
        id: 'branch-workflows-1',
        title: 'Stage 1 required workflows',
        status: 'unknown',
        detail: 'Workflow rule inspection is incomplete or unavailable.',
      },
      {
        id: 'branch-reviews-2',
        title: 'Stage 2 approving reviews',
        status: 'unknown',
        detail:
          'Requirement inspection is incomplete or unavailable. Verify permissions and retry.',
      },
    ],
  };
  const html = renderToStaticMarkup(
    React.createElement(IntegrationHealthSnapshot, { data: snapshot }),
  );
  for (const text of [
    'Stage 1 approving reviews',
    'At least 2',
    'passed',
    'Stage 1 required status checks',
    'warning',
    'Stage 2 approving reviews',
    'unknown',
    'Verify permissions and retry',
    'Passed means a requirement was observed',
    'Stage 1 code-owner approvals',
    'CODEOWNERS',
    'Stage 1 required workflows',
    'Workflow rule inspection is incomplete',
    'review bypass permissions',
    'refresh after changes',
  ])
    expect(html).toContain(text);
  expect(healthReport(snapshot).checks).toEqual(snapshot.checks);
});

it('renders and exports review freshness evidence with separate meanings and recovery guidance', () => {
  const checks = requirementChecks(
    0,
    {
      reviews: 0,
      checks: false,
      codeOwners: false,
      staleReviews: true,
      lastPush: false,
      conversationResolution: true,
    },
    {
      reviews: 0,
      checks: false,
      codeOwners: false,
      staleReviews: false,
      lastPush: false,
      conversationResolution: false,
      workflows: false,
    },
  );
  const snapshot = { ...data, checks: [...checks, ...requirementChecks(1)] };
  const html = renderToStaticMarkup(
    React.createElement(IntegrationHealthSnapshot, { data: snapshot }),
  );
  for (const text of [
    'Stage 1 stale-review dismissal',
    'Stage 1 latest-push approval',
    'does not establish a positive required approval count',
    'No latest-push approval requirement',
    'Stage 2 stale-review dismissal',
    'Stage 2 latest-push approval',
    'Requirement inspection is incomplete',
    'someone other than the pusher',
    'do not prove the current PR is approved',
  ])
    expect(html).toContain(text);
  const report = healthReport(snapshot);
  expect(report.checks).toEqual(snapshot.checks);
  expect(
    report.checks.find((row) => row.id === 'branch-stale-reviews-1')?.status,
  ).toBe('passed');
  expect(
    report.checks.find((row) => row.id === 'branch-last-push-1')?.status,
  ).toBe('warning');
  expect(
    report.checks.find((row) => row.id === 'branch-last-push-2')?.status,
  ).toBe('unknown');
  expect(html).toContain('Stage 1 required conversation resolution');
  expect(html).toContain(
    'Check the pull request in GitHub for unresolved conversations.',
  );
  expect(
    report.checks.find((row) => row.id === 'branch-conversation-resolution-1')
      ?.status,
  ).toBe('passed');
  expect(
    report.checks.find((row) => row.id === 'branch-conversation-resolution-2')
      ?.status,
  ).toBe('unknown');
});
