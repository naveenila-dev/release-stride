import type { WorkItem } from './types.js';

export class DependencyError extends Error {}

export function reachedStage(item: WorkItem, targetIndex: number) {
  return (
    ['ready', 'conflict'].includes(item.status) &&
    !!item.commitSha &&
    (item.hotfix
      ? !!item.hotfix.appliedStages[String(targetIndex)]
      : item.stageIndex >= targetIndex)
  );
}

// Traverse only the requested graph; old records without dependencies need no migration.
export function dependencyOrder(all: WorkItem[], ids: string[]): WorkItem[] {
  const byId = new Map(all.map((item) => [item.id, item]));
  const visiting = new Set<string>(),
    visited = new Set<string>(),
    ordered: WorkItem[] = [];
  function visit(id: string, pipelineId?: string) {
    const item = byId.get(id);
    if (!item || (pipelineId && item.pipelineId !== pipelineId))
      throw new DependencyError(
        'A required work item is missing from this pipeline. Refresh and check its dependencies.',
      );
    if (visiting.has(id))
      throw new DependencyError(
        `Dependency cycle involving ${item.key}. Remove the cycle before promoting.`,
      );
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of item.dependencyIds ?? [])
      visit(dependency, item.pipelineId);
    visiting.delete(id);
    visited.add(id);
    ordered.push(item);
  }
  for (const id of ids) visit(id);
  return ordered;
}

// Selected items must carry any prerequisite that has not reached this destination.
// Collapse shared commits before sorting, because a squash commit is indivisible.
export function promotionOrder(
  all: WorkItem[],
  ids: string[],
  targetIndex: number,
): WorkItem[] {
  const selected = new Set(ids);
  const graph = dependencyOrder(all, ids);
  const items = graph.filter((item) => selected.has(item.id));
  for (const item of items) {
    for (const dependency of dependencyOrder(all, item.dependencyIds ?? [])) {
      if (
        !selected.has(dependency.id) &&
        !reachedStage(dependency, targetIndex)
      ) {
        throw new DependencyError(
          `${item.key} requires ${dependency.key} at the destination. Select its required items together or promote the prerequisite first.`,
        );
      }
    }
  }
  const groupKey = (item: WorkItem) =>
    targetIndex > 0 && item.commitSha
      ? `sha:${item.commitSha}`
      : `id:${item.id}`;
  const byId = new Map(items.map((item) => [item.id, item]));
  const groups = new Map<string, WorkItem[]>();
  // Keep the caller's order for independent work and within each commit group.
  for (const id of ids) {
    const item = byId.get(id)!;
    const key = groupKey(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const visiting = new Set<string>(),
    visited = new Set<string>(),
    ordered: WorkItem[] = [];
  function visitGroup(key: string) {
    if (visiting.has(key))
      throw new DependencyError(
        'Dependencies conflict with shared squash groups. Review the groups and prerequisite order before promoting.',
      );
    if (visited.has(key)) return;
    visiting.add(key);
    for (const item of groups.get(key)!) {
      for (const id of item.dependencyIds ?? []) {
        const dependency = byId.get(id);
        if (dependency && groupKey(dependency) !== key)
          visitGroup(groupKey(dependency));
      }
    }
    visiting.delete(key);
    visited.add(key);
    ordered.push(...groups.get(key)!);
  }
  for (const key of groups.keys()) visitGroup(key);
  return ordered;
}
