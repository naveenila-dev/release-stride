import {
  SendMessageBatchCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { z } from 'zod';
import type { QueuedWebhook } from '../shared/types.js';
import { AppError, repositorySchema } from './domain.js';

export const deliveryIdSchema = z
  .string()
  .regex(
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
    'A GitHub delivery ID is required.',
  )
  .transform((value) => value.toLowerCase());
export const queuedWebhookSchema = z
  .object({
    pipelineId: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[A-Za-z0-9_-]+$/),
    deliveryId: deliveryIdSchema,
    event: z.enum(['push', 'pull_request', 'delete']),
    receivedAt: z.iso.datetime(),
    repository: repositorySchema,
    installationId: z.number().int().positive(),
    payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
    push: z
      .object({
        branch: z.string().min(1).max(1024),
        deleted: z.boolean(),
        before: z
          .string()
          .regex(/^[a-f0-9]{40}$/i)
          .optional(),
        forced: z.boolean().optional(),
      })
      .optional(),
  })
  .refine(
    (value) => (value.event === 'push') === !!value.push,
    'Push hints must match the event type.',
  );
const queue = new SQSClient({
  maxAttempts: 2,
  requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 },
});

// SQS accepts at most ten entries per batch. Keep each pipeline's group and
// deduplication key stable when retrying a partially accepted GitHub delivery.
export async function enqueueWebhooks(envelopes: QueuedWebhook[]) {
  if (!envelopes.length) return;
  if (envelopes.length === 1) return enqueueWebhook(envelopes[0]);
  if (!process.env.WEBHOOK_QUEUE_URL)
    throw new AppError(
      503,
      'Webhook queue is not configured. Deploy the API and webhook processor together, then redeliver in GitHub.',
    );
  try {
    for (let offset = 0; offset < envelopes.length; offset += 10) {
      const entries = envelopes
        .slice(offset, offset + 10)
        .map((envelope, index) => ({
          Id: String(index),
          MessageBody: JSON.stringify(queuedWebhookSchema.parse(envelope)),
          MessageGroupId: envelope.pipelineId,
          MessageDeduplicationId: `${envelope.pipelineId}:${envelope.deliveryId}`,
        }));
      const result = await queue.send(
        new SendMessageBatchCommand({
          QueueUrl: process.env.WEBHOOK_QUEUE_URL,
          Entries: entries,
        }),
      );
      const accepted = new Set(result.Successful?.map((entry) => entry.Id));
      if (
        result.Failed?.length ||
        accepted.size !== entries.length ||
        entries.some((entry) => !accepted.has(entry.Id))
      )
        throw new Error('Incomplete batch acceptance.');
    }
  } catch {
    throw new AppError(
      503,
      'Webhook enqueue could not be confirmed for every pipeline. Retry or redeliver in GitHub; delivery deduplication protects accepted events.',
    );
  }
}

export async function enqueueWebhook(
  envelope: QueuedWebhook,
  retryVersion?: number,
) {
  if (!process.env.WEBHOOK_QUEUE_URL)
    throw new AppError(
      503,
      'Webhook queue is not configured. Deploy the API and webhook processor together, then redeliver in GitHub.',
    );
  try {
    await queue.send(
      new SendMessageCommand({
        QueueUrl: process.env.WEBHOOK_QUEUE_URL,
        MessageBody: JSON.stringify(queuedWebhookSchema.parse(envelope)),
        MessageGroupId: envelope.pipelineId,
        MessageDeduplicationId: `${envelope.pipelineId}:${envelope.deliveryId}${retryVersion === undefined ? '' : `:${retryVersion}`}`,
      }),
    );
  } catch {
    // A send timeout may still have been accepted. Redelivery uses the same ID.
    throw new AppError(
      503,
      'Webhook enqueue could not be confirmed. Retry or redeliver in GitHub; delivery deduplication protects accepted events.',
    );
  }
}
