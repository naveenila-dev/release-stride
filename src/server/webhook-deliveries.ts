import { randomUUID } from 'node:crypto';
import type {
  Activity,
  Pipeline,
  QueuedWebhook,
  User,
  WebhookDeliveryHistory,
  WebhookDeliveryRecord,
  WebhookDeliverySummary,
} from '../shared/types.js';
import { demo } from './config.js';
import { AppError, requireActive, requireReleaseManager } from './domain.js';
import { get, listRecent, writeAll, type Write } from './store.js';
import { enqueueWebhook } from './webhook-queue.js';
import { processWebhook } from './webhook-processing.js';

export async function saveDelivery(
  record: WebhookDeliveryRecord,
  expected?: number,
  extra: Write[] = [],
) {
  const pk = `P#${record.envelope.pipelineId}`;
  await writeAll([
    ...[
      'DELIVERY#' + record.deliveryId,
      `DELIVERY_HISTORY#${record.receivedAt}#${record.deliveryId}`,
    ].map((sk) => ({
      pk,
      sk,
      entity: record,
      expiresAt: record.expiresAt,
      expected,
    })),
    ...extra,
  ]);
}

// SQS FIFO serializes each pipeline. A timed-out attempt can restart, while a
// completed receipt suppresses later redeliveries beyond SQS's five-minute window.
export async function consumeWebhook(envelope: QueuedWebhook) {
  const pk = `P#${envelope.pipelineId}`;
  const existing = await get<WebhookDeliveryRecord>(
    pk,
    `DELIVERY#${envelope.deliveryId}`,
  );
  if (
    existing &&
    (existing.envelope.pipelineId !== envelope.pipelineId ||
      existing.envelope.payloadHash !== envelope.payloadHash ||
      existing.event !== envelope.event ||
      existing.envelope.repository.toLowerCase() !==
        envelope.repository.toLowerCase() ||
      existing.envelope.installationId !== envelope.installationId)
  ) {
    throw new Error(
      'Webhook delivery identity mismatch. Inspect queue recovery.',
    );
  }
  if (existing && ['processed', 'skipped'].includes(existing.status)) return;
  const timestamp = new Date().toISOString();
  const record: WebhookDeliveryRecord = {
    ...(existing ?? {
      deliveryId: envelope.deliveryId,
      event: envelope.event,
      receivedAt: envelope.receivedAt,
      envelope,
      expiresAt: Math.floor(Date.now() / 1000) + 30 * 86400,
    }),
    updatedAt: timestamp,
    status: 'processing',
    attempts: (existing?.attempts ?? 0) + 1,
    version: (existing?.version ?? 0) + 1,
  };
  await saveDelivery(record, existing?.version);
  try {
    const pipeline = await get<Pipeline>(
      'ORG',
      `PIPELINE#${envelope.pipelineId}`,
    );
    if (
      !pipeline?.active ||
      pipeline.installationId !== envelope.installationId ||
      pipeline.repository.toLowerCase() !== envelope.repository.toLowerCase()
    ) {
      await saveDelivery(
        {
          ...record,
          status: 'skipped',
          updatedAt: new Date().toISOString(),
          version: record.version + 1,
        },
        record.version,
      );
      return;
    }
    await processWebhook(
      pipeline,
      record.event,
      record.envelope.push,
      record.receivedAt,
    );
  } catch {
    await saveDelivery(
      {
        ...record,
        status: 'failed',
        updatedAt: new Date().toISOString(),
        version: record.version + 1,
      },
      record.version,
    );
    throw new Error(
      'Webhook processing failed. Automatic retry or delivery recovery is required.',
    );
  }
  await saveDelivery(
    {
      ...record,
      status: 'processed',
      updatedAt: new Date().toISOString(),
      version: record.version + 1,
    },
    record.version,
  );
}

function summary(record: WebhookDeliveryRecord): WebhookDeliverySummary {
  const {
    deliveryId,
    event,
    receivedAt,
    updatedAt,
    status,
    attempts,
    version,
  } = record;
  return {
    deliveryId,
    event,
    receivedAt,
    updatedAt,
    status,
    attempts,
    version,
  };
}

export async function webhookDeliveries(
  pipeline: Pipeline,
): Promise<WebhookDeliveryHistory> {
  if (demo) return { simulated: true, deliveries: [] };
  const records = await listRecent<WebhookDeliveryRecord>(
    `P#${pipeline.id}`,
    'DELIVERY_HISTORY#',
    20,
  );
  return {
    simulated: false,
    deliveries: records
      .filter((record) => record.expiresAt > Date.now() / 1000)
      .map(summary),
  };
}

export async function retryWebhookDelivery(
  pipeline: Pipeline,
  deliveryId: string,
  version: number,
  actor: User,
) {
  requireReleaseManager(actor, pipeline);
  requireActive(pipeline);
  if (demo)
    throw new AppError(
      409,
      'Local simulation has no durable webhook queue. Use the live delivery recovery workflow for a real installation.',
    );
  const record = await get<WebhookDeliveryRecord>(
    `P#${pipeline.id}`,
    `DELIVERY#${deliveryId}`,
  );
  if (!record || record.expiresAt <= Date.now() / 1000)
    throw new AppError(
      404,
      'Delivery receipt is unavailable or expired. Redeliver in GitHub, or inspect the dead-letter queue.',
    );
  if (record.version !== version || record.status !== 'failed')
    throw new AppError(
      409,
      'Delivery changed or is not failed. Refresh delivery history before retrying.',
    );
  if (
    record.envelope.pipelineId !== pipeline.id ||
    record.envelope.repository.toLowerCase() !==
      pipeline.repository.toLowerCase() ||
    record.envelope.installationId !== pipeline.installationId
  )
    throw new AppError(
      409,
      'Delivery no longer matches this pipeline. Review installation configuration before recovery.',
    );
  const queued = {
    ...record,
    status: 'queued' as const,
    updatedAt: new Date().toISOString(),
    version: record.version + 1,
  };
  const event: Activity = {
    id: randomUUID(),
    pipelineId: pipeline.id,
    actor: actor.email,
    createdAt: queued.updatedAt,
    version: 1,
    message: `Requested retry of ${record.event} webhook delivery ${deliveryId}.`,
  };
  // Enqueue first: a crash must not leave a queued receipt without a durable
  // message. An ambiguous send retains the failed state and stable retry ID.
  await enqueueWebhook(record.envelope, queued.version);
  const activityWrite: Write = {
    pk: `P#${pipeline.id}`,
    sk: `EVENT#${event.createdAt}#${event.id}`,
    entity: event,
  };
  try {
    await saveDelivery(queued, record.version, [activityWrite]);
  } catch (error) {
    if (!(error instanceof AppError && error.status === 409)) throw error;
    // The consumer/native retry can already be processing or finished. Never
    // replace its state; retain the requesting actor as a separate event.
    await writeAll([activityWrite]);
  }
}
