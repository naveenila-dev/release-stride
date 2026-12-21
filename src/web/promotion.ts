import type { Board, User, WorkItem } from '../shared/types';

export function canPromoteItem(board: Board, user: User, item: WorkItem, busy: boolean) {
  const { pipeline } = board;
  if (!pipeline.active || busy) return false;
  const manager = user.role === 'admin' || !!pipeline.releaseManagers?.includes(user.email);
  const active = board.promotions.find(job => job.status !== 'completed' && job.error !== 'Canceled by administrator.');
  if (item.status === 'in_progress') return item.stageIndex === 0 && (manager || item.ownerEmail === user.email) && !active;
  return manager && item.status === 'ready' && item.stageIndex < pipeline.stages.length - 1 && (!active || (active.status === 'awaiting_merge' && active.itemIds.includes(item.id)));
}
