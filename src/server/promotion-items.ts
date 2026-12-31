import type { Pipeline, Promotion, WorkItem } from '../shared/types.js';
import { AppError, validateSelection } from './domain.js';
import { orderPromotion } from './dependencies.js';

// One validation path for queue preparation, the real Git worker and live merge.
export function promotionItems(
  all: WorkItem[],
  job: Pick<
    Promotion,
    'kind' | 'sourceSha' | 'itemIds' | 'targetIndex' | 'pipelineId'
  >,
  pipeline: Pipeline,
): WorkItem[] {
  const selected = job.itemIds.map((id) => all.find((item) => item.id === id));
  if (
    selected.some((item) => !item || item.pipelineId !== pipeline.id) ||
    job.pipelineId !== pipeline.id
  )
    throw new AppError(404, 'Work item not found in this pipeline.');
  const items = selected as WorkItem[];
  if (job.kind === 'hotfix_backport') {
    const item = items[0];
    if (
      items.length !== 1 ||
      !item?.hotfix ||
      item.status !== 'ready' ||
      item.stageIndex !== pipeline.stages.length - 1 ||
      !Number.isInteger(job.targetIndex) ||
      job.targetIndex < 0 ||
      job.targetIndex >= pipeline.stages.length - 1 ||
      !/^[a-f0-9]{40}$/.test(job.sourceSha ?? '') ||
      job.sourceSha !== item.hotfix.productionSha ||
      item.commitSha !== job.sourceSha ||
      item.hotfix.appliedStages[String(job.targetIndex)] ||
      item.dependencyIds?.length
    )
      throw new AppError(
        409,
        'Select one production-merged hotfix and an earlier stage still awaiting propagation.',
      );
    return items;
  }
  if (job.kind !== undefined)
    throw new AppError(409, 'Unknown promotion route.');
  validateSelection(items, job.targetIndex, pipeline);
  if (
    all.some(
      (item) =>
        item.stageIndex === job.targetIndex - 1 &&
        items.some((peer) => peer.commitSha === item.commitSha) &&
        !job.itemIds.includes(item.id),
    )
  )
    throw new AppError(
      409,
      'These work items share a squash commit. Select the complete group to avoid promoting unselected changes.',
    );
  return orderPromotion(all, job.itemIds, job.targetIndex);
}
