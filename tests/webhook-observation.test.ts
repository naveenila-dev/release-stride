import { afterEach, expect, it, vi } from 'vitest';
import type { WebhookObservation } from '../src/shared/types.js';
import {
  observeWebhook,
  finishWebhook,
} from '../src/server/webhook-observation.js';
import { get } from '../src/server/store.js';

afterEach(() => vi.useRealTimers());

it('retains the newest receipt when an older handler finishes after it', async () => {
  const first = await observeWebhook('receipt-order', 'push');
  const second = await observeWebhook('receipt-order', 'delete');
  await finishWebhook('receipt-order', second, 'failed');
  await finishWebhook('receipt-order', first, 'processed');
  const data = await get<WebhookObservation>('P#receipt-order', 'WEBHOOK');
  expect(data).toMatchObject({
    receiptId: second,
    event: 'delete',
    outcome: 'failed',
    version: 3,
    finishedAt: expect.any(String),
  });
});

it('retries competing receipt writes rather than failing an otherwise valid burst', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  const receipts = await Promise.all(
    Array.from({ length: 6 }, () => observeWebhook('receipt-burst', 'push')),
  );
  const latest = await get<WebhookObservation>('P#receipt-burst', 'WEBHOOK');
  expect(latest?.version).toBe(6);
  await Promise.all(
    receipts.map((id) => finishWebhook('receipt-burst', id, 'processed')),
  );
  expect(await get('P#receipt-burst', 'WEBHOOK')).toMatchObject({
    receiptId: latest!.receiptId,
    outcome: 'processed',
    version: 7,
  });
});

it('does not let a delayed older arrival replace a newer receipt', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-02T00:00:00Z'));
  const latest = await observeWebhook('receipt-clock', 'pull_request');
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  const stale = await observeWebhook('receipt-clock', 'push');
  await finishWebhook('receipt-clock', stale, 'failed');
  expect(await get('P#receipt-clock', 'WEBHOOK')).toMatchObject({
    receiptId: latest,
    outcome: 'processing',
    version: 1,
  });
});
