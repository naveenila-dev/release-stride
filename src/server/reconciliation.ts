import { initialStageIndex, initialMergeState } from '../shared/hotfix.js';
import { randomUUID } from 'node:crypto';
import { AppError, validatePullRequestBranches } from './domain.js';
import { installation, mergedCommit, repoArgs } from './github.js';
import { recordPromotion } from './promotions.js';
import { get, list, save, writeAll } from './store.js';
import type {
  Activity,
  GithubAlert,
  GithubState,
  Pipeline,
  Promotion,
  WorkItem,
} from '../shared/types.js';

export type BranchChange = {
  branch: string;
  before?: string;
  forced?: boolean;
};
const missing = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'status' in error &&
  error.status === 404;

// Webhook contents are hints only. Read live GitHub state so redelivery cannot roll the board back.
export async function reconcileGithub(
  pipeline: Pipeline,
  change?: BranchChange,
) {
  const pk = `P#${pipeline.id}`,
    gh = await installation(pipeline),
    repo = repoArgs(pipeline);
  const previous = await get<GithubState>(pk, 'GITHUB');
  const timestamp = new Date().toISOString();
  const alerts: GithubAlert[] = (previous?.alerts ?? []).filter(
    (a) => a.kind === 'branch_moved',
  );
  const report = (key: string, kind: GithubAlert['kind'], message: string) => {
    const old = previous?.alerts.find((a) => a.key === key);
    if (!alerts.some((a) => a.key === key))
      alerts.push(old ?? { key, kind, message, createdAt: timestamp });
  };
  const event = async (
    message: string,
    writes: Parameters<typeof writeAll>[0] = [],
  ) => {
    const activity: Activity = {
      id: randomUUID(),
      pipelineId: pipeline.id,
      actor: 'GitHub reconciliation',
      message,
      createdAt: timestamp,
      version: 1,
    };
    await writeAll([
      ...writes,
      { pk, sk: `EVENT#${timestamp}#${activity.id}`, entity: activity },
    ]);
  };
  const [items, jobs] = await Promise.all([
    list<WorkItem>(pk, 'ITEM#'),
    list<Promotion>(pk, 'PROMO#'),
  ]);
  const known = new Map<string, Set<string>>();
  const inspect = async (
    number: number,
    base: string,
    head: string,
    onMerge: (sha: string) => Promise<void>,
  ) => {
    let merged: string | undefined;
    try {
      const { data: pr } = await gh.pulls.get({ ...repo, pull_number: number });
      validatePullRequestBranches(pr, pipeline.repository, base, head);
      if (pr.merged) {
        const sha = await mergedCommit(pipeline, number, base, head);
        if (!known.has(base)) known.set(base, new Set());
        known.get(base)!.add(sha);
        merged = sha;
      } else if (pr.state === 'closed')
        report(
          `closed:${number}`,
          'pr_closed',
          `PR #${number} (${head} → ${base}) was closed without merging. Reopen it or discard/cancel the work.`,
        );
    } catch (error) {
      if (
        missing(error) ||
        (error instanceof AppError && error.status === 409)
      ) {
        report(
          `invalid:${number}`,
          'pr_invalid',
          `PR #${number} could not be verified: ${error instanceof AppError ? error.message : 'PR or branch no longer exists.'}`,
        );
      } else throw error; // Permission/rate-limit/outage failures must never look like deletions.
    }
    if (merged) await onMerge(merged);
  };
  for (const item of items.filter(
    (i) => i.status !== 'discarded' && i.sourcePr,
  )) {
    await inspect(
      item.sourcePr!,
      pipeline.stages[initialStageIndex(pipeline, item)].branch,
      item.branch,
      async (sha) => {
        if (
          item.stageIndex !== initialStageIndex(pipeline, item) ||
          item.status !== 'in_progress'
        )
          return;
        await event(`${item.key}: reconciled merged PR #${item.sourcePr}.`, [
          {
            pk,
            sk: `ITEM#${item.id}`,
            entity: initialMergeState(pipeline, item, sha, item.sourcePr!),
            expected: item.version,
          },
        ]);
      },
    );
  }
  // Discover externally opened PRs too, including a merge delivered before the first push webhook.
  for (const item of items.filter(
    (i) => i.status === 'in_progress' && !i.sourcePr,
  )) {
    const prs = await gh.paginate(gh.pulls.list, {
      ...repo,
      state: 'all',
      head: `${repo.owner}:${item.branch}`,
      base: pipeline.stages[initialStageIndex(pipeline, item)].branch,
      per_page: 100,
    });
    if (!prs.length) continue;
    const number = prs[0].number;
    let merged: string | undefined;
    await inspect(
      number,
      pipeline.stages[initialStageIndex(pipeline, item)].branch,
      item.branch,
      async (sha) => {
        merged = sha;
      },
    );
    await event(`${item.key}: discovered GitHub PR #${number}.`, [
      {
        pk,
        sk: `ITEM#${item.id}`,
        entity: {
          ...item,
          sourcePr: number,
          ...(merged ? initialMergeState(pipeline, item, merged, number) : {}),
          version: item.version + 1,
        },
        expected: item.version,
      },
    ]);
  }
  for (const job of jobs.filter(
    (j) => j.prNumber && j.error !== 'Canceled by administrator.',
  )) {
    await inspect(
      job.prNumber!,
      pipeline.stages[job.targetIndex].branch,
      job.branch,
      async (sha) => {
        if (job.status === 'awaiting_merge')
          await recordPromotion(pipeline, job, sha, 'GitHub reconciliation');
      },
    );
  }
  // Retain the last known stage head while a branch is missing, so recreating it
  // at an unrelated commit cannot silently establish a fresh baseline.
  const heads: Record<string, string> = Object.fromEntries(
    pipeline.stages.flatMap((s) =>
      previous?.heads[s.branch] ? [[s.branch, previous.heads[s.branch]]] : [],
    ),
  );
  const branches = new Set([
    ...pipeline.stages.map((s) => s.branch),
    ...items.filter((i) => i.status === 'in_progress').map((i) => i.branch),
    ...jobs
      .filter((j) => ['awaiting_merge', 'conflict'].includes(j.status))
      .map((j) => j.branch),
  ]);
  for (const branch of branches) {
    try {
      heads[branch] = (
        await gh.repos.getBranch({ ...repo, branch })
      ).data.commit.sha;
    } catch (error) {
      if (!missing(error)) throw error;
      // Auto-deletion after a verified merge is normal.
      const item = items.find((i) => i.branch === branch);
      const job = jobs.find((j) => j.branch === branch);
      const mergedItem =
        item &&
        (await get<WorkItem>(pk, `ITEM#${item.id}`))?.status === 'ready';
      const mergedJob =
        job &&
        (await get<Promotion>(pk, `PROMO#${job.id}`))?.status === 'completed';
      if (mergedItem || mergedJob) continue;
      report(
        `deleted:${branch}`,
        'branch_deleted',
        `Branch ${branch} is missing from GitHub. Restore it before continuing work.`,
      );
      continue;
    }
    if (!pipeline.stages.some((s) => s.branch === branch)) continue;
    const before =
      previous?.heads[branch] ??
      (change?.branch === branch ? change.before : undefined);
    const after = heads[branch];
    if (!before || before === after || /^0+$/.test(before)) continue;
    let expected = false;
    if (!(change?.branch === branch && change.forced)) {
      try {
        const { data } = await gh.repos.compareCommitsWithBasehead({
          ...repo,
          basehead: `${before}...${after}`,
          per_page: 100,
        });
        expected =
          data.status === 'ahead' &&
          data.commits.length === data.total_commits &&
          data.commits.every((c) => known.get(branch)?.has(c.sha));
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
    if (!expected)
      report(
        `moved:${branch}:${before}:${after}`,
        'branch_moved',
        `Unexpected movement on ${branch}: ${before} → ${after}. Review GitHub history and reconcile affected work before acknowledging.`,
      );
  }
  const state: GithubState = {
    heads,
    alerts,
    checkedAt: timestamp,
    version: (previous?.version ?? 0) + 1,
  };
  await save(pk, 'GITHUB', state, previous?.version);
  return state;
}
