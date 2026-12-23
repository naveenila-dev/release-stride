import type { Board, User, WorkItem } from '../shared/types';

// An open PR must move as a whole even before its items share a squash SHA.
export function promotionGroup(board: Board, item: WorkItem): WorkItem[] {
  if (item.status === 'in_progress' || item.status === 'creating' || item.status === 'failed') return [item];
  const ids = new Set([item.id]);
  let size: number;
  do {
    size = ids.size;
    const shas = new Set(board.items.filter(i => ids.has(i.id) && i.commitSha).map(i => i.commitSha));
    for (const peer of board.items) {
      if (peer.stageIndex === item.stageIndex && peer.commitSha && shas.has(peer.commitSha)) ids.add(peer.id);
    }
    for (const job of board.promotions) {
      if (job.status === 'awaiting_merge' && job.targetIndex === item.stageIndex + 1 && job.itemIds.some(id => ids.has(id))) {
        for (const id of job.itemIds) ids.add(id);
      }
    }
  } while (size !== ids.size);
  return board.items.filter(i => ids.has(i.id));
}

export function canPromoteGroup(board: Board, user: User, item: WorkItem, busy: boolean) {
  const group = promotionGroup(board, item);
  return group.every(peer => canPromoteItem(board, user, peer, busy));
}

export function promotionSelection(board: Board, user: User, selected: string[]): string[] {
  const ids = new Set<string>();
  for (const id of selected) {
    const item = board.items.find(i => i.id === id);
    if (item && canPromoteGroup(board, user, item, false)) {
      for (const peer of promotionGroup(board, item)) ids.add(peer.id);
    }
  }
  return [...ids];
}

export function togglePromotionSelection(board: Board, user: User, selected: string[], item: WorkItem, checked: boolean): string[] {
  const current = promotionSelection(board, user, selected);
  const group = promotionGroup(board, item).map(peer => peer.id);
  return checked ? promotionSelection(board, user, [...current, item.id]) : current.filter(id => !group.includes(id));
}

export function canPromoteItem(board: Board, user: User, item: WorkItem, busy: boolean) {
  const { pipeline } = board;
  if (!pipeline.active || busy) return false;
  const manager = user.role === 'admin' || !!pipeline.releaseManagers?.includes(user.email);
  const active = board.promotions.find(job => job.status !== 'completed' && job.error !== 'Canceled by administrator.');
  if (item.status === 'in_progress') return item.stageIndex === 0 && (manager || item.ownerEmail === user.email) && !active;
  return manager && item.status === 'ready' && item.stageIndex < pipeline.stages.length - 1 && (!active || (active.status === 'awaiting_merge' && active.itemIds.includes(item.id)));
}
