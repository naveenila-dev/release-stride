import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WorkerRecoverySnapshot } from '../src/web/worker-recovery';
import type { WorkerRecovery } from '../src/shared/types';
const data: WorkerRecovery = {
  simulated: false,
  checkedAt: '',
  lockOwner: 'promotion-one',
  promotion: {
    id: 'promotion-one',
    status: 'running',
    requestedBy: 'manager@example.com',
    createdAt: '2026-01-01',
    progress: 'Applying selected commits',
    lastProgressAt: '2026-01-02',
  },
  worker: {
    state: 'IN_PROGRESS',
    phase: 'BUILD',
    terminal: false,
    buildId: 'project:build',
    logsUrl: 'https://console.aws.amazon.com/cloudwatch/home',
  },
  canReconcile: false,
  canCancel: false,
  guidance: ['Wait for worker termination. Last progress is not a heartbeat.'],
};
it('shows the lock owner, app progress, worker phase and logs while explaining uncertain termination', () => {
  const html = renderToStaticMarkup(
    React.createElement(WorkerRecoverySnapshot, { data }),
  );
  for (const value of [
    'promotion-one',
    'manager@example.com',
    'Applying selected commits',
    'IN_PROGRESS',
    'BUILD',
    'Unconfirmed; reservations must be retained',
    'Open CloudWatch build logs',
    'not a heartbeat',
    'requires your AWS console access',
  ])
    expect(html).toContain(value);
});
it('labels simulation and unavailable progress explicitly, and rejects executable log URLs', () => {
  const html = renderToStaticMarkup(
    React.createElement(WorkerRecoverySnapshot, {
      data: {
        ...data,
        simulated: true,
        promotion: null,
        worker: {
          state: 'UNKNOWN',
          terminal: false,
          logsUrl: 'javascript:alert(1)',
        },
      },
    }),
  );
  expect(html).toContain('SIMULATED');
  expect(html).toContain('Not recorded by this worker version');
  expect(html).not.toContain('javascript:');
  expect(html).not.toContain('Open CloudWatch build logs');
});
