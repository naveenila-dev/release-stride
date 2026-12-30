import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Board, User, WorkItem } from '../src/shared/types.js';
import {
  DependenciesForm,
  DependencyPicker,
  DependencySummary,
} from '../src/web/dependencies';
import {
  canPromoteGroup,
  promotionSelection,
  requiredPromotionSelection,
  togglePromotionSelection,
} from '../src/web/promotion';

const user: User = {
  id: 'owner',
  email: 'owner@example.com',
  name: 'Owner',
  role: 'developer',
};
const manager: User = { ...user, role: 'admin' };
const a: WorkItem = {
  id: 'a',
  key: 'DEP-A',
  pipelineId: 'p',
  title: 'Prerequisite',
  type: 'task',
  ownerId: user.id,
  ownerEmail: user.email,
  branch: 'work/a',
  stageIndex: 0,
  status: 'ready',
  commitSha: 'a'.repeat(40),
  version: 2,
  createdAt: '',
};
const b: WorkItem = {
  ...a,
  id: 'b',
  key: 'DEP-B',
  title: 'Dependent',
  branch: 'work/b',
  commitSha: 'b'.repeat(40),
  dependencyIds: ['a'],
};
const board: Board = {
  pipeline: {
    id: 'p',
    name: 'Test',
    repository: 'example/repo',
    installationId: 1,
    members: [user.email],
    stages: [
      { name: 'Dev', branch: 'dev' },
      { name: 'QA', branch: 'qa' },
      { name: 'Prod', branch: 'main' },
    ],
    active: true,
    version: 1,
    createdAt: '',
  },
  items: [a, b],
  promotions: [],
  requests: [],
  activity: [],
};

it('selects prerequisites from the full board in dependency order and removes dependents on deselection', () => {
  expect(
    requiredPromotionSelection(board, manager, b).items.map((item) => item.id),
  ).toEqual(['a', 'b']);
  expect(promotionSelection(board, manager, ['b'])).toEqual(['a', 'b']);
  expect(
    togglePromotionSelection(board, manager, ['a', 'b'], a, false),
  ).toEqual([]);
  expect(
    togglePromotionSelection(board, manager, ['a', 'b'], b, false),
  ).toEqual(['a']);
  expect(canPromoteGroup(board, manager, b, false)).toBe(true);
  expect(canPromoteGroup(board, manager, b, true)).toBe(false);
});

it('expands shared groups of prerequisites and includes transitive requirements', () => {
  const companion = { ...a, id: 'companion', key: 'DEP-COMPANION' };
  const c = {
    ...b,
    id: 'c',
    key: 'DEP-C',
    dependencyIds: ['b'],
    commitSha: 'c'.repeat(40),
  };
  const complete = { ...board, items: [a, companion, b, c] };
  expect(promotionSelection(complete, manager, ['c'])).toEqual([
    'a',
    'companion',
    'b',
    'c',
  ]);
});

it('does not select prerequisites that have already reached the destination after refresh', () => {
  expect(
    promotionSelection(
      { ...board, items: [{ ...a, stageIndex: 1 }, b] },
      manager,
      ['b'],
    ),
  ).toEqual(['b']);
});

it('blocks missing, unready, cross-column and cyclic prerequisites with recovery guidance', () => {
  for (const items of [
    [b],
    [{ ...a, status: 'in_progress' as const }, b],
    [{ ...a, dependencyIds: ['b'] }, b],
  ]) {
    const blocked = { ...board, items };
    expect(canPromoteGroup(blocked, manager, b, false)).toBe(false);
    expect(requiredPromotionSelection(blocked, manager, b).error).toBeTruthy();
    expect(promotionSelection(blocked, manager, ['b'])).toEqual([]);
  }
});

it('preserves development ownership when required work belongs to someone else', () => {
  const own = { ...b, status: 'in_progress' as const, commitSha: undefined };
  const other = {
    ...a,
    status: 'in_progress' as const,
    commitSha: undefined,
    ownerEmail: 'other@example.com',
  };
  const development = { ...board, items: [other, own] };
  expect(canPromoteGroup(development, user, own, false)).toBe(false);
  expect(requiredPromotionSelection(development, user, own).error).toContain(
    'release manager',
  );
  expect(
    requiredPromotionSelection(development, manager, own).items.map(
      (item) => item.id,
    ),
  ).toEqual(['a', 'b']);
});

it('shows declared keys, destination blockers and an accessible picker before merge', () => {
  const html = renderToStaticMarkup(
    React.createElement(DependencySummary, { board, item: b }),
  );
  for (const text of [
    'Requires:',
    'DEP-A',
    'Required in QA',
    'Select required items together',
  ])
    expect(html).toContain(text);
  const form = renderToStaticMarkup(
    React.createElement(DependenciesForm, {
      board,
      item: b,
      busy: false,
      onSubmit: () => {},
    }),
  );
  for (const text of [
    '<fieldset',
    '<legend',
    'Required work items',
    'name="dependencyIds"',
    'value="a"',
    'checked',
    'Save dependencies',
    'before the first development merge',
    'Cycles',
  ])
    expect(form).toContain(text);
  expect(form).not.toContain('value="b"');
  const picker = renderToStaticMarkup(
    React.createElement(DependencyPicker, {
      items: [a, { ...b, status: 'discarded' }],
      busy: true,
    }),
  );
  expect(picker).toContain('<fieldset disabled=""');
  expect(picker).not.toContain('value="b"');
});
