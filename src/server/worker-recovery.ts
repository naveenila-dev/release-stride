import {
  BatchGetBuildsCommand,
  CodeBuildClient,
  type Build,
} from '@aws-sdk/client-codebuild';
import { AppError } from './domain.js';
import { demo } from './config.js';
import { get, lockOwner, promotionOwner } from './store.js';
import type { Pipeline, Promotion, WorkerRecovery } from '../shared/types.js';
const builds = new CodeBuildClient({});
const terminalStates = new Set([
  'SUCCEEDED',
  'FAILED',
  'FAULT',
  'STOPPED',
  'TIMED_OUT',
]);
const failureStates = new Set(['FAILED', 'FAULT', 'STOPPED', 'TIMED_OUT']);

export function matchingBuild(
  build: Build,
  job: Promotion,
  project: string | undefined,
): boolean {
  const variables = build.environment?.environmentVariables ?? [];
  return (
    !!project &&
    build.id === job.buildId &&
    build.projectName === project &&
    variables.filter((variable) => variable.name === 'PIPELINE_ID').length ===
      1 &&
    variables.filter((variable) => variable.name === 'PROMOTION_ID').length ===
      1 &&
    variables.find((variable) => variable.name === 'PIPELINE_ID')?.value ===
      job.pipelineId &&
    variables.find((variable) => variable.name === 'PROMOTION_ID')?.value ===
      job.id
  );
}
export function safeLogsUrl(value: string | undefined): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^(?:[a-z0-9-]+\.)?console\.aws\.amazon\.com(?:\.cn)?$/.test(
        url.hostname,
      ) &&
      url.pathname.startsWith('/cloudwatch/')
    )
      return url.href;
  } catch {
    /* Ignore unexpected provider URLs. */
  }
}

async function worker(job: Promotion): Promise<WorkerRecovery['worker']> {
  if (demo) return { state: 'SIMULATED', terminal: true };
  if (!job.buildId) return { state: 'UNKNOWN', terminal: false };
  let build: Build | undefined;
  try {
    const result = await builds.send(
      new BatchGetBuildsCommand({ ids: [job.buildId] }),
    );
    build = result.builds?.find((value) => value.id === job.buildId);
  } catch {
    return { state: 'UNAVAILABLE', terminal: false, buildId: job.buildId };
  }
  if (!build || !matchingBuild(build, job, process.env.WORKER_PROJECT))
    return { state: 'UNVERIFIED', terminal: false, buildId: job.buildId };
  const status =
    terminalStates.has(build.buildStatus ?? '') ||
    build.buildStatus === 'IN_PROGRESS'
      ? build.buildStatus!
      : 'UNKNOWN';
  const times = (build.phases ?? [])
    .flatMap((phase) => [phase.startTime, phase.endTime])
    .filter((value): value is Date => value instanceof Date)
    .sort((a, b) => b.getTime() - a.getTime());
  return {
    state: status,
    terminal: build.buildComplete === true && terminalStates.has(status),
    buildId: job.buildId,
    phase: build.currentPhase,
    startedAt: build.startTime?.toISOString(),
    endedAt: build.endTime?.toISOString(),
    lastUpdateAt: times[0]?.toISOString(),
    logsUrl: safeLogsUrl(build.logs?.deepLink),
  };
}

export async function stoppedWorker(job: Promotion) {
  const state = await worker(job);
  if (!state.terminal)
    throw new AppError(
      409,
      'Worker termination could not be confirmed. Inspect Worker recovery, verify this promotion’s CodeBuild execution has ended, then retry. The lock is retained.',
    );
  return state;
}

export async function workerRecovery(
  pipeline: Pipeline,
  promotionId?: string,
): Promise<WorkerRecovery> {
  const pk = `P#${pipeline.id}`;
  const selected = promotionId ?? (await lockOwner(pk));
  const job = selected
    ? await get<Promotion>(pk, `PROMO#${selected}`)
    : undefined;
  if (promotionId && !job) throw new AppError(404, 'Promotion not found.');
  const owner = job ? await promotionOwner(pk, job) : selected;
  const ownsLock = !!job && owner === job.id;
  const state = job
    ? await worker(job)
    : { state: owner ? 'UNKNOWN' : 'NO_LOCK', terminal: false };
  const canReconcile =
    ownsLock &&
    !!job &&
    ['queued', 'running'].includes(job.status) &&
    state.terminal &&
    failureStates.has(state.state);
  const canCancel =
    ownsLock &&
    !!job &&
    ['conflict', 'awaiting_merge', 'failed'].includes(job.status) &&
    job.error !== 'Canceled by administrator.' &&
    state.terminal;
  const guidance: string[] = [];
  if (!owner)
    guidance.push(
      'No promotion reservation is held. If an operation still appears unfinished, refresh the board and inspect its history.',
    );
  else if (job && !ownsLock)
    guidance.push(
      'This promotion no longer owns the work item reservation. Refresh and inspect the current promotion before recovery.',
    );
  else if (!job)
    guidance.push(
      'The lock owner has no saved promotion. Inspect CodeBuild and app logs with this owner ID. Do not delete the lock manually; worker termination and remote Git state must be established first.',
    );
  else if (!job.buildId && !demo)
    guidance.push(
      'Build ID is unavailable. Locate the build in CodeBuild by PIPELINE_ID and PROMOTION_ID. Use the documented recovery helper to attach the terminal build; this dashboard cannot safely release an unknown execution.',
    );
  else if (!state.terminal)
    guidance.push(
      'Worker termination is unconfirmed. Wait for the execution to finish, then refresh. For a stuck worker, an AWS operator must stop it in CodeBuild and wait for completion. Do not release the lock while it may still run.',
    );
  else if (canReconcile)
    guidance.push(
      'The worker ended with a failure. Reconcile worker records the failure and retains the lock; inspect the promotion branch and PR before Cancel.',
    );
  else if (['queued', 'running'].includes(job.status))
    guidance.push(
      'The worker succeeded without a terminal app state. Inspect logs and use the documented recovery helper to reattach an existing PR or record failure. The work item reservation remains held.',
    );
  else if (canCancel)
    guidance.push(
      'The worker has ended. Review the promotion branch and PR before Cancel. Cancellation checks for merged PRs, closes unmerged PRs, and releases only this promotion’s lock. To continue the release, resolve conflicts or review and merge through Promotions.',
    );
  else
    guidance.push(
      'App state and lock need review. Reconcile GitHub or follow the recovery guide; do not delete the lock manually.',
    );
  if (!pipeline.active)
    guidance.push(
      'This pipeline is inactive. Reactivate it before using recovery actions.',
    );
  guidance.push(
    'Last progress is a recorded update, not a heartbeat. An old timestamp alone does not prove the worker has stopped.',
  );
  return {
    simulated: demo,
    checkedAt: new Date().toISOString(),
    lockOwner: owner ?? null,
    promotion: job
      ? {
          id: job.id,
          status: job.status,
          requestedBy: job.requestedBy,
          createdAt: job.createdAt,
          lastProgressAt: job.lastProgressAt,
          progress: job.progress,
        }
      : null,
    worker: state,
    canReconcile: canReconcile && pipeline.active,
    canCancel: canCancel && pipeline.active,
    guidance,
  };
}
