import { randomUUID } from 'node:crypto';
import {
  AppError,
  requireActive,
  requireReleaseManager,
  validateSelection,
} from './domain.js';
import { demo } from './config.js';
import { orderPromotion } from './dependencies.js';
import { ensureDevelopmentPullRequest, mergePullRequest } from './github.js';
import { queuePromotion, recordPromotion } from './promotions.js';
import { get, list, lock, save, unlock } from './store.js';
import type { Pipeline, Promotion, User, WorkItem } from '../shared/types.js';

export async function advanceItems(
  pipeline: Pipeline,
  user: User,
  itemIds: string[],
  sourceIndex: number,
) {
  const pk = `P#${pipeline.id}`;
  if (new Set(itemIds).size !== itemIds.length)
    throw new AppError(400, 'Duplicate work items.');
  const readItems = async () =>
    Promise.all(
      itemIds.map(async (id) => {
        const item = await get<WorkItem>(pk, `ITEM#${id}`);
        if (!item) throw new AppError(404, 'Work item not found.');
        return item;
      }),
    );
  if (sourceIndex < -1 || sourceIndex >= pipeline.stages.length - 1)
    throw new AppError(400, 'Select a stage before the final stage.');
  let nextIndex: number;
  if (sourceIndex === -1) {
    const owner = randomUUID();
    await lock(pk, owner);
    try {
      const fresh = await get<Pipeline>('ORG', `PIPELINE#${pipeline.id}`);
      if (!fresh) throw new AppError(404, 'Pipeline not found.');
      requireActive(fresh);
      let items = await readItems();
      if (
        items.some(
          (item) =>
            user.role !== 'admin' &&
            !fresh.releaseManagers?.includes(user.email) &&
            item.ownerEmail !== user.email,
        )
      )
        throw new AppError(
          403,
          'Only the owner or a release manager can promote development work.',
        );
      if (
        items.some(
          (item) =>
            item.stageIndex !== 0 ||
            !['in_progress', 'ready'].includes(item.status),
        )
      )
        throw new AppError(
          409,
          'Select development work items with an open or merged PR.',
        );
      items = orderPromotion(await list<WorkItem>(pk, 'ITEM#'), itemIds, 0);
      itemIds = items.map((item) => item.id);
      // Save each successful merge so a later blocked PR cannot lose earlier progress.
      for (const item of items) {
        if (item.status === 'ready') continue;
        const prNumber = demo
          ? (item.sourcePr ?? 42)
          : await ensureDevelopmentPullRequest(fresh, item);
        if (!prNumber)
          throw new AppError(
            409,
            `${item.key}: push commits to its branch before promoting.`,
          );
        const commitSha = demo
          ? item.id.padEnd(40, '0').slice(0, 40)
          : await mergePullRequest(
              fresh,
              prNumber,
              fresh.stages[0].branch,
              item.branch,
            );
        await save(
          pk,
          `ITEM#${item.id}`,
          {
            ...item,
            sourcePr: prNumber,
            commitSha,
            status: 'ready',
            version: item.version + 1,
          },
          item.version,
        );
      }
    } finally {
      await unlock(pk, owner);
    }
    nextIndex = 1;
  } else {
    requireReleaseManager(user, pipeline);
    const items = await readItems();
    validateSelection(items, sourceIndex + 1, pipeline);
    const pending = (await list<Promotion>(pk, 'PROMO#')).find(
      (job) =>
        job.status !== 'completed' &&
        job.error !== 'Canceled by administrator.',
    );
    if (!pending) {
      // Existing ready cards may not have a next-stage PR yet (e.g. after Sync PR).
      return queuePromotion(pipeline, itemIds, sourceIndex + 1, user.email);
    }
    if (
      pending.targetIndex !== sourceIndex + 1 ||
      pending.itemIds.length !== itemIds.length ||
      pending.itemIds.some((id) => !itemIds.includes(id))
    )
      throw new AppError(
        409,
        'Select the complete group in the active promotion PR before moving it to the next stage.',
      );
    if (pending.status !== 'awaiting_merge' || !pending.prNumber)
      throw new AppError(
        409,
        'Wait for the promotion PR or resolve its worker/conflict status before promoting.',
      );
    orderPromotion(
      await list<WorkItem>(pk, 'ITEM#'),
      itemIds,
      pending.targetIndex,
    );
    const sha = demo
      ? pending.id.padEnd(40, '0').slice(0, 40)
      : await mergePullRequest(
          pipeline,
          pending.prNumber,
          pipeline.stages[pending.targetIndex].branch,
          pending.branch,
        );
    await recordPromotion(pipeline, pending, sha, user.email);
    nextIndex = pending.targetIndex + 1;
  }
  // Prepare only selected commits on the next target branch, never merge a whole stage.
  // On a start failure the merged cards remain ready, and Promote can resume preparation.
  if (nextIndex < pipeline.stages.length)
    return queuePromotion(pipeline, itemIds, nextIndex, user.email);
  return { completed: true };
}
