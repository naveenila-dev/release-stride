import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { WebhookDeliverySummary } from '../src/shared/types.js';
import { WebhookDeliverySnapshot } from '../src/web/webhook-deliveries';
const receipt: WebhookDeliverySummary = {
  deliveryId: '11111111-2222-4333-8444-555555555555',
  event: 'push',
  receivedAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:01:00Z',
  status: 'failed',
  attempts: 2,
  version: 4,
};
const render = (
  deliveries: WebhookDeliverySummary[],
  simulated = false,
  busy = false,
) =>
  renderToStaticMarkup(
    React.createElement(WebhookDeliverySnapshot, {
      data: { simulated, deliveries },
      busy,
      onRetry() {},
    }),
  );

it('shows delivery attempts and offers retry only for failed receipts', () => {
  const html = render([receipt]);
  for (const text of [
    receipt.deliveryId,
    '2 processing attempt(s)',
    'failed',
    'Retry failed delivery',
    'five queue receives',
    'dead-letter queue',
    'current GitHub state',
    'queue tail',
  ])
    expect(html).toContain(text);
  for (const status of [
    'queued',
    'processing',
    'processed',
    'skipped',
  ] as const)
    expect(render([{ ...receipt, status }])).not.toContain(
      'Retry failed delivery',
    );
  expect(render([receipt], false, true)).toContain(
    'disabled="">Retry failed delivery',
  );
});

it('explains missing evidence and distinguishes simulation from a real queue', () => {
  expect(render([])).toContain('No retained processing receipts');
  const simulated = render([receipt], true);
  expect(simulated).toContain('SIMULATED');
  expect(simulated).toContain('No live queue recovery');
  expect(simulated).not.toContain('Retry failed delivery');
  expect(simulated).not.toContain(receipt.deliveryId);
});
