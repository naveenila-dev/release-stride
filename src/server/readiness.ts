import { AppError, validatePullRequestBranches } from './domain.js';
import { installation, repoArgs } from './github.js';
import type { Pipeline, PromotionReadiness } from '../shared/types.js';

type Context = {
  __typename: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  detailsUrl?: string | null;
  context?: string;
  state?: string;
  targetUrl?: string | null;
};
type PullRequest = {
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  headRefOid: string;
  headRefName: string;
  baseRefName: string;
  headRepository: { nameWithOwner: string } | null;
  repository: { nameWithOwner: string };
  reviewDecision: string | null;
  mergeStateStatus: string;
  mergeable: string;
  commits: {
    nodes: {
      commit: {
        oid: string;
        statusCheckRollup: {
          contexts: {
            nodes: Context[];
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
          };
        } | null;
      };
    }[];
  };
};
const query = `query Readiness($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    number url state isDraft headRefOid headRefName baseRefName mergeable mergeStateStatus reviewDecision
    repository { nameWithOwner } headRepository { nameWithOwner }
    commits(last: 1) { nodes { commit { oid statusCheckRollup {
      contexts(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes {
        __typename
        ... on CheckRun { name status conclusion detailsUrl }
        ... on StatusContext { context state targetUrl }
      } }
    } } } }
  } }
}`;

export function readinessActions(
  pr: Pick<
    PullRequest,
    'state' | 'isDraft' | 'reviewDecision' | 'mergeable' | 'mergeStateStatus'
  >,
): string[] {
  if (pr.state === 'MERGED')
    return ['This PR is already merged. Reconcile GitHub to update the board.'];
  if (pr.state === 'CLOSED')
    return [
      'Reopen the PR in GitHub before promoting, or cancel the promotion.',
    ];
  const actions: string[] = [];
  if (pr.isDraft) actions.push('Mark the PR ready for review in GitHub.');
  if (pr.reviewDecision === 'REVIEW_REQUIRED')
    actions.push(
      'Request the required approving reviews, including any code owner approvals, in GitHub.',
    );
  if (pr.reviewDecision === 'CHANGES_REQUESTED')
    actions.push(
      'Address the requested changes and ask the reviewers to review again.',
    );
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY')
    actions.push(
      'Resolve conflicts on the PR branch and push the resolution, then rerun checks and request review.',
    );
  if (pr.mergeStateStatus === 'BEHIND')
    actions.push(
      'Update the PR branch with its target branch in GitHub, then rerun checks and request review.',
    );
  if (pr.mergeStateStatus === 'BLOCKED')
    actions.push(
      'Open the GitHub PR merge box for remaining requirements, such as missing checks, unresolved conversations, or repository rules.',
    );
  if (pr.mergeStateStatus === 'UNKNOWN' || pr.mergeable === 'UNKNOWN')
    actions.push(
      'GitHub is still determining mergeability. Refresh readiness shortly.',
    );
  if (pr.mergeStateStatus === 'UNSTABLE')
    actions.push(
      'Inspect the non-passing checks in GitHub and complete any required checks before promoting.',
    );
  return actions;
}

export async function pullRequestReadiness(
  pipeline: Pipeline,
  prNumber: number,
  base: string,
  head: string,
): Promise<PromotionReadiness> {
  const gh = await installation(pipeline);
  const checks: PromotionReadiness['checks'] = [];
  let first: PullRequest | undefined,
    after: string | null = null,
    checksTruncated = false;
  // Bound large repositories to five pages so diagnostics fit the API timeout.
  for (let page = 0; page < 5; page++) {
    let result: { repository: { pullRequest: PullRequest | null } | null };
    try {
      result = await gh.graphql(query, {
        ...repoArgs(pipeline),
        number: prNumber,
        after,
        request: { timeout: 4000 },
      });
    } catch {
      throw new AppError(
        502,
        'Could not read GitHub readiness. Check the GitHub App installation and Pull requests, Checks, and Commit statuses read permissions, then retry.',
      );
    }
    const pr = result.repository?.pullRequest;
    if (!pr)
      throw new AppError(
        404,
        'Pull request not found in this repository. Check the GitHub App installation.',
      );
    validatePullRequestBranches(
      {
        base: {
          ref: pr.baseRefName,
          repo: { full_name: pr.repository.nameWithOwner },
        },
        head: {
          ref: pr.headRefName,
          repo: pr.headRepository
            ? { full_name: pr.headRepository.nameWithOwner }
            : null,
        },
      },
      pipeline.repository,
      base,
      head,
    );
    if (first && first.headRefOid !== pr.headRefOid)
      throw new AppError(
        409,
        'The PR changed while reading checks. Refresh readiness for the latest commit.',
      );
    first ??= pr;
    const commit = pr.commits.nodes[0]?.commit;
    if (!commit || commit.oid !== pr.headRefOid)
      throw new AppError(
        409,
        'GitHub has not returned checks for the current PR commit. Refresh readiness shortly.',
      );
    const contexts = commit.statusCheckRollup?.contexts;
    for (const context of contexts?.nodes ?? []) {
      const detail =
        context.__typename === 'CheckRun'
          ? context.status === 'COMPLETED'
            ? (context.conclusion ?? 'UNKNOWN')
            : (context.status ?? 'UNKNOWN')
          : (context.state ?? 'UNKNOWN');
      const state = ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(detail)
        ? 'passed'
        : [
              'FAILURE',
              'ERROR',
              'CANCELLED',
              'TIMED_OUT',
              'ACTION_REQUIRED',
              'STARTUP_FAILURE',
              'STALE',
            ].includes(detail)
          ? 'failed'
          : [
                'PENDING',
                'QUEUED',
                'IN_PROGRESS',
                'WAITING',
                'REQUESTED',
                'EXPECTED',
              ].includes(detail)
            ? 'pending'
            : 'unknown';
      checks.push({
        name: context.name ?? context.context ?? 'Unnamed check',
        state,
        detail,
        url: context.detailsUrl ?? context.targetUrl ?? null,
      });
    }
    checksTruncated = contexts?.pageInfo.hasNextPage ?? false;
    if (!checksTruncated) break;
    after = contexts?.pageInfo.endCursor ?? null;
    if (!after) break;
  }
  const pr = first!;
  const actions = readinessActions(pr);
  if (pr.state === 'OPEN') {
    if (checks.some((check) => check.state === 'failed'))
      actions.push(
        'Inspect failed checks below, fix the cause, and rerun them in GitHub. Some checks may be optional.',
      );
    if (checks.some((check) => check.state === 'pending'))
      actions.push(
        'Wait for running or queued checks to finish. Inspect GitHub for checks that need manual action.',
      );
    if (checks.some((check) => check.state === 'unknown'))
      actions.push(
        'Inspect checks with unknown results in GitHub before promoting.',
      );
  }
  if (checksTruncated)
    actions.push(
      'The check list is incomplete (up to 500 checks shown). Open GitHub for the full check list.',
    );
  return {
    prNumber: pr.number,
    prUrl: pr.url,
    headSha: pr.headRefOid,
    checkedAt: new Date().toISOString(),
    simulated: false,
    state: pr.state,
    reviewDecision: pr.reviewDecision,
    mergeState: pr.mergeStateStatus,
    actions,
    checks,
    checksTruncated,
  };
}

export function demoReadiness(prNumber: number): PromotionReadiness {
  return {
    prNumber,
    prUrl: '',
    headSha: 'demo-simulated',
    checkedAt: new Date().toISOString(),
    simulated: true,
    state: 'OPEN',
    reviewDecision: 'APPROVED',
    mergeState: 'CLEAN',
    actions: [],
    checks: [
      {
        name: 'Example CI (simulated)',
        state: 'passed',
        detail: 'SUCCESS',
        url: null,
      },
    ],
    checksTruncated: false,
  };
}
