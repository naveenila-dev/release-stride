import { expect, it } from 'vitest';
import {
  dependencyOrder,
  promotionOrder,
  reachedStage,
} from '../src/shared/dependencies.js';
import {
  dependencyIdsSchema,
  validateDependencies,
} from '../src/server/dependencies.js';
import type { WorkItem } from '../src/shared/types.js';

const item = (
  id: string,
  dependencyIds: string[] = [],
  patch: Partial<WorkItem> = {},
): WorkItem => ({
  id,
  key: id.toUpperCase(),
  pipelineId: 'pipeline',
  title: id,
  type: 'task',
  ownerId: 'owner',
  ownerEmail: 'owner@example.com',
  branch: `work/${id}`,
  stageIndex: 0,
  status: 'ready',
  commitSha: id.repeat(40),
  dependencyIds,
  createdAt: '',
  version: 1,
  ...patch,
});
const a = item('a'),
  b = item('b', ['a']),
  c = item('c', ['b']);

it('orders transitive prerequisites before dependents while preserving independent caller order', () => {
  expect(
    promotionOrder([a, b, c, item('d')], ['d', 'c', 'b', 'a'], 1).map(
      (i) => i.id,
    ),
  ).toEqual(['d', 'a', 'b', 'c']);
  expect(dependencyOrder([a, b, c], ['c']).map((i) => i.id)).toEqual([
    'a',
    'b',
    'c',
  ]);
});

it('requires prerequisites at the exact destination, or selected together', () => {
  expect(() => promotionOrder([a, b], ['b'], 1)).toThrow('B requires A');
  expect(promotionOrder([{ ...a, stageIndex: 1 }, b], ['b'], 1)).toEqual([b]);
  expect(() =>
    promotionOrder(
      [
        { ...a, stageIndex: 1 },
        { ...b, stageIndex: 1 },
      ],
      ['b'],
      2,
    ),
  ).toThrow('B requires A');
  expect(promotionOrder([{ ...a, stageIndex: 2 }, b], ['b'], 1)).toEqual([b]);
});

it('requires merged development evidence, not just stageIndex zero', () => {
  for (const status of [
    'creating',
    'in_progress',
    'failed',
    'discarded',
  ] as const) {
    expect(reachedStage({ ...a, status }, 0)).toBe(false);
    expect(() => promotionOrder([{ ...a, status }, b], ['b'], 0)).toThrow(
      'B requires A',
    );
  }
  expect(reachedStage({ ...a, commitSha: undefined }, 0)).toBe(false);
  expect(reachedStage(a, 0)).toBe(true);
  expect(reachedStage({ ...a, status: 'conflict' }, 0)).toBe(true);
});

it('rejects missing, cross-pipeline, self and transitive cyclic references', () => {
  expect(() => dependencyOrder([b], ['b'])).toThrow(
    'missing from this pipeline',
  );
  expect(() =>
    dependencyOrder([{ ...a, pipelineId: 'other' }, b], ['b']),
  ).toThrow('missing from this pipeline');
  expect(() =>
    validateDependencies([a], { ...a, dependencyIds: ['a'] }),
  ).toThrow('cycle');
  expect(() =>
    validateDependencies([a, b, c], { ...a, dependencyIds: ['c'] }),
  ).toThrow('cycle');
});

it('requires existing active prerequisites, rejects duplicate IDs and limits direct dependencies', () => {
  for (const status of ['creating', 'failed', 'discarded'] as const)
    expect(() => validateDependencies([{ ...a, status }], b)).toThrow(
      'active work items',
    );
  expect(dependencyIdsSchema.safeParse(['a', 'a']).success).toBe(false);
  expect(
    dependencyIdsSchema.safeParse(
      Array.from({ length: 21 }, (_, index) => String(index)),
    ).success,
  ).toBe(false);
  expect(dependencyIdsSchema.safeParse(['']).success).toBe(false);
});

it('keeps shared squash commits together and orders prerequisites before the entire commit', () => {
  const sharedA = { ...a, commitSha: 'shared' },
    sharedC = { ...c, commitSha: 'shared' };
  expect(
    promotionOrder(
      [sharedA, { ...b, dependencyIds: [] }, sharedC],
      ['a', 'c', 'b'],
      1,
    ).map((i) => i.id),
  ).toEqual(['b', 'a', 'c']);
  // A and B inside the same commit are already inseparable; no group cycle exists.
  expect(
    promotionOrder([a, { ...b, commitSha: a.commitSha }], ['a', 'b'], 1).map(
      (i) => i.id,
    ),
  ).toEqual(['a', 'b']);
  // The item DAG is valid, but A/C's shared commit would need to precede and follow B.
  expect(() =>
    promotionOrder([sharedA, b, sharedC], ['a', 'b', 'c'], 1),
  ).toThrow('shared squash groups');
});

it('keeps old records independent when dependencyIds is absent', () => {
  const legacy = { ...a, dependencyIds: undefined };
  expect(promotionOrder([legacy], ['a'], 1)).toEqual([legacy]);
});
