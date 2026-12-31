import type { Pipeline, WorkItem } from './types.js';

export function initialStageIndex(pipeline: Pipeline, item: WorkItem) {
  return item.hotfix ? pipeline.stages.length - 1 : 0;
}

// Production Git progress and backport progress are separate, durable evidence.
export function initialMergeState(
  pipeline: Pipeline,
  item: WorkItem,
  sha: string,
  prNumber: number,
): WorkItem {
  const index = initialStageIndex(pipeline, item);
  return {
    ...item,
    sourcePr: prNumber,
    commitSha: sha,
    status: 'ready',
    version: item.version + 1,
    ...(item.hotfix
      ? {
          hotfix: {
            ...item.hotfix,
            productionSha: sha,
            appliedStages: {
              ...item.hotfix.appliedStages,
              [index]: { sha, prNumber, mergedAt: new Date().toISOString() },
            },
          },
        }
      : {}),
  };
}
