import { expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { webhookDeliveryHealth } from '../src/server/webhook-delivery-health';
import {
  healthReport,
  IntegrationHealthSnapshot,
} from '../src/web/integration-health';
import type { IntegrationHealth } from '../src/shared/types';

const row = {
  installation_id: 123,
  repository_id: 456,
  event: 'push',
  delivered_at: '2026-12-25T00:00:00Z',
  status_code: 200,
};
const inspect = (data: unknown, repositoryId: number | undefined = 456) =>
  webhookDeliveryHealth(data, 123, repositoryId);

it('separates HTTP acceptance from signature verification and successful app processing', () => {
  const check = inspect([row]);
  expect(check.status).toBe('passed');
  expect(check.detail).toContain('HTTP 200');
  expect(check.detail).toContain(
    'does not prove signature verification or app processing',
  );
  expect(check.detail).toContain('at most 20 recent App-wide');
});

it('explains asynchronous HTTP 202 acceptance and directs operators to processing receipts', () => {
  const check = inspect([{ ...row, status_code: 202 }]);
  expect(check.status).toBe('passed');
  expect(check.detail).toContain('queue acceptance only');
  expect(check.detail).toContain('Durable webhook deliveries');
  expect(check.detail).toContain('Signed webhook processing separately');
});

it.each([
  [0, 'failed', 'DNS and TLS'],
  [301, 'warning', 'redirect'],
  [399, 'warning', 'redirect'],
  [401, 'failed', 'secrets match'],
  [403, 'failed', 'access restrictions'],
  [404, 'failed', 'API routing'],
  [413, 'failed', 'JSON payload'],
  [429, 'failed', 'rate limits'],
  [500, 'failed', 'API availability'],
  [503, 'failed', 'server logs'],
  [null, 'unknown', 'no HTTP result yet'],
  [100, 'unknown', 'unrecognized'],
])('reports HTTP %s as %s with recovery guidance', (code, status, guidance) => {
  const check = inspect([{ ...row, status_code: code }]);
  expect(check.status).toBe(status);
  expect(check.detail).toContain(guidance);
});

it('uses the newest matching attempt rather than an older success or unrelated failure', () => {
  const latest = {
    ...row,
    delivered_at: '2026-12-25T01:00:00Z',
    status_code: 401,
  };
  const unrelated = {
    ...row,
    repository_id: 789,
    delivered_at: '2026-12-25T02:00:00Z',
    status_code: 503,
  };
  for (const rows of [
    [row, latest, unrelated],
    [unrelated, latest, row],
  ]) {
    const check = inspect(rows);
    expect(check.status).toBe('failed');
    expect(check.detail).toContain('HTTP 401');
    expect(check.detail).toContain('2026-12-25T01:00:00.000Z');
    expect(check.detail).not.toContain('503');
  }
  expect(
    inspect([
      { ...latest, status_code: 204 },
      { ...row, status_code: 500 },
    ]).status,
  ).toBe('passed');
});

it.each([
  { installation_id: 999 },
  { repository_id: 999 },
  { repository_id: null },
  { event: 'ping' },
  { event: 'issues' },
])('ignores unmatched delivery metadata: %j', (patch) => {
  const check = inspect([{ ...row, ...patch }]);
  expect(check.status).toBe('unknown');
  expect(check.detail).toContain('No matching');
  expect(check.detail).toContain('does not prove the webhook is disabled');
});

it.each([
  [],
  undefined,
  [{ ...row, delivered_at: 'private-date' }],
  [{ ...row, status_code: '200' }],
  [{ ...row, status_code: 700 }],
])('keeps missing or malformed evidence unknown: %j', (data) => {
  expect(inspect(data).status).toBe('unknown');
});

it.each([undefined, 0, -1, NaN])(
  'requires a verified repository ID before matching: %s',
  (repositoryId) => {
    expect(webhookDeliveryHealth([row], 123, repositoryId).status).toBe(
      'unknown',
    );
  },
);

it('keeps ambiguous simultaneous outcomes unknown and normalizes timestamp offsets', () => {
  expect(inspect([row, { ...row, status_code: 500 }]).status).toBe('unknown');
  expect(
    inspect([{ ...row, delivered_at: '2026-12-25T11:00:00+11:00' }]).detail,
  ).toContain('2026-12-25T00:00:00.000Z');
});

it('does not inspect beyond the bounded first page', () => {
  const unrelated = Array.from({ length: 20 }, () => ({
    ...row,
    repository_id: 999,
  }));
  expect(inspect([...unrelated, row]).status).toBe('unknown');
});

it('renders and exports only fixed guidance and sanitized timestamps/status codes', () => {
  const check = inspect([
    {
      ...row,
      status_code: 401,
      id: 'private-id',
      guid: 'private-guid',
      status: 'private-status',
      request: { headers: { Authorization: 'private-token' } },
      url: 'https://private-url.example',
      response: { payload: 'private-payload' },
    },
  ]);
  const data: IntegrationHealth = {
    simulated: false,
    checkedAt: row.delivered_at,
    checks: [check],
    webhook: null,
    reconciliation: { checkedAt: null, unacknowledgedAlerts: 0 },
  };
  for (const output of [
    JSON.stringify(data),
    JSON.stringify(healthReport(data)),
    renderToStaticMarkup(
      React.createElement(IntegrationHealthSnapshot, { data }),
    ),
  ]) {
    expect(output).not.toContain('private-');
    expect(output).not.toContain('456');
    expect(output).toContain('HTTP 401');
  }
});
