import { randomUUID } from 'node:crypto';
import type { Activity, Pipeline, User, WorkItem } from '../shared/types.js';
import { demo } from './config.js';
import { AppError, requireActive, requireMember } from './domain.js';
import { retryMissingBranch } from './github.js';
import { get, itemClaimOwner, lock, save, unlock, writeAll } from './store.js';

export async function retryWorkBranch(
  pipelineId: string,
  itemId: string,
  actor: User,
  version: number,
) {
  const pk = `P#${pipelineId}`,
    owner = randomUUID();
  await lock(pk, owner, 0);
  try {
    const pipeline = await get<Pipeline>('ORG', `PIPELINE#${pipelineId}`);
    if (!pipeline) throw new AppError(404, 'Pipeline not found.');
    requireMember(actor, pipeline);
    requireActive(pipeline);
    const item = await get<WorkItem>(pk, `ITEM#${itemId}`);
    if (!item || item.pipelineId !== pipelineId)
      throw new AppError(404, 'Work item not found.');
    if (
      actor.role !== 'admin' &&
      !pipeline.releaseManagers?.includes(actor.email) &&
      item.ownerEmail !== actor.email
    )
      throw new AppError(
        403,
        'Only the owner or a release manager can retry branch creation.',
      );
    if (item.version !== version)
      throw new AppError(
        409,
        'Work item changed. Refresh before retrying branch creation.',
      );
    if (
      item.status !== 'failed' ||
      item.stageIndex !== 0 ||
      item.commitSha ||
      item.sourcePr
    )
      throw new AppError(
        409,
        'Only failed, unmerged branch creation can be retried.',
      );
    if (pipeline.stages.some((stage) => stage.branch === item.branch))
      throw new AppError(
        409,
        'The saved work branch matches a stage branch. Ask an installation operator to inspect this record.',
      );
    const reservation = await itemClaimOwner(pk, itemId, 0);
    if (reservation && reservation !== owner)
      throw new AppError(
        409,
        'This work item is reserved by another operation. Use Worker recovery before retrying.',
      );
    let started = false;
    const begin = async () => {
      await save(
        pk,
        `ITEM#${item.id}`,
        { ...item, status: 'creating', error: undefined, version: version + 1 },
        version,
      );
      started = true;
    };
    let branchUrl: string | undefined,
      failed = false;
    try {
      if (demo) await begin();
      else branchUrl = await retryMissingBranch(pipeline, item.branch, begin);
    } catch (error) {
      // Inspection failures do not mutate the card. Once a create was attempted,
      // a lost response is uncertain: a later retry must inspect GitHub again.
      if (!started) throw error;
      failed = true;
    }
    const timestamp = new Date().toISOString();
    const updated: WorkItem = {
      ...item,
      branchUrl: failed ? item.branchUrl : branchUrl,
      status: failed ? 'failed' : 'in_progress',
      error: failed
        ? 'Could not confirm branch creation. Check integration health, then retry. If the branch or a pull request exists, ask an installation operator to inspect it before creating replacement work.'
        : undefined,
      version: version + 2,
    };
    const activity: Activity = {
      id: randomUUID(),
      pipelineId,
      actor: actor.email,
      createdAt: timestamp,
      version: 1,
      message: `${item.key}: branch creation retry ${failed ? 'failed; inspect GitHub before retrying' : `created ${item.branch}`}${demo ? ' (simulated)' : ''}.`,
    };
    await writeAll(
      [
        { pk, sk: `ITEM#${item.id}`, entity: updated, expected: version + 1 },
        { pk, sk: `EVENT#${timestamp}#${activity.id}`, entity: activity },
      ],
      undefined,
      [
        {
          pk: 'ORG',
          sk: `PIPELINE#${pipeline.id}`,
          expected: pipeline.version,
        },
        { pk, sk: 'LOCK#0', owner },
      ],
    );
    if (failed) throw new AppError(502, updated.error!);
    return { ok: true, simulated: demo };
  } finally {
    await unlock(pk, owner, 0);
  }
}
