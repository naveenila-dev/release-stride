import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  Activity,
  Pipeline,
  RegisteredUser,
  User,
  WorkItem,
} from '../shared/types.js';
import { initialMergeState } from '../shared/hotfix.js';
import { demo } from './config.js';
import {
  AppError,
  branchFor,
  itemSchema,
  requireActive,
  requireReleaseManager,
} from './domain.js';
import {
  closeDevelopmentPullRequests,
  createHotfixBranch,
  ensureDevelopmentPullRequest,
  mergePullRequest,
} from './github.js';
import {
  get,
  itemClaimOwner,
  lock,
  nextWorkItemNumber,
  save,
  unlock,
  writeAll,
} from './store.js';
import { queuePromotion } from './promotions.js';

export const hotfixPolicySchema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().min(10).max(500),
  version: z.number().int().positive(),
});
export const hotfixSchema = itemSchema.extend({
  reason: z.string().trim().min(10).max(1000),
  ownerEmail: z.email().transform((email) => email.toLowerCase()),
  requestId: z.uuid(),
});
const time = () => new Date().toISOString();
async function freshPipeline(id: string, actor: User) {
  const pipeline = await get<Pipeline>('ORG', `PIPELINE#${id}`);
  if (!pipeline) throw new AppError(404, 'Pipeline not found.');
  requireReleaseManager(actor, pipeline);
  requireActive(pipeline);
  return pipeline;
}
function event(pipelineId: string, actor: User, message: string): Activity {
  return {
    id: randomUUID(),
    pipelineId,
    actor: actor.email,
    message,
    createdAt: time(),
    version: 1,
  };
}
const eventWrite = (activity: Activity) => ({
  pk: `P#${activity.pipelineId}`,
  sk: `EVENT#${activity.createdAt}#${activity.id}`,
  entity: activity,
});
function requireRoute(pipeline: Pipeline) {
  if (!pipeline.hotfixPolicy?.enabled)
    throw new AppError(
      409,
      'A release manager must approve the direct-to-final-stage hotfix route for this pipeline first.',
    );
}

export async function setHotfixPolicy(
  id: string,
  actor: User,
  data: z.infer<typeof hotfixPolicySchema>,
) {
  const pk = `P#${id}`,
    owner = randomUUID();
  await freshPipeline(id, actor);
  await lock(pk, owner);
  try {
    const pipeline = await freshPipeline(id, actor);
    if (pipeline.version !== data.version)
      throw new AppError(
        409,
        'Pipeline changed. Refresh before reviewing the hotfix route.',
      );
    const hotfixPolicy = {
      enabled: data.enabled,
      reason: data.reason,
      approvedBy: actor.email,
      approvedAt: time(),
    };
    await writeAll(
      [
        {
          pk: 'ORG',
          sk: `PIPELINE#${id}`,
          entity: { ...pipeline, hotfixPolicy, version: pipeline.version + 1 },
          expected: pipeline.version,
        },
        eventWrite(
          event(
            id,
            actor,
            `${data.enabled ? 'Approved' : 'Disabled'} hotfix route: work from ${pipeline.stages.at(-1)!.branch} directly into that final stage. Reason: ${data.reason}`,
          ),
        ),
      ],
      undefined,
      [{ pk, sk: 'LOCK', owner }],
    );
    return { ok: true, simulated: demo };
  } finally {
    await unlock(pk, owner);
  }
}

export async function createHotfix(
  id: string,
  actor: User,
  data: z.infer<typeof hotfixSchema>,
) {
  const pk = `P#${id}`,
    owner = randomUUID();
  const pipeline = await freshPipeline(id, actor),
    index = pipeline.stages.length - 1;
  await lock(pk, owner, index);
  try {
    const fresh = await freshPipeline(id, actor);
    requireRoute(fresh);
    const existing = await get<WorkItem>(pk, `ITEM#${data.requestId}`);
    if (existing) {
      if (
        !existing.hotfix ||
        existing.pipelineId !== id ||
        existing.hotfix.requestedBy !== actor.email ||
        existing.key !== data.key ||
        existing.title !== data.title ||
        existing.type !== data.type ||
        existing.hotfix.reason !== data.reason ||
        existing.ownerEmail !== data.ownerEmail
      )
        throw new AppError(
          409,
          'This hotfix request ID already belongs to a different request. Refresh and review the existing hotfix.',
        );
      return existing;
    }
    if (!fresh.members.includes(data.ownerEmail))
      throw new AppError(400, 'Choose a pipeline member to own this hotfix.');
    const account = await get<RegisteredUser>('ORG', `USER#${data.ownerEmail}`);
    if (account?.disabled)
      throw new AppError(409, 'The hotfix owner account is disabled.');
    let item: WorkItem = {
      id: data.requestId,
      pipelineId: id,
      key: data.key,
      title: data.title,
      type: data.type,
      ownerEmail: data.ownerEmail,
      ownerId: account?.id ?? `invited:${data.ownerEmail}`,
      branch: branchFor(await nextWorkItemNumber()),
      status: 'creating',
      stageIndex: index,
      createdAt: time(),
      version: 1,
      hotfix: {
        reason: data.reason,
        requestedBy: actor.email,
        policyApprovedBy: fresh.hotfixPolicy!.approvedBy,
        policyApprovedAt: fresh.hotfixPolicy!.approvedAt,
        appliedStages: {},
      },
    };
    await writeAll([{ pk, sk: `ITEM#${item.id}`, entity: item }], undefined, [
      { pk: 'ORG', sk: `PIPELINE#${id}`, expected: fresh.version },
      { pk: 'ORG', sk: `USER#${data.ownerEmail}`, expected: account?.version },
      { pk, sk: `LOCK#${index}`, owner },
    ]);
    try {
      const baseline = async (sha: string) => {
        const updated = {
          ...item,
          hotfix: { ...item.hotfix!, baselineSha: sha },
          version: item.version + 1,
        };
        await save(pk, `ITEM#${item.id}`, updated, item.version);
        item = updated;
      };
      const branchUrl = demo
        ? (await baseline('a'.repeat(40)), undefined)
        : await createHotfixBranch(fresh, item.branch, baseline);
      const updated: WorkItem = {
        ...item,
        branchUrl,
        status: 'in_progress',
        version: item.version + 1,
      };
      await writeAll([
        { pk, sk: `ITEM#${item.id}`, entity: updated, expected: item.version },
        eventWrite(
          event(
            id,
            actor,
            `${item.key}: created hotfix branch ${item.branch} from the final stage. Reason: ${data.reason}${demo ? ' (simulated)' : ''}`,
          ),
        ),
      ]);
      return updated;
    } catch {
      // A lost response can mean the ref exists. Retain it; never recreate or adopt automatically.
      const failed: WorkItem = {
        ...item,
        status: 'failed',
        error:
          'Hotfix branch creation could not be confirmed. Inspect the saved branch and GitHub history before discarding or replacing this hotfix; do not delete or adopt an uncertain branch.',
        version: item.version + 1,
      };
      await writeAll([
        { pk, sk: `ITEM#${item.id}`, entity: failed, expected: item.version },
        eventWrite(
          event(
            id,
            actor,
            `${item.key}: hotfix branch creation could not be confirmed; operator inspection required.`,
          ),
        ),
      ]);
      throw new AppError(502, failed.error!);
    }
  } finally {
    await unlock(pk, owner, index);
  }
}

export async function mergeHotfix(
  id: string,
  itemId: string,
  actor: User,
  version: number,
) {
  const pipeline = await freshPipeline(id, actor),
    pk = `P#${id}`,
    owner = randomUUID(),
    index = pipeline.stages.length - 1;
  await lock(pk, owner, index);
  try {
    const fresh = await freshPipeline(id, actor);
    requireRoute(fresh);
    const item = await get<WorkItem>(pk, `ITEM#${itemId}`);
    if (!item?.hotfix || item.pipelineId !== id)
      throw new AppError(404, 'Hotfix not found.');
    if (item.version !== version)
      throw new AppError(409, 'Hotfix changed. Refresh before merging.');
    if (item.hotfix.productionSha) return { ok: true, simulated: demo };
    if (
      item.status !== 'in_progress' ||
      item.stageIndex !== index ||
      !item.hotfix.baselineSha
    )
      throw new AppError(
        409,
        'Only a successfully created, unmerged hotfix can be merged.',
      );
    const claim = await itemClaimOwner(pk, item.id, index);
    if (claim && claim !== owner)
      throw new AppError(409, 'This hotfix is reserved by another operation.');
    const prNumber = demo
      ? (item.sourcePr ?? 42)
      : await ensureDevelopmentPullRequest(fresh, item);
    if (!prNumber)
      throw new AppError(
        409,
        'Push hotfix commits before preparing its production PR.',
      );
    const sha = demo
      ? item.id.replaceAll('-', '').padEnd(40, '0').slice(0, 40)
      : await mergePullRequest(
          fresh,
          prNumber,
          fresh.stages[index].branch,
          item.branch,
        );
    await writeAll(
      [
        {
          pk,
          sk: `ITEM#${item.id}`,
          entity: initialMergeState(fresh, item, sha, prNumber),
          expected: item.version,
        },
        eventWrite(
          event(
            id,
            actor,
            `${item.key}: hotfix merged into the final Git stage; propagation into ${index} earlier stage(s) remains required. Deployment success is unverified.${demo ? ' (simulated)' : ''}`,
          ),
        ),
      ],
      undefined,
      [
        { pk: 'ORG', sk: `PIPELINE#${id}`, expected: fresh.version },
        { pk, sk: `LOCK#${index}`, owner },
      ],
    );
    return { ok: true, simulated: demo };
  } finally {
    await unlock(pk, owner, index);
  }
}

export async function backportHotfix(
  id: string,
  itemId: string,
  actor: User,
  targetIndex: number,
  version: number,
) {
  const pipeline = await freshPipeline(id, actor),
    item = await get<WorkItem>(`P#${id}`, `ITEM#${itemId}`);
  if (!item?.hotfix || item.pipelineId !== id)
    throw new AppError(404, 'Hotfix not found.');
  if (item.version !== version)
    throw new AppError(
      409,
      'Hotfix changed. Refresh before preparing a backport.',
    );
  return queuePromotion(pipeline, [itemId], targetIndex, actor.email, {
    kind: 'hotfix_backport',
    sourceSha: item.hotfix.productionSha ?? '',
    version,
  });
}

export async function discardHotfix(
  id: string,
  itemId: string,
  actor: User,
  version: number,
) {
  const pipeline = await freshPipeline(id, actor),
    pk = `P#${id}`,
    owner = randomUUID(),
    index = pipeline.stages.length - 1;
  await lock(pk, owner, index);
  try {
    const fresh = await freshPipeline(id, actor);
    const item = await get<WorkItem>(pk, `ITEM#${itemId}`);
    if (!item?.hotfix || item.pipelineId !== id)
      throw new AppError(404, 'Hotfix not found.');
    if (
      item.version !== version ||
      item.hotfix.productionSha ||
      item.commitSha ||
      !['in_progress', 'failed'].includes(item.status)
    )
      throw new AppError(
        409,
        'Only unmerged, stopped hotfix creation can be discarded. Refresh or reconcile GitHub.',
      );
    const claim = await itemClaimOwner(pk, item.id, index);
    if (claim && claim !== owner)
      throw new AppError(409, 'This hotfix is reserved by another operation.');
    if (!demo) await closeDevelopmentPullRequests(fresh, item);
    await writeAll(
      [
        {
          pk,
          sk: `ITEM#${item.id}`,
          entity: { ...item, status: 'discarded', version: item.version + 1 },
          expected: item.version,
        },
        eventWrite(
          event(
            id,
            actor,
            `${item.key}: discarded unmerged hotfix; branch retained.`,
          ),
        ),
      ],
      undefined,
      [
        { pk: 'ORG', sk: `PIPELINE#${id}`, expected: fresh.version },
        { pk, sk: `LOCK#${index}`, owner },
      ],
    );
    return { ok: true, simulated: demo };
  } finally {
    await unlock(pk, owner, index);
  }
}

export async function prepareHotfix(
  id: string,
  itemId: string,
  actor: User,
  version: number,
) {
  const pipeline = await freshPipeline(id, actor),
    pk = `P#${id}`,
    owner = randomUUID(),
    index = pipeline.stages.length - 1;
  await lock(pk, owner, index);
  try {
    const fresh = await freshPipeline(id, actor);
    requireRoute(fresh);
    const item = await get<WorkItem>(pk, `ITEM#${itemId}`);
    if (!item?.hotfix || item.pipelineId !== id)
      throw new AppError(404, 'Hotfix not found.');
    if (
      item.version !== version ||
      item.status !== 'in_progress' ||
      item.hotfix.productionSha ||
      !item.hotfix.baselineSha
    )
      throw new AppError(
        409,
        'Refresh and select a successfully created, unmerged hotfix.',
      );
    const prNumber = demo
      ? (item.sourcePr ?? 42)
      : await ensureDevelopmentPullRequest(fresh, item);
    if (!prNumber)
      throw new AppError(
        409,
        'Push hotfix commits before preparing its production PR.',
      );
    if (item.sourcePr !== prNumber)
      await save(
        pk,
        `ITEM#${item.id}`,
        { ...item, sourcePr: prNumber, version: item.version + 1 },
        item.version,
      );
    return { ok: true, simulated: demo };
  } finally {
    await unlock(pk, owner, index);
  }
}
