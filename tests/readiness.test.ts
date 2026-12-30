import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pipeline } from '../src/shared/types.js';
const mocks = vi.hoisted(() => ({ graphql: vi.fn() }));
vi.mock('@octokit/rest', () => ({
  Octokit: class {
    graphql = mocks.graphql;
  },
}));
vi.mock('../src/server/config.js', () => ({
  config: async () => ({ githubAppId: 'app', githubPrivateKey: 'key' }),
}));
import { pullRequestReadiness } from '../src/server/readiness.js';

const pipeline = { repository: 'owner/repo', installationId: 1 } as Pipeline;
const context = (
  name: string,
  status: string,
  conclusion: string | null = null,
) => ({
  __typename: 'CheckRun',
  name,
  status,
  conclusion,
  detailsUrl: `https://github.com/owner/repo/actions/${name}`,
});
function pr(overrides = {}) {
  return {
    number: 10,
    url: 'https://github.com/owner/repo/pull/10',
    state: 'OPEN',
    isDraft: false,
    headRefOid: 'head',
    headRefName: 'promotion/job',
    baseRefName: 'uat',
    headRepository: { nameWithOwner: 'owner/repo' },
    repository: { nameWithOwner: 'owner/repo' },
    reviewDecision: 'APPROVED',
    mergeStateStatus: 'CLEAN',
    mergeable: 'MERGEABLE',
    commits: {
      nodes: [
        {
          commit: {
            oid: 'head',
            statusCheckRollup: {
              contexts: {
                nodes: [],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        },
      ],
    },
    ...overrides,
  };
}
function respond(value: ReturnType<typeof pr>) {
  mocks.graphql.mockResolvedValueOnce({ repository: { pullRequest: value } });
}
function checks(nodes: unknown[], hasNextPage = false) {
  return {
    nodes: [
      {
        commit: {
          oid: 'head',
          statusCheckRollup: {
            contexts: {
              nodes,
              pageInfo: { hasNextPage, endCursor: hasNextPage ? 'next' : null },
            },
          },
        },
      },
    ],
  };
}
const read = () => pullRequestReadiness(pipeline, 10, 'uat', 'promotion/job');
beforeEach(() => vi.resetAllMocks());

describe('GitHub promotion readiness', () => {
  it('reports review requirements, conflicts, failed and running checks with actions and links', async () => {
    respond(
      pr({
        reviewDecision: 'REVIEW_REQUIRED',
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'BLOCKED',
        commits: checks([
          context('test', 'COMPLETED', 'FAILURE'),
          context('build', 'IN_PROGRESS'),
          {
            __typename: 'StatusContext',
            context: 'lint',
            state: 'SUCCESS',
            targetUrl: 'https://github.com/check',
          },
        ]),
      }),
    );
    const result = await read();
    expect(result).toMatchObject({
      headSha: 'head',
      simulated: false,
      reviewDecision: 'REVIEW_REQUIRED',
      checksTruncated: false,
    });
    expect(result.checks.map((c) => c.state)).toEqual([
      'failed',
      'pending',
      'passed',
    ]);
    expect(result.checks[0].url).toContain('/test');
    expect(result.actions.join(' ')).toMatch(/approving reviews/);
    expect(result.actions.join(' ')).toMatch(/Resolve conflicts/);
    expect(result.actions.join(' ')).toMatch(/remaining requirements/);
    expect(result.actions.join(' ')).toMatch(/failed checks/);
    expect(result.actions.join(' ')).toMatch(/Wait for/);
  });

  it('does not infer required reviews by counting approvals or declare a missing rollup successful', async () => {
    respond(
      pr({
        reviewDecision: null,
        mergeable: 'UNKNOWN',
        mergeStateStatus: 'UNKNOWN',
        commits: {
          nodes: [{ commit: { oid: 'head', statusCheckRollup: null } }],
        },
      }),
    );
    const result = await read();
    expect(result.reviewDecision).toBeNull();
    expect(result.checks).toEqual([]);
    expect(result.actions).toContain(
      'GitHub is still determining mergeability. Refresh readiness shortly.',
    );
  });

  it('explains draft, requested changes, and out-of-date branches', async () => {
    respond(
      pr({
        isDraft: true,
        reviewDecision: 'CHANGES_REQUESTED',
        mergeStateStatus: 'BEHIND',
      }),
    );
    expect((await read()).actions.join(' ')).toMatch(
      /ready for review.*requested changes.*Update the PR branch/,
    );
  });

  it('handles completed, failed, pending, and unfamiliar check conclusions conservatively', async () => {
    respond(
      pr({
        commits: checks([
          context('skip', 'COMPLETED', 'SKIPPED'),
          context('neutral', 'COMPLETED', 'NEUTRAL'),
          context('cancel', 'COMPLETED', 'CANCELLED'),
          context('timed', 'COMPLETED', 'TIMED_OUT'),
          context('waiting', 'WAITING'),
          context('empty', 'COMPLETED'),
          { __typename: 'StatusContext', context: 'legacy', state: 'ERROR' },
        ]),
      }),
    );
    expect((await read()).checks.map((c) => c.state)).toEqual([
      'passed',
      'passed',
      'failed',
      'failed',
      'pending',
      'unknown',
      'failed',
    ]);
  });

  it('reads additional check pages, including failures beyond the first page', async () => {
    respond(
      pr({ commits: checks([context('first', 'COMPLETED', 'SUCCESS')], true) }),
    );
    respond(
      pr({ commits: checks([context('second', 'COMPLETED', 'FAILURE')]) }),
    );
    const result = await read();
    expect(result.checks.map((c) => c.state)).toEqual(['passed', 'failed']);
    expect(mocks.graphql.mock.calls[1][1].after).toBe('next');
    expect(result.checksTruncated).toBe(false);
  });

  it('bounds check pagination and explicitly reports incomplete results', async () => {
    mocks.graphql.mockResolvedValue({
      repository: {
        pullRequest: pr({
          commits: checks([context('test', 'IN_PROGRESS')], true),
        }),
      },
    });
    const result = await read();
    expect(mocks.graphql).toHaveBeenCalledTimes(5);
    expect(result.checksTruncated).toBe(true);
    expect(result.actions.join(' ')).toContain('full check list');
  });

  it('rejects mixed commit snapshots if a new push arrives between pages', async () => {
    respond(pr({ commits: checks([], true) }));
    respond(pr({ headRefOid: 'new-head' }));
    await expect(read()).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('PR changed'),
    });
  });

  it.each([
    { baseRefName: 'main' },
    { headRefName: 'unrelated' },
    { headRepository: { nameWithOwner: 'attacker/fork' } },
    { headRepository: null },
    { repository: { nameWithOwner: 'other/repo' } },
  ])(
    'refuses readiness for a mismatched PR identity: %j',
    async (overrides) => {
      respond(pr(overrides));
      await expect(read()).rejects.toMatchObject({ status: 409 });
    },
  );

  it('reports closed and merged PRs with recovery guidance', async () => {
    respond(pr({ state: 'CLOSED' }));
    expect((await read()).actions[0]).toContain('Reopen');
    respond(pr({ state: 'MERGED' }));
    expect((await read()).actions[0]).toContain('Reconcile GitHub');
  });

  it('redacts upstream errors and explains missing integration permissions', async () => {
    mocks.graphql.mockRejectedValue(
      new Error('private-token-sensitive-details'),
    );
    await expect(read()).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining(
        'Checks, and Commit statuses read permissions',
      ),
    });
    await expect(read()).rejects.not.toThrow('private-token');
  });

  it('does not turn missing PRs or missing current commits into clean readiness', async () => {
    mocks.graphql.mockResolvedValueOnce({ repository: { pullRequest: null } });
    await expect(read()).rejects.toMatchObject({ status: 404 });
    respond(pr({ commits: { nodes: [] } }));
    await expect(read()).rejects.toMatchObject({ status: 409 });
  });
});
