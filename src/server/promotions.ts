import { randomUUID } from 'node:crypto';
import { CodeBuildClient, StartBuildCommand } from '@aws-sdk/client-codebuild';
import { AppError, requireActive, validateSelection } from './domain.js';
import { demo } from './config.js';
import { orderPromotion } from './dependencies.js';
import { get, list, lock, save, unlock, writeAll } from './store.js';
import type {
  Activity,
  ConflictRequest,
  Pipeline,
  Promotion,
  WorkItem,
} from '../shared/types.js';
const builds = new CodeBuildClient({});
const now = () => new Date().toISOString();
async function must<T>(pk: string, sk: string) {
  const entity = await get<T>(pk, sk);
  if (!entity) throw new AppError(404, 'Record not found.');
  return entity;
}
async function activity(pipelineId: string, actor: string, message: string) {
  const event: Activity = {
    id: randomUUID(),
    pipelineId,
    actor,
    message,
    createdAt: now(),
    version: 1,
  };
  await save(
    `P#${pipelineId}`,
    `EVENT#${event.createdAt}#${event.id}`,
    event,
  ).catch(() => console.error('Promotion activity could not be saved.'));
}
export async function queuePromotion(
  pipeline: Pipeline,
  itemIds: string[],
  targetIndex: number,
  actor: string,
) {
  const pk = `P#${pipeline.id}`;
  let items = await Promise.all(
    itemIds.map((id) => must<WorkItem>(pk, `ITEM#${id}`)),
  );
  validateSelection(items, targetIndex, pipeline);
  const all = await list<WorkItem>(pk, 'ITEM#');
  if (
    all.some(
      (i) =>
        i.stageIndex === targetIndex - 1 &&
        items.some((s) => s.commitSha === i.commitSha) &&
        !itemIds.includes(i.id),
    )
  )
    throw new AppError(
      409,
      'These work items share a squash commit. Select the complete group to avoid promoting unselected changes.',
    );
  const id = randomUUID();
  await lock(pk, id);
  try {
    const fresh = await must<Pipeline>('ORG', `PIPELINE#${pipeline.id}`);
    requireActive(fresh);
    items = await Promise.all(
      itemIds.map((itemId) => must<WorkItem>(pk, `ITEM#${itemId}`)),
    );
    validateSelection(items, targetIndex, fresh);
    const current = await list<WorkItem>(pk, 'ITEM#');
    if (
      current.some(
        (i) =>
          i.stageIndex === targetIndex - 1 &&
          items.some((s) => s.commitSha === i.commitSha) &&
          !itemIds.includes(i.id),
      )
    )
      throw new AppError(
        409,
        'These work items share a squash commit. Select the complete group to avoid promoting unselected changes.',
      );
    items = orderPromotion(current, itemIds, targetIndex);
    validateSelection(items, targetIndex, fresh);
    itemIds = items.map((item) => item.id);
  } catch (error) {
    await unlock(pk, id);
    throw error;
  }
  const promotion: Promotion = {
    id,
    pipelineId: pipeline.id,
    itemIds,
    targetIndex,
    requestedBy: actor,
    branch: `promotion/${id}`,
    status: 'queued',
    version: 1,
    createdAt: now(),
  };
  try {
    await save(pk, `PROMO#${id}`, promotion);
    if (demo) {
      await save(
        pk,
        `PROMO#${id}`,
        { ...promotion, status: 'awaiting_merge', prNumber: 42, version: 2 },
        1,
      );
    } else {
      const result = await builds.send(
        new StartBuildCommand({
          projectName: process.env.WORKER_PROJECT,
          idempotencyToken: id,
          environmentVariablesOverride: [
            { name: 'PIPELINE_ID', value: pipeline.id },
            { name: 'PROMOTION_ID', value: id },
          ],
        }),
      );
      const latest = await must<Promotion>(pk, `PROMO#${id}`);
      try {
        await save(
          pk,
          `PROMO#${id}`,
          { ...latest, buildId: result.build?.id, version: latest.version + 1 },
          latest.version,
        );
      } catch (e) {
        if (!(e instanceof AppError && e.status === 409)) throw e;
      }
    }
  } catch {
    // A start timeout can mean CodeBuild accepted the request. Keep the lock until reconciled.
    await activity(
      pipeline.id,
      actor,
      `Promotion ${id}: worker start could not be confirmed. Reconcile before retrying.`,
    );
    throw new AppError(
      503,
      'Worker start could not be confirmed. Use Reconcile worker; the pipeline remains locked to prevent duplicate promotions.',
    );
  }
  await activity(
    pipeline.id,
    actor,
    `Queued ${items.map((i) => i.key).join(', ')} → ${pipeline.stages[targetIndex].name}.`,
  );
  return promotion;
}

export async function recordPromotion(
  pipeline: Pipeline,
  job: Promotion,
  sha: string,
  actor: string,
) {
  const pk = `P#${pipeline.id}`;
  const items = await Promise.all(
    job.itemIds.map((id) => must<WorkItem>(pk, `ITEM#${id}`)),
  );
  const requests = (await list<ConflictRequest>(pk, 'REQUEST#')).filter(
    (r) => r.promotionId === job.id && r.status === 'open',
  );
  await writeAll(
    [
      {
        pk,
        sk: `PROMO#${job.id}`,
        entity: { ...job, status: 'completed', version: job.version + 1 },
        expected: job.version,
      },
      ...items.map((i) => ({
        pk,
        sk: `ITEM#${i.id}`,
        entity: {
          ...i,
          stageIndex: job.targetIndex,
          status: 'ready' as const,
          commitSha: sha,
          version: i.version + 1,
        },
        expected: i.version,
      })),
      ...requests.map((r) => ({
        pk,
        sk: `REQUEST#${r.id}`,
        entity: { ...r, status: 'resolved' as const, version: r.version + 1 },
        expected: r.version,
      })),
    ],
    { pk, owner: job.id },
  );
  await activity(
    pipeline.id,
    actor,
    `Promoted into ${pipeline.stages[job.targetIndex].name}.`,
  );
}
