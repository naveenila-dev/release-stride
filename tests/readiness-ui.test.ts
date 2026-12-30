import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReadinessSnapshot } from '../src/web/readiness';
import type { PromotionReadiness } from '../src/shared/types';
const data: PromotionReadiness = {
  prNumber: 42,
  prUrl: 'https://github.com/owner/repo/pull/42',
  headSha: 'exact-commit',
  checkedAt: '2026-12-23T00:00:00Z',
  simulated: false,
  state: 'OPEN',
  reviewDecision: 'REVIEW_REQUIRED',
  mergeState: 'BLOCKED',
  actions: ['Request approving reviews.'],
  checks: [
    {
      name: 'CI tests',
      state: 'failed',
      detail: 'FAILURE',
      url: 'https://github.com/owner/repo/actions/runs/1',
    },
  ],
  checksTruncated: false,
};
describe('readiness panel content', () => {
  it('renders the exact commit, actionable reviews, check results and GitHub links', () => {
    const html = renderToStaticMarkup(
      React.createElement(ReadinessSnapshot, { data }),
    );
    expect(html).toContain('exact-commit');
    expect(html).toContain('review required');
    expect(html).toContain('Request approving reviews.');
    expect(html).toContain('failed');
    expect(html).toContain('https://github.com/owner/repo/actions/runs/1');
    expect(html).toContain('Includes optional checks.');
    expect(html).not.toContain('No blockers reported');
  });
  it('labels simulation and incomplete check results and keeps unknown review requirements explicit', () => {
    const html = renderToStaticMarkup(
      React.createElement(ReadinessSnapshot, {
        data: {
          ...data,
          simulated: true,
          checksTruncated: true,
          reviewDecision: null,
        },
      }),
    );
    expect(html).toContain('SIMULATED');
    expect(html).toContain('partial list');
    expect(html).toContain('No review decision reported by GitHub');
  });
  it('warns that absent checks may still be required and rejects executable check links', () => {
    const html = renderToStaticMarkup(
      React.createElement(ReadinessSnapshot, { data: { ...data, checks: [] } }),
    );
    expect(html).toContain(
      'GitHub may still require checks that have not started.',
    );
    const unsafe = renderToStaticMarkup(
      React.createElement(ReadinessSnapshot, {
        data: {
          ...data,
          checks: [
            {
              ...data.checks[0],
              name: '<script>bad</script>',
              url: 'javascript:alert(1)',
            },
          ],
        },
      }),
    );
    expect(unsafe).not.toContain('javascript:');
    expect(unsafe).toContain('&lt;script&gt;');
  });
});
