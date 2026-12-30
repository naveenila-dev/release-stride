import { randomUUID } from 'node:crypto';
import { CodeBuildClient, StartBuildCommand } from '@aws-sdk/client-codebuild';
import { AppError, requireActive, validateSelection } from './domain.js';
import { demo } from './config.js';
import { orderPromotion } from './dependencies.js';
import {
  get,
  list,
  lock,
  save,
  unlock,
  writeAll,
  migratePromotionLocks,
  promotionClaims,
  promotionOwner,
} from './store.js';
import { mergePullRequest } from './github.js';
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
  await migratePromotionLocks(pk);
  const fresh = await must<Pipeline>('ORG', `PIPELINE#${pipeline.id}`);
  requireActive(fresh);
  const all = await list<WorkItem>(pk, 'ITEM#');
  const items = itemIds.map((id) => all.find((item) => item.id === id));
  if (items.some((item) => !item))
    throw new AppError(404, 'Work item not found.');
  const selected = items as WorkItem[];
  validateSelection(selected, targetIndex, fresh);
  if (
    all.some(
      (item) =>
        item.stageIndex === targetIndex - 1 &&
        selected.some((peer) => peer.commitSha === item.commitSha) &&
        !itemIds.includes(item.id),
    )
  )
    throw new AppError(
      409,
      'These work items share a squash commit. Select the complete group to avoid promoting unselected changes.',
    );
  const ordered = orderPromotion(all, itemIds, targetIndex);
  itemIds = ordered.map((item) => item.id);
  const id = randomUUID();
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
  // Reserve every selected item with the job in one transaction. Unrelated
  // items can prepare PRs into the same destination without holding its merge lock.
  await writeAll(
    [{ pk, sk: `PROMO#${id}`, entity: promotion }],
    undefined,
    [
      { pk: 'ORG', sk: `PIPELINE#${fresh.id}`, expected: fresh.version },
      { pk, sk: 'LOCK' },
      ...ordered.map((item) => ({
        pk,
        sk: `ITEM#${item.id}`,
        expected: item.version,
      })),
    ],
    { acquire: promotionClaims(pk, promotion) },
  );
  try {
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
    // A start timeout can mean CodeBuild accepted the request. Retain item reservations until reconciled.
    await activity(
      pipeline.id,
      actor,
      `Promotion ${id}: worker start could not be confirmed. Reconcile before retrying.`,
    );
    throw new AppError(
      503,
      'Worker start could not be confirmed. Use Reconcile worker; the selected work items remain reserved to prevent duplicate promotions.',
    );
  }
  await activity(
    pipeline.id,
    actor,
    `Queued ${ordered.map((i) => i.key).join(', ')} → ${pipeline.stages[targetIndex].name}.`,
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
  await migratePromotionLocks(pk);
  job = await must<Promotion>(pk, `PROMO#${job.id}`);
  if (job.status === 'completed') return;
  if (job.status !== 'awaiting_merge')
    throw new AppError(409, 'This promotion is not awaiting a merged PR.');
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
    undefined,
    [],
    { release: promotionClaims(pk, job) },
  );
  await activity(
    pipeline.id,
    actor,
    `Promoted into ${pipeline.stages[job.targetIndex].name}.`,
  );
}

// Keep destination serialization only around a live merge and its saved result.
// Review, CI, conflict resolution and worker preparation hold only item claims.
export async function mergePromotion(
  pipeline: Pipeline,
  id: string,
  actor: string,
) {
  const pk = `P#${pipeline.id}`;
  await migratePromotionLocks(pk);
  let job = await must<Promotion>(pk, `PROMO#${id}`);
  const owner = randomUUID();
  await lock(pk, owner, job.targetIndex);
  try {
    job = await must<Promotion>(pk, `PROMO#${id}`);
    if (job.status === 'completed') return job;
    if (job.status !== 'awaiting_merge' || !job.prNumber)
      throw new AppError(
        409,
        'This promotion is not awaiting a reviewable PR.',
      );
    if ((await promotionOwner(pk, job)) !== job.id)
      throw new AppError(
        409,
        'Work item reservation changed. Refresh and retry.',
      );
    const items = await Promise.all(
      job.itemIds.map((itemId) => must<WorkItem>(pk, `ITEM#${itemId}`)),
    );
    validateSelection(items, job.targetIndex, pipeline);
    orderPromotion(
      await list<WorkItem>(pk, 'ITEM#'),
      job.itemIds,
      job.targetIndex,
    );
    const sha = demo
      ? job.id.padEnd(40, '0').slice(0, 40)
      : await mergePullRequest(
          pipeline,
          job.prNumber,
          pipeline.stages[job.targetIndex].branch,
          job.branch,
        );
    await recordPromotion(pipeline, job, sha, actor);
    return job;
  } finally {
    await unlock(pk, owner, job.targetIndex);
  }
}
