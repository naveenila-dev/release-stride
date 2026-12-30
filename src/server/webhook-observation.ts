import { randomUUID } from 'node:crypto';
import type { WebhookObservation } from '../shared/types.js';
import { AppError } from './domain.js';
import { get, save } from './store.js';

// Keep bounded evidence, never event bodies, headers, actor identities or errors.
export async function observeWebhook(
  pipelineId: string,
  event: WebhookObservation['event'],
  receivedAt = new Date().toISOString(),
) {
  const receipt = {
    receiptId: randomUUID(),
    event,
    receivedAt,
    outcome: 'processing' as const,
  };
  await update(pipelineId, (current) =>
    current && current.receivedAt > receipt.receivedAt ? null : receipt,
  );
  return receipt.receiptId;
}

export async function finishWebhook(
  pipelineId: string,
  receiptId: string,
  outcome: 'processed' | 'failed',
) {
  await update(pipelineId, (current) =>
    current?.receiptId === receiptId
      ? { ...current, outcome, finishedAt: new Date().toISOString() }
      : null,
  );
}

async function update(
  pipelineId: string,
  change: (
    current: WebhookObservation | undefined,
  ) => Omit<WebhookObservation, 'version'> | null,
) {
  const pk = `P#${pipelineId}`;
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await get<WebhookObservation>(pk, 'WEBHOOK');
    const next = change(current);
    if (!next) return;
    try {
      await save(
        pk,
        'WEBHOOK',
        { ...next, version: (current?.version ?? 0) + 1 },
        current?.version,
      );
      return;
    } catch (error) {
      if (!(error instanceof AppError) || error.status !== 409) throw error;
    }
  }
  throw new AppError(
    503,
    'Webhook observation changed concurrently. Redeliver the event in GitHub.',
  );
}
