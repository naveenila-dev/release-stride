import { z } from 'zod';
import {
  DependencyError,
  dependencyOrder,
  promotionOrder,
} from '../shared/dependencies.js';
import type { WorkItem } from '../shared/types.js';
import { AppError } from './domain.js';

export const dependencyIdsSchema = z
  .array(z.string().min(1).max(100))
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length, 'Duplicate dependencies.');

export function validateDependencies(all: WorkItem[], item: WorkItem) {
  const graph = [...all.filter((peer) => peer.id !== item.id), item];
  try {
    const dependencies = dependencyOrder(graph, [item.id]).filter(
      (peer) => peer.id !== item.id,
    );
    if (
      dependencies.some((peer) =>
        ['creating', 'failed', 'discarded'].includes(peer.status),
      )
    )
      throw new DependencyError(
        'Dependencies must refer to existing, active work items with a successfully created branch.',
      );
  } catch (error) {
    if (error instanceof DependencyError)
      throw new AppError(409, error.message);
    throw error;
  }
}

export function orderPromotion(
  all: WorkItem[],
  ids: string[],
  targetIndex: number,
) {
  try {
    return promotionOrder(all, ids, targetIndex);
  } catch (error) {
    if (error instanceof DependencyError)
      throw new AppError(409, error.message);
    throw error;
  }
}
