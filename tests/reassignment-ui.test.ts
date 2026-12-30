import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Board, WorkItem } from '../src/shared/types.js';
import { ReassignmentForm, ReassignmentReview } from '../src/web/reassignment';
const item: WorkItem = {
  id: 'work',
  pipelineId: 'test',
  key: 'WORK-1',
  title: 'Fix invoice',
  type: 'bug',
  ownerId: 'old-owner',
  ownerEmail: 'old@example.com',
  branch: 'work/000001',
  status: 'ready',
  stageIndex: 0,
  version: 4,
  createdAt: '',
};

it('reviews the previous owner, conflict handoff and retained GitHub access before reassignment', () => {
  const html = renderToStaticMarkup(
    React.createElement(ReassignmentReview, { item, openRequests: 2 }),
  );
  for (const text of [
    'WORK-1',
    'old@example.com',
    '2 open conflict request(s)',
    'PRs, commit groups and stage progress are retained',
    'previous owner retains',
    'GitHub repository access separately',
    'Activity history',
    'close and reopen',
  ])
    expect(html).toContain(text);
});

it('requires a reason and a new pipeline member, and waits for the account directory', () => {
  const board: Board = {
    pipeline: {
      id: 'test',
      name: 'Test',
      repository: 'example/test',
      installationId: 1,
      active: true,
      members: [item.ownerEmail, 'new@example.com'],
      stages: [
        { name: 'Dev', branch: 'dev' },
        { name: 'Prod', branch: 'main' },
      ],
      version: 1,
      createdAt: '',
    },
    items: [item],
    promotions: [],
    requests: [],
    activity: [],
  };
  const html = renderToStaticMarkup(
    React.createElement(ReassignmentForm, {
      board,
      item,
      busy: false,
      onSubmit() {},
    }),
  );
  expect(html).toContain('Loading eligible owners');
  expect(html).toContain('name="ownerEmail" required="" disabled=""');
  expect(html).toContain('value="new@example.com"');
  expect(html).not.toContain('value="old@example.com"');
  expect(html).toContain(
    'name="reason" required="" minLength="5" maxLength="500"',
  );
  expect(html).toContain('disabled="">Reassign work item');
});
