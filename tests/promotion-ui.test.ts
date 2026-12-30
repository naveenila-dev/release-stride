import { describe, expect, it } from 'vitest';
import {
  canPromoteGroup,
  canPromoteItem,
  promotionGroup,
  promotionSelection,
  togglePromotionSelection,
} from '../src/web/promotion.js';
import type { Board, Promotion, User, WorkItem } from '../src/shared/types.js';
const user: User = {
  id: 'owner',
  email: 'owner@example.com',
  name: 'Owner',
  role: 'developer',
};
const item = {
  id: 'selected',
  ownerId: user.id,
  ownerEmail: user.email,
  stageIndex: 0,
  status: 'in_progress',
} as WorkItem;
const board: Board = {
  pipeline: {
    id: 'pipeline',
    name: 'Pipeline',
    repository: 'org/repo',
    installationId: 1,
    stages: [
      { name: 'Integration', branch: 'integration' },
      { name: 'UAT', branch: 'uat' },
      { name: 'Prod', branch: 'main' },
    ],
    members: [user.email],
    releaseManagers: ['release@example.com'],
    active: true,
    version: 1,
    createdAt: '',
  },
  items: [item],
  promotions: [],
  requests: [],
  activity: [],
};
const manager = { ...user, id: 'release', email: 'release@example.com' };
describe('work item checkbox and promotion eligibility', () => {
  it('enables development selections for the owner and release manager', () => {
    expect(canPromoteItem(board, user, item, false)).toBe(true);
    expect(
      canPromoteItem(
        board,
        user,
        { ...item, ownerId: 'invited:owner@example.com' },
        false,
      ),
    ).toBe(true);
    expect(canPromoteItem(board, manager, item, false)).toBe(true);
    expect(
      canPromoteItem(
        board,
        { ...user, id: 'another', email: 'another@example.com' },
        item,
        false,
      ),
    ).toBe(false);
  });
  it('enables ready cards for release managers through the stage before production', () => {
    expect(
      canPromoteItem(
        board,
        manager,
        { ...item, status: 'ready', stageIndex: 1 },
        false,
      ),
    ).toBe(true);
    expect(
      canPromoteItem(board, user, { ...item, status: 'ready' }, false),
    ).toBe(false);
    expect(
      canPromoteItem(
        board,
        manager,
        { ...item, status: 'ready', stageIndex: 2 },
        false,
      ),
    ).toBe(false);
  });
  it('allows selection of the active PR group, while blocking unrelated or unfinished work', () => {
    const active = {
      itemIds: [item.id, 'companion'],
      targetIndex: 1,
      status: 'awaiting_merge',
    } as Promotion;
    const pending = { ...board, promotions: [active] };
    expect(
      canPromoteItem(pending, manager, { ...item, status: 'ready' }, false),
    ).toBe(true);
    expect(
      canPromoteItem(
        pending,
        manager,
        { ...item, id: 'other', status: 'ready' },
        false,
      ),
    ).toBe(true);
    expect(canPromoteItem(pending, user, item, false)).toBe(true);
    for (const status of ['queued', 'running', 'conflict', 'failed'] as const) {
      expect(
        canPromoteItem(
          { ...pending, promotions: [{ ...active, status }] },
          manager,
          { ...item, status: 'ready' },
          false,
        ),
      ).toBe(false);
    }
  });
  it('disables selections while busy or inactive and ignores canceled jobs', () => {
    expect(canPromoteItem(board, user, item, true)).toBe(false);
    expect(
      canPromoteItem(
        { ...board, pipeline: { ...board.pipeline, active: false } },
        user,
        item,
        false,
      ),
    ).toBe(false);
    const canceled = {
      status: 'failed',
      error: 'Canceled by administrator.',
    } as Promotion;
    expect(
      canPromoteItem({ ...board, promotions: [canceled] }, user, item, false),
    ).toBe(true);
  });
});

describe('visible promotion groups', () => {
  const first = {
    ...item,
    key: 'WI-1',
    status: 'ready',
    stageIndex: 1,
    commitSha: 'shared',
  } as WorkItem;
  const companion = { ...first, id: 'companion', key: 'WI-2' };
  const independent = {
    ...first,
    id: 'independent',
    key: 'WI-3',
    commitSha: 'separate',
  };
  const grouped = { ...board, items: [first, companion, independent] };

  it('selects and deselects the full squash group, retaining independent selections', () => {
    expect(promotionGroup(grouped, first).map((i) => i.id)).toEqual([
      first.id,
      companion.id,
    ]);
    const selected = togglePromotionSelection(
      grouped,
      manager,
      [independent.id],
      first,
      true,
    );
    expect(selected).toEqual([independent.id, first.id, companion.id]);
    expect(
      togglePromotionSelection(grouped, manager, selected, companion, false),
    ).toEqual([independent.id]);
    expect(
      togglePromotionSelection(grouped, manager, selected, first, true),
    ).toEqual(selected);
  });

  it('includes companions from the full board even when search only displays one card', () => {
    // Search is a presentation filter: both the payload and selected count use this selection.
    expect(promotionSelection(grouped, manager, [first.id])).toEqual([
      first.id,
      companion.id,
    ]);
  });

  it('groups an awaiting PR before its items share a commit and ignores past or canceled PRs', () => {
    const active = {
      itemIds: [first.id, independent.id],
      targetIndex: 2,
      status: 'awaiting_merge',
    } as Promotion;
    const pending = { ...grouped, promotions: [active] };
    expect(promotionGroup(pending, first).map((i) => i.id)).toEqual([
      first.id,
      companion.id,
      independent.id,
    ]);
    // A malformed partial PR cannot make an inseparable group eligible.
    expect(canPromoteGroup(pending, manager, first, false)).toBe(false);
    const complete = {
      ...pending,
      promotions: [
        { ...active, itemIds: [first.id, companion.id, independent.id] },
      ],
    };
    expect(promotionSelection(complete, manager, [independent.id])).toEqual([
      first.id,
      companion.id,
      independent.id,
    ]);
    for (const status of ['completed', 'failed'] as const) {
      expect(
        promotionGroup(
          { ...grouped, promotions: [{ ...active, status }] },
          first,
        ),
      ).toEqual([first, companion]);
    }
  });

  it('does not group unrelated stages, missing SHAs, or development work', () => {
    const otherStage = { ...companion, stageIndex: 2 };
    expect(
      promotionGroup({ ...grouped, items: [first, otherStage] }, first),
    ).toEqual([first]);
    const development = { ...first, status: 'in_progress' } as WorkItem;
    expect(
      promotionGroup(
        { ...grouped, items: [development, companion] },
        development,
      ),
    ).toEqual([development]);
    const noSha = { ...first, commitSha: undefined };
    expect(
      promotionGroup(
        { ...grouped, items: [noSha, { ...companion, commitSha: undefined }] },
        noSha,
      ),
    ).toEqual([noSha]);
  });

  it('blocks the whole group when a companion is unready and revalidates after refresh', () => {
    const blocked = {
      ...grouped,
      items: [
        first,
        { ...companion, status: 'conflict' as const },
        independent,
      ],
    };
    expect(canPromoteGroup(blocked, manager, first, false)).toBe(false);
    expect(
      promotionSelection(blocked, manager, [
        first.id,
        companion.id,
        independent.id,
        'deleted',
      ]),
    ).toEqual([independent.id]);
    expect(canPromoteGroup(grouped, user, first, false)).toBe(false);
    expect(canPromoteGroup(grouped, manager, first, true)).toBe(false);
    expect(
      canPromoteGroup(
        { ...grouped, pipeline: { ...board.pipeline, active: false } },
        manager,
        first,
        false,
      ),
    ).toBe(false);
  });
});

it('allows independent stages for every pending promotion state and selects the correct target among multiple PRs', () => {
  const development = { ...item, id: 'development' };
  const ready = {
    ...item,
    id: 'uat-item',
    stageIndex: 0,
    status: 'ready',
  } as WorkItem;
  for (const status of [
    'queued',
    'running',
    'awaiting_merge',
    'conflict',
    'failed',
  ] as const) {
    const production = {
      id: 'production',
      itemIds: ['different-item'],
      targetIndex: 2,
      status,
    } as Promotion;
    const pending = {
      ...board,
      items: [development, ready],
      promotions: [production],
    };
    expect(canPromoteItem(pending, user, development, false)).toBe(true);
    expect(canPromoteItem(pending, manager, ready, false)).toBe(true);
    const sameTarget = {
      ...production,
      id: 'uat',
      targetIndex: 1,
      itemIds: [ready.id],
    };
    const multiple = { ...pending, promotions: [production, sameTarget] };
    expect(canPromoteItem(multiple, manager, ready, false)).toBe(
      status === 'awaiting_merge',
    );
    expect(canPromoteItem(multiple, user, development, false)).toBe(true);
    expect(
      canPromoteItem(multiple, manager, { ...ready, id: 'unselected' }, false),
    ).toBe(true);
  }
});
