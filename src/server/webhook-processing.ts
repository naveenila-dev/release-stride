import { initialStageIndex } from '../shared/hotfix.js';
import type { Pipeline, QueuedWebhook, WorkItem } from '../shared/types.js';
import { reconcileGithub } from './reconciliation.js';
import { observeWebhook, finishWebhook } from './webhook-observation.js';
import { ensureDevelopmentPullRequest } from './github.js';
import { get, list, save } from './store.js';

export async function processWebhook(
  pipeline: Pipeline,
  event: QueuedWebhook['event'],
  push?: QueuedWebhook['push'],
  receivedAt?: string,
) {
  const receipt = await observeWebhook(pipeline.id, event, receivedAt);
  try {
    const pk = `P#${pipeline.id}`;
    const items =
      push && !push.deleted
        ? (await list<WorkItem>(pk, 'ITEM#')).filter(
            (item) =>
              item.branch === push.branch &&
              item.stageIndex === initialStageIndex(pipeline, item) &&
              item.status === 'in_progress',
          )
        : [];
    for (const item of items) {
      const prNumber = await ensureDevelopmentPullRequest(pipeline, item);
      if (!prNumber) continue;
      const fresh = await get<WorkItem>(pk, `ITEM#${item.id}`);
      if (
        fresh?.status === 'in_progress' &&
        fresh.stageIndex === initialStageIndex(pipeline, fresh) &&
        fresh.sourcePr !== prNumber
      ) {
        await save(
          pk,
          `ITEM#${item.id}`,
          { ...fresh, sourcePr: prNumber, version: fresh.version + 1 },
          fresh.version,
        );
      }
    }
    // Payloads are hints. Reconciliation reads live GitHub state and retains
    // conditional item/promotion writes and matching promotion-lock release.
    await reconcileGithub(
      pipeline,
      push
        ? { branch: push.branch, before: push.before, forced: push.forced }
        : undefined,
    );
  } catch (error) {
    await finishWebhook(pipeline.id, receipt, 'failed');
    throw error;
  }
  await finishWebhook(pipeline.id, receipt, 'processed');
}
