import { processWebhook } from './webhook-processing.js';
import { deliveryIdSchema, enqueueWebhooks } from './webhook-queue.js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config, demo } from './config.js';
import { AppError } from './domain.js';
import { list } from './store.js';
import type { Pipeline, QueuedWebhook } from '../shared/types.js';

const pushSchema = z.object({
  ref: z.string().min(1).max(1024),
  deleted: z.boolean(),
  before: z
    .string()
    .regex(/^[a-f0-9]{40}$/i)
    .optional(),
  forced: z.boolean().optional(),
  repository: z.object({ full_name: z.string() }),
  installation: z.object({ id: z.number().int().positive() }),
});

export async function githubWebhook(request: Request): Promise<Response> {
  const { githubWebhookSecret } = await config();
  if (!githubWebhookSecret)
    throw new AppError(503, 'GitHub webhook secret is not configured.');
  const raw = Buffer.from(await request.arrayBuffer());
  if (raw.length > 5_000_000)
    throw new AppError(413, 'Webhook payload too large.');
  const signature = request.headers.get('x-hub-signature-256') ?? '';
  const expected = `sha256=${createHmac('sha256', githubWebhookSecret).update(raw).digest('hex')}`;
  if (
    !/^sha256=[a-f0-9]{64}$/.test(signature) ||
    !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  )
    throw new AppError(401, 'Invalid webhook signature.');
  const event = request.headers.get('x-github-event');
  if (!['push', 'pull_request', 'delete'].includes(event ?? ''))
    return Response.json({ ok: true });
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new AppError(400, 'Invalid JSON.');
  }
  const identity = z
    .object({
      repository: z.object({ full_name: z.string() }),
      installation: z.object({ id: z.number().int().positive() }),
    })
    .parse(payload);
  const push = event === 'push' ? pushSchema.parse(payload) : undefined;
  if (push && !push.ref.startsWith('refs/heads/'))
    return Response.json({ ok: true });
  const branch = push?.ref.slice('refs/heads/'.length);

  const pipelines = (await list<Pipeline>('ORG', 'PIPELINE#')).filter(
    (p) =>
      p.active &&
      p.installationId === identity.installation.id &&
      p.repository.toLowerCase() ===
        identity.repository.full_name.toLowerCase(),
  );
  if (!pipelines.length) return Response.json({ ok: true });
  if (demo) {
    for (const pipeline of pipelines)
      await processWebhook(
        pipeline,
        event as QueuedWebhook['event'],
        push
          ? {
              branch: branch!,
              deleted: push.deleted,
              before: push.before,
              forced: push.forced,
            }
          : undefined,
      );
    return Response.json({ ok: true });
  }
  const deliveryId = deliveryIdSchema.parse(
    request.headers.get('x-github-delivery'),
  );
  const receivedAt = new Date().toISOString(),
    payloadHash = createHash('sha256').update(raw).digest('hex');
  await enqueueWebhooks(
    pipelines.map((pipeline) => ({
      pipelineId: pipeline.id,
      deliveryId,
      event: event as QueuedWebhook['event'],
      receivedAt,
      repository: identity.repository.full_name,
      installationId: identity.installation.id,
      payloadHash,
      ...(push
        ? {
            push: {
              branch: branch!,
              deleted: push.deleted,
              before: push.before,
              forced: push.forced,
            },
          }
        : {}),
    })),
  );
  return Response.json({ ok: true, queued: true }, { status: 202 });
}
