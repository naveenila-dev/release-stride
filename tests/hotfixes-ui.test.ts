import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Board, WorkItem } from '../src/shared/types';
import { HotfixPanel } from '../src/web/hotfixes';
const item: WorkItem = {
  id: 'fix',
  pipelineId: 'p',
  key: 'INCIDENT',
  title: 'Fix production',
  type: 'bug',
  ownerId: 'owner',
  ownerEmail: 'owner@example.com',
  branch: 'work/000042',
  status: 'ready',
  stageIndex: 1,
  commitSha: 'b'.repeat(40),
  version: 2,
  createdAt: '',
  hotfix: {
    reason: 'Production invoice outage',
    requestedBy: 'manager@example.com',
    policyApprovedBy: 'manager@example.com',
    policyApprovedAt: '2026-12-31T00:00:00Z',
    baselineSha: 'a'.repeat(40),
    productionSha: 'b'.repeat(40),
    appliedStages: { '1': { sha: 'b'.repeat(40), prNumber: 92, mergedAt: '' } },
  },
};
const board: Board = {
  pipeline: {
    id: 'p',
    name: 'Test',
    repository: 'example/repo',
    installationId: 1,
    stages: [
      { name: 'Development', branch: 'dev' },
      { name: 'Production', branch: 'main' },
    ],
    members: ['owner@example.com'],
    releaseManagers: [],
    active: true,
    version: 1,
    createdAt: '',
  },
  items: [item],
  promotions: [],
  requests: [],
  activity: [],
};
function render(
  manager = true,
  simulated = false,
  value = board,
  busy = false,
) {
  return renderToStaticMarkup(
    React.createElement(HotfixPanel, {
      board: value,
      user: {
        id: 'owner',
        email: item.ownerEmail,
        name: 'Owner',
        role: manager ? 'admin' : 'developer',
      },
      busy,
      simulated,
      async onAction() {
        return true;
      },
      onReadiness() {},
      onReassign() {},
    }),
  );
}
it('presents explicit route approval, incident evidence and separate production/backport progress', () => {
  const html = render();
  for (const text of [
    'Review hotfix route policy',
    'Approve hotfix route',
    'INCIDENT',
    'Production invoice outage',
    'Propagation incomplete',
    'Production Git commit',
    'Awaiting reviewed backport',
    'Prepare backport to Development',
    'PR #92',
    'environment deployment approvals',
    'Deployment success remains unverified',
  ])
    expect(html).toContain(text);
  expect(html).not.toContain('Create hotfix branch');
  expect(html).not.toContain('SIMULATED');
});
it('does not grant policy, creation or merge actions to ordinary pipeline members', () => {
  const html = render(false);
  for (const text of [
    'Approve hotfix route',
    'Prepare backport to Development',
    'Create hotfix branch',
    'Reassign hotfix owner',
  ])
    expect(html).not.toContain(text);
  expect(html).toContain('Awaiting reviewed backport');
});
it('labels simulation, disables active reservations, and never infers lower-stage acceptance from production', () => {
  const pending: Board = {
    ...board,
    promotions: [
      {
        id: 'job',
        pipelineId: 'p',
        kind: 'hotfix_backport',
        sourceSha: item.commitSha,
        itemIds: [item.id],
        targetIndex: 0,
        status: 'awaiting_merge',
        branch: 'promotion/job',
        requestedBy: 'manager@example.com',
        version: 1,
        createdAt: '',
      },
    ],
  };
  const html = render(true, true, pending);
  expect(html).toContain('SIMULATED');
  expect(html).toContain('Backport awaiting merge');
  expect(html).toContain('disabled="">Prepare backport');
  expect(html).toContain('Propagation incomplete');
});
it('shows reviewed production creation/merge controls only after policy approval and warns about creating records', () => {
  const value: Board = {
    ...board,
    pipeline: {
      ...board.pipeline,
      hotfixPolicy: {
        enabled: true,
        approvedBy: 'manager@example.com',
        approvedAt: '',
        reason: 'Incident route approved',
      },
    },
    items: [
      {
        ...item,
        status: 'in_progress',
        hotfix: {
          ...item.hotfix!,
          productionSha: undefined,
          appliedStages: {},
        },
      },
    ],
  };
  const html = render(true, false, value);
  for (const text of [
    'Create production hotfix',
    'Incident reason',
    'Prepare production PR',
    'Review production merge',
    'Merge hotfix',
  ])
    expect(html).toContain(text);
  value.items[0].status = 'creating';
  expect(render(true, false, value)).toContain(
    'an old timestamp does not prove it stopped',
  );
});
