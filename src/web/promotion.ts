import type { Board, User, WorkItem } from '../shared/types';
import {
  dependencyOrder,
  promotionOrder,
  reachedStage,
} from '../shared/dependencies';

// An open PR must move as a whole even before its items share a squash SHA.
export function promotionGroup(board: Board, item: WorkItem): WorkItem[] {
  if (
    item.status === 'in_progress' ||
    item.status === 'creating' ||
    item.status === 'failed'
  )
    return [item];
  const ids = new Set([item.id]);
  let size: number;
  do {
    size = ids.size;
    const shas = new Set(
      board.items
        .filter((i) => ids.has(i.id) && i.commitSha)
        .map((i) => i.commitSha),
    );
    for (const peer of board.items) {
      if (
        peer.stageIndex === item.stageIndex &&
        peer.commitSha &&
        shas.has(peer.commitSha)
      )
        ids.add(peer.id);
    }
    for (const job of board.promotions) {
      if (
        job.status === 'awaiting_merge' &&
        job.targetIndex === item.stageIndex + 1 &&
        job.itemIds.some((id) => ids.has(id))
      ) {
        for (const id of job.itemIds) ids.add(id);
      }
    }
  } while (size !== ids.size);
  return board.items.filter((i) => ids.has(i.id));
}

export function canPromoteGroup(
  board: Board,
  user: User,
  item: WorkItem,
  busy: boolean,
) {
  const plan = requiredPromotionSelection(board, user, item);
  return (
    !plan.error &&
    plan.items.every((peer) => canPromoteItem(board, user, peer, busy))
  );
}

export function requiredPromotionSelection(
  board: Board,
  user: User,
  item: WorkItem,
): { items: WorkItem[]; error?: string } {
  const targetIndex = item.status === 'in_progress' ? 0 : item.stageIndex + 1;
  const ids = new Set<string>();
  try {
    let pending = [item];
    while (pending.length) {
      const next = pending.pop()!;
      if (ids.has(next.id)) continue;
      for (const peer of promotionGroup(board, next)) {
        if (
          !canPromoteItem(board, user, peer, false) ||
          peer.stageIndex !== item.stageIndex ||
          (peer.status === 'in_progress') !== (item.status === 'in_progress')
        ) {
          throw new Error(
            `${peer.key} cannot be included from this column. Promote its prerequisites first or ask a release manager.`,
          );
        }
        ids.add(peer.id);
        if (ids.size > 20)
          throw new Error(
            'Required items exceed the 20-item promotion limit. Promote prerequisites in smaller groups first.',
          );
        pending.push(
          ...dependencyOrder(board.items, peer.dependencyIds ?? []).filter(
            (dependency) =>
              !reachedStage(dependency, targetIndex) && !ids.has(dependency.id),
          ),
        );
      }
    }
    const activeJobs = board.promotions.filter(
      (job) =>
        job.targetIndex === targetIndex &&
        job.status !== 'completed' &&
        job.error !== 'Canceled by administrator.' &&
        job.itemIds.some((id) => ids.has(id)),
    );
    if (
      activeJobs.length &&
      (activeJobs.length !== 1 ||
        activeJobs[0].itemIds.length !== ids.size ||
        activeJobs[0].itemIds.some((id) => !ids.has(id)))
    )
      throw new Error(
        'Promote each complete PR group separately. Merge prerequisites first.',
      );
    return { items: promotionOrder(board.items, [...ids], targetIndex) };
  } catch (error) {
    return {
      items: [],
      error:
        error instanceof Error
          ? error.message
          : 'Check required work items before promoting.',
    };
  }
}

export function promotionSelection(
  board: Board,
  user: User,
  selected: string[],
): string[] {
  const ids = new Set<string>();
  for (const id of selected) {
    const item = board.items.find((i) => i.id === id);
    if (item && canPromoteGroup(board, user, item, false)) {
      for (const peer of requiredPromotionSelection(board, user, item).items)
        ids.add(peer.id);
    }
  }
  return [...ids];
}

export function togglePromotionSelection(
  board: Board,
  user: User,
  selected: string[],
  item: WorkItem,
  checked: boolean,
): string[] {
  const current = promotionSelection(board, user, selected);
  const group = promotionGroup(board, item).map((peer) => peer.id);
  if (checked) return promotionSelection(board, user, [...current, item.id]);
  // Removing a prerequisite must also remove selections that would require it.
  return current.filter((id) => {
    const peer = board.items.find((candidate) => candidate.id === id)!;
    return !requiredPromotionSelection(board, user, peer).items.some(
      (required) => group.includes(required.id),
    );
  });
}

export function canPromoteItem(
  board: Board,
  user: User,
  item: WorkItem,
  busy: boolean,
) {
  const { pipeline } = board;
  if (!pipeline.active || busy || item.hotfix) return false;
  const manager =
    user.role === 'admin' || !!pipeline.releaseManagers?.includes(user.email);
  const targetIndex = item.status === 'in_progress' ? 0 : item.stageIndex + 1;
  const active = board.promotions.find(
    (job) =>
      job.targetIndex === targetIndex &&
      job.itemIds.includes(item.id) &&
      job.status !== 'completed' &&
      job.error !== 'Canceled by administrator.',
  );
  if (item.status === 'in_progress')
    return (
      item.stageIndex === 0 &&
      (manager || item.ownerEmail === user.email) &&
      !active
    );
  return (
    manager &&
    item.status === 'ready' &&
    item.stageIndex < pipeline.stages.length - 1 &&
    (!active ||
      (active.status === 'awaiting_merge' && active.itemIds.includes(item.id)))
  );
}
