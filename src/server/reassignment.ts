import { initialStageIndex } from '../shared/hotfix.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  Activity,
  ConflictRequest,
  Pipeline,
  Promotion,
  RegisteredUser,
  User,
  WorkItem,
} from '../shared/types.js';
import { AppError, requireActive, requireReleaseManager } from './domain.js';
import {
  get,
  list,
  itemClaimOwner,
  migratePromotionLocks,
  releaseClaim,
  writeAll,
  type ReadCheck,
  type Write,
} from './store.js';

export const reassignmentSchema = z.object({
  ownerEmail: z.email().transform((value) => value.toLowerCase()),
  reason: z.string().trim().min(5).max(500),
  version: z.number().int().positive(),
});

export async function reassignWorkItem(
  pipelineId: string,
  itemId: string,
  actor: User,
  data: z.infer<typeof reassignmentSchema>,
) {
  const pk = `P#${pipelineId}`;
  const pipeline = await get<Pipeline>('ORG', `PIPELINE#${pipelineId}`);
  if (!pipeline) throw new AppError(404, 'Pipeline not found.');
  requireReleaseManager(actor, pipeline);
  requireActive(pipeline);
  await migratePromotionLocks(pk);
  const currentItem = await get<WorkItem>(pk, `ITEM#${itemId}`);
  if (!currentItem) throw new AppError(404, 'Work item not found.');
  const scope = currentItem.hotfix
    ? initialStageIndex(pipeline, currentItem)
    : currentItem.status === 'in_progress'
      ? 0
      : currentItem.stageIndex + 1;
  const heldBy = await itemClaimOwner(pk, itemId, scope);
  const owner = heldBy ?? randomUUID();
  const temporaryClaim = { pk, sk: `CLAIM#${itemId}`, owner, scope };
  if (!heldBy)
    await writeAll([], undefined, [{ pk, sk: 'LOCK' }], {
      acquire: [temporaryClaim],
    });
  try {
    const item = await get<WorkItem>(pk, `ITEM#${itemId}`);
    if (!item || item.pipelineId !== pipelineId)
      throw new AppError(404, 'Work item not found.');
    if (item.version !== data.version)
      throw new AppError(
        409,
        'Work item changed. Close and reopen reassignment to review the current owner.',
      );
    if (item.status === 'creating')
      throw new AppError(
        409,
        'Wait for branch creation to finish before reassigning.',
      );
    if (
      item.status === 'discarded' ||
      (item.stageIndex === pipeline.stages.length - 1 &&
        (!item.hotfix ||
          pipeline.stages.every(
            (_, index) => !!item.hotfix!.appliedStages[String(index)],
          )))
    )
      throw new AppError(
        409,
        'Only open work can be reassigned. Completed and discarded ownership remains in history.',
      );
    if (item.ownerEmail === data.ownerEmail)
      throw new AppError(409, 'Choose a different work item owner.');
    if (!pipeline.members.includes(data.ownerEmail))
      throw new AppError(
        400,
        'The new owner must be a member of this pipeline. Add them in Manage members first.',
      );
    const target = await get<RegisteredUser>('ORG', `USER#${data.ownerEmail}`);
    if (target?.disabled)
      throw new AppError(
        409,
        'The new owner account is disabled. Choose an enabled member.',
      );
    const job = heldBy
      ? await get<Promotion>(pk, `PROMO#${heldBy}`)
      : undefined;
    if (
      heldBy &&
      (!job ||
        job.id !== heldBy ||
        job.pipelineId !== pipelineId ||
        !job.itemIds.includes(item.id) ||
        !['conflict', 'awaiting_merge'].includes(job.status))
    ) {
      throw new AppError(
        409,
        'Wait for the active operation to finish, or use Worker recovery before reassigning.',
      );
    }
    const requests = (await list<ConflictRequest>(pk, 'REQUEST#')).filter(
      (request) => request.itemId === item.id && request.status === 'open',
    );
    if (
      requests.some(
        (request) =>
          request.promotionId !== job?.id || !job.itemIds.includes(item.id),
      )
    ) {
      throw new AppError(
        409,
        'Open conflict requests do not match the active promotion. Review Worker recovery before reassigning.',
      );
    }
    const ownerId = target?.id ?? `invited:${data.ownerEmail}`;
    const timestamp = new Date().toISOString();
    const activity: Activity = {
      id: randomUUID(),
      pipelineId,
      actor: actor.email,
      createdAt: timestamp,
      version: 1,
      message: `${item.key}: reassigned from ${item.ownerEmail} to ${data.ownerEmail}; transferred ${requests.length} open conflict request(s). Reason: ${data.reason}`,
    };
    const writes: Write[] = [
      {
        pk,
        sk: `ITEM#${item.id}`,
        entity: {
          ...item,
          ownerEmail: data.ownerEmail,
          ownerId,
          version: item.version + 1,
        },
        expected: item.version,
      },
      ...requests.map((request) => ({
        pk,
        sk: `REQUEST#${request.id}`,
        entity: {
          ...request,
          assigneeEmail: data.ownerEmail,
          assigneeId: ownerId,
          version: request.version + 1,
        },
        expected: request.version,
      })),
      { pk, sk: `EVENT#${timestamp}#${activity.id}`, entity: activity },
      // Invalidate concurrent resolution submissions and requests based on the old owner.
      ...(job
        ? [
            {
              pk,
              sk: `PROMO#${job.id}`,
              entity: { ...job, version: job.version + 1 },
              expected: job.version,
            },
          ]
        : []),
    ];
    const checks: ReadCheck[] = [
      { pk: 'ORG', sk: `PIPELINE#${pipeline.id}`, expected: pipeline.version },
      { pk: 'ORG', sk: `USER#${data.ownerEmail}`, expected: target?.version },
      ...(heldBy ? [{ pk, sk: `CLAIM#${itemId}`, owner }] : []),
    ];
    if (writes.length + checks.length + (heldBy ? 0 : 1) > 100)
      throw new AppError(
        409,
        'Too many open conflict requests to transfer atomically. Ask an installation operator to inspect this work item.',
      );
    await writeAll(
      writes,
      undefined,
      checks,
      heldBy ? {} : { release: [temporaryClaim] },
    );
  } finally {
    if (!heldBy) await releaseClaim(temporaryClaim);
  }
}
