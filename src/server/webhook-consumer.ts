import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { consumeWebhook } from './webhook-deliveries.js';
import { queuedWebhookSchema } from './webhook-queue.js';

export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
  const failures: SQSBatchResponse['batchItemFailures'] = [];
  // Batch size is one in CDK. Stop at the first failure even if invoked with
  // a larger batch, so later FIFO messages cannot overtake a retry.
  for (const [index, record] of event.Records.entries()) {
    try {
      if (
        !process.env.WEBHOOK_QUEUE_ARN ||
        record.eventSource !== 'aws:sqs' ||
        record.eventSourceARN !== process.env.WEBHOOK_QUEUE_ARN ||
        record.body.length > 8192
      )
        throw new Error('Invalid queue source.');
      const envelope = queuedWebhookSchema.parse(JSON.parse(record.body));
      if (record.attributes.MessageGroupId !== envelope.pipelineId)
        throw new Error('Invalid message group.');
      await consumeWebhook(envelope);
    } catch {
      // Never log event bodies, repository names, signatures or provider errors.
      console.error('Webhook delivery attempt failed; queue retry retained.');
      failures.push(
        ...event.Records.slice(index).map((record) => ({
          itemIdentifier: record.messageId,
        })),
      );
      break;
    }
  }
  return { batchItemFailures: failures };
}
