import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { BranchRetryReview } from '../src/web/branch-retry';
import type { WorkItem } from '../src/shared/types';
const item: WorkItem = {
  id: 'id',
  pipelineId: 'test',
  key: 'FIX',
  title: 'Fix',
  type: 'bug',
  ownerId: 'user',
  ownerEmail: 'owner@example.com',
  branch: 'work/000042',
  status: 'failed',
  stageIndex: 0,
  version: 4,
  createdAt: '',
};
const render = (simulated = false, busy = false, status = item.status) =>
  renderToStaticMarkup(
    React.createElement(BranchRetryReview, {
      item: { ...item, status },
      simulated,
      busy,
      onRetry() {},
    }),
  );
it('reviews exact branch, preserved metadata and uncertain-creation recovery boundaries', () => {
  const html = render();
  for (const text of [
    'FIX',
    'work/000042',
    'current first-stage branch',
    'same work item, owner and dependencies',
    'no pull request history',
    'installation operator',
    'never adopted, reset or deleted',
    'elapsed time alone',
  ])
    expect(html).toContain(text);
  expect(html).not.toContain('SIMULATED');
});
it('labels simulation and disables repeated or ineligible submissions', () => {
  expect(render(true)).toContain('SIMULATED');
  expect(render(false, true)).toContain('disabled=""');
  expect(render(false, false, 'creating')).toContain('disabled=""');
});
