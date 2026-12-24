import { reconcileGithub } from './reconciliation.js';
import { observeWebhook, finishWebhook } from './webhook-observation.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from './config.js';
import { AppError } from './domain.js';
import { ensureDevelopmentPullRequest } from './github.js';
import { get, list, save } from './store.js';
import type { Pipeline, WorkItem, WebhookObservation } from '../shared/types.js';

const pushSchema = z.object({
  ref: z.string(), deleted: z.boolean(), before: z.string().optional(), forced: z.boolean().optional(),
  repository: z.object({ full_name: z.string() }),
  installation: z.object({ id: z.number().int().positive() })
});

export async function githubWebhook(request: Request): Promise<Response> {
  const { githubWebhookSecret } = await config();
  if (!githubWebhookSecret) throw new AppError(503, 'GitHub webhook secret is not configured.');
  const raw = Buffer.from(await request.arrayBuffer());
  if (raw.length > 5_000_000) throw new AppError(413, 'Webhook payload too large.');
  const signature = request.headers.get('x-hub-signature-256') ?? '';
  const expected = `sha256=${createHmac('sha256', githubWebhookSecret).update(raw).digest('hex')}`;
  if (!/^sha256=[a-f0-9]{64}$/.test(signature) || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new AppError(401, 'Invalid webhook signature.');
  const event = request.headers.get('x-github-event');
  if (!['push', 'pull_request', 'delete'].includes(event ?? '')) return Response.json({ ok: true });
  let payload: unknown;
  try { payload = JSON.parse(raw.toString('utf8')); } catch { throw new AppError(400, 'Invalid JSON.'); }
  const identity = z.object({ repository: z.object({ full_name: z.string() }), installation: z.object({ id: z.number().int().positive() }) }).parse(payload);
  const push = event === 'push' ? pushSchema.parse(payload) : undefined;
  if (push && !push.ref.startsWith('refs/heads/')) return Response.json({ ok: true });
  const branch = push?.ref.slice('refs/heads/'.length);

  const pipelines = (await list<Pipeline>('ORG', 'PIPELINE#')).filter(p => p.active && p.installationId === identity.installation.id && p.repository.toLowerCase() === identity.repository.full_name.toLowerCase());
  for (const pipeline of pipelines) {
    const receipt = await observeWebhook(pipeline.id, event as WebhookObservation['event']);
    try {
      const pk = `P#${pipeline.id}`;
      const items = push && !push.deleted ? (await list<WorkItem>(pk, 'ITEM#')).filter(i => i.branch === branch && i.stageIndex === 0 && i.status === 'in_progress') : [];
      for (const item of items) {
        const prNumber = await ensureDevelopmentPullRequest(pipeline, item);
        if (!prNumber) continue;
        // Do not overwrite a concurrent sync or discard with an older work item snapshot.
        const fresh = await get<WorkItem>(pk, `ITEM#${item.id}`);
        if (fresh?.status === 'in_progress' && fresh.stageIndex === 0 && fresh.sourcePr !== prNumber) {
          await save(pk, `ITEM#${item.id}`, { ...fresh, sourcePr: prNumber, version: fresh.version + 1 }, fresh.version);
        }
      }
      await reconcileGithub(pipeline, push ? { branch: branch!, before: push.before, forced: push.forced } : undefined);
    } catch (error) {
      await finishWebhook(pipeline.id, receipt, 'failed');
      throw error;
    }
    await finishWebhook(pipeline.id, receipt, 'processed');
  }
  return Response.json({ ok: true });
}
