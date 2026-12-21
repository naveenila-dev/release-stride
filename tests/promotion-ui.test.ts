import { describe, expect, it } from 'vitest';
import { canPromoteItem } from '../src/web/promotion.js';
import type { Board, Promotion, User, WorkItem } from '../src/shared/types.js';
const user: User = { id: 'owner', email: 'owner@example.com', name: 'Owner', role: 'developer' };
const item = { id: 'selected', ownerId: user.id, ownerEmail: user.email, stageIndex: 0, status: 'in_progress' } as WorkItem;
const board: Board = { pipeline: { id: 'pipeline', name: 'Pipeline', repository: 'org/repo', installationId: 1, stages: [{ name: 'Integration', branch: 'integration' }, { name: 'UAT', branch: 'uat' }, { name: 'Prod', branch: 'main' }], members: [user.email], releaseManagers: ['release@example.com'], active: true, version: 1, createdAt: '' }, items: [item], promotions: [], requests: [], activity: [] };
const manager = { ...user, id: 'release', email: 'release@example.com' };
describe('work item checkbox and promotion eligibility', () => {
  it('enables development selections for the owner and release manager', () => {
    expect(canPromoteItem(board, user, item, false)).toBe(true);
    expect(canPromoteItem(board, user, { ...item, ownerId: 'invited:owner@example.com' }, false)).toBe(true);
    expect(canPromoteItem(board, manager, item, false)).toBe(true);
    expect(canPromoteItem(board, { ...user, id: 'another', email: 'another@example.com' }, item, false)).toBe(false);
  });
  it('enables ready cards for release managers through the stage before production', () => {
    expect(canPromoteItem(board, manager, { ...item, status: 'ready', stageIndex: 1 }, false)).toBe(true);
    expect(canPromoteItem(board, user, { ...item, status: 'ready' }, false)).toBe(false);
    expect(canPromoteItem(board, manager, { ...item, status: 'ready', stageIndex: 2 }, false)).toBe(false);
  });
  it('allows selection of the active PR group, while blocking unrelated or unfinished work', () => {
    const active = { itemIds: [item.id, 'companion'], status: 'awaiting_merge' } as Promotion;
    const pending = { ...board, promotions: [active] };
    expect(canPromoteItem(pending, manager, { ...item, status: 'ready' }, false)).toBe(true);
    expect(canPromoteItem(pending, manager, { ...item, id: 'other', status: 'ready' }, false)).toBe(false);
    expect(canPromoteItem(pending, user, item, false)).toBe(false);
    for (const status of ['queued', 'running', 'conflict', 'failed'] as const) {
      expect(canPromoteItem({ ...pending, promotions: [{ ...active, status }] }, manager, { ...item, status: 'ready' }, false)).toBe(false);
    }
  });
  it('disables selections while busy or inactive and ignores canceled jobs', () => {
    expect(canPromoteItem(board, user, item, true)).toBe(false);
    expect(canPromoteItem({ ...board, pipeline: { ...board.pipeline, active: false } }, user, item, false)).toBe(false);
    const canceled = { status: 'failed', error: 'Canceled by administrator.' } as Promotion;
    expect(canPromoteItem({ ...board, promotions: [canceled] }, user, item, false)).toBe(true);
  });
});
