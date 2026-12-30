import type { DeploymentTracking, Pipeline } from '../shared/types.js';
import { AppError } from './domain.js';
import { installation, repoArgs } from './github.js';

export function deploymentState(
  state?: string,
): DeploymentTracking['deployments'][number]['state'] {
  if (state === 'success') return 'deployed';
  if (state === 'failure' || state === 'error') return 'deployment_failed';
  if (['queued', 'pending', 'in_progress'].includes(state ?? ''))
    return 'deploying';
  return state === 'inactive' ? 'inactive' : 'unknown';
}

export async function deploymentTracking(
  pipeline: Pipeline,
  stageIndex: number,
): Promise<DeploymentTracking> {
  const gh = await installation(pipeline),
    repo = repoArgs(pipeline);
  const branch = pipeline.stages[stageIndex].branch;
  const request = { timeout: 4000 };
  const readHead = async () => {
    try {
      return (await gh.repos.getBranch({ ...repo, branch, request })).data
        .commit.sha;
    } catch {
      throw new AppError(
        502,
        'Could not read the stage branch. Check GitHub App Contents read access and the configured branch, then retry.',
      );
    }
  };
  const headSha = await readHead();
  const snapshot: DeploymentTracking = {
    simulated: false,
    checkedAt: '',
    stageIndex,
    branch,
    headSha,
    commitUrl: `https://github.com/${pipeline.repository}/commit/${headSha}`,
    partial: false,
    warnings: [],
    deployments: [],
    workflows: [],
  };
  const [deployments, workflows] = await Promise.allSettled([
    gh.repos.listDeployments({ ...repo, sha: headSha, per_page: 11, request }),
    gh.actions.listWorkflowRunsForRepo({
      ...repo,
      branch,
      head_sha: headSha,
      per_page: 20,
      request,
    }),
  ]);
  if (deployments.status === 'fulfilled') {
    snapshot.partial = deployments.value.data.length > 10;
    // The newest attempt for each environment wins; an older success must not mask a failed retry.
    const latest = new Map<string, (typeof deployments.value.data)[number]>();
    for (const deployment of [...deployments.value.data]
      .sort((a, b) => b.id - a.id)
      .slice(0, 10)) {
      if (deployment.sha !== headSha || latest.has(deployment.environment))
        continue;
      latest.set(deployment.environment, deployment);
    }
    snapshot.deployments = await Promise.all(
      [...latest.values()].map(async (deployment) => {
        const entry: DeploymentTracking['deployments'][number] = {
          id: deployment.id,
          environment: deployment.environment,
          sha: deployment.sha,
          createdAt: deployment.created_at,
          state: 'unknown',
          detail: 'No deployment status reported.',
          logUrl: null,
          environmentUrl: null,
        };
        try {
          const { data } = await gh.repos.listDeploymentStatuses({
            ...repo,
            deployment_id: deployment.id,
            per_page: 1,
            request,
          });
          const status = data[0];
          if (status)
            Object.assign(entry, {
              state: deploymentState(status.state),
              detail: status.state,
              logUrl: status.log_url || status.target_url || null,
              environmentUrl: status.environment_url || null,
            });
        } catch {
          snapshot.warnings.push(
            'Some deployment statuses could not be read. Check Deployments read permission, GitHub availability and rate limits, then refresh.',
          );
          entry.detail = 'Deployment status unavailable. Refresh to retry.';
        }
        return entry;
      }),
    );
  } else {
    snapshot.warnings.push(
      'Deployment evidence unavailable. Grant GitHub App Deployments read permission, approve it on the installation, and check GitHub availability or rate limits before retrying.',
    );
  }
  if (workflows.status === 'fulfilled') {
    snapshot.partial ||= workflows.value.data.total_count > 20;
    snapshot.workflows = workflows.value.data.workflow_runs
      .filter((run) => run.head_sha === headSha && run.head_branch === branch)
      .map((run) => ({
        id: run.id,
        name: run.name || 'Workflow',
        sha: run.head_sha,
        state:
          run.status === 'completed'
            ? (run.conclusion ?? 'unknown')
            : (run.status ?? 'unknown'),
        url: run.html_url,
      }));
  } else {
    snapshot.warnings.push(
      'Workflow runs unavailable. Grant GitHub App Actions read permission, approve it on the installation, and check GitHub availability or rate limits before retrying.',
    );
  }
  // Never present evidence for an outdated head as the current stage snapshot.
  if ((await readHead()) !== headSha)
    throw new AppError(
      409,
      'The stage branch changed while reading deployment evidence. Refresh for the latest commit.',
    );
  snapshot.warnings = [...new Set(snapshot.warnings)];
  snapshot.checkedAt = new Date().toISOString();
  return snapshot;
}

export function demoDeploymentTracking(
  pipeline: Pipeline,
  stageIndex: number,
): DeploymentTracking {
  const sha = 'demo-simulated-commit';
  return {
    simulated: true,
    checkedAt: new Date().toISOString(),
    stageIndex,
    branch: pipeline.stages[stageIndex].branch,
    headSha: sha,
    commitUrl: '',
    partial: false,
    warnings: [],
    workflows: [
      { id: 1, name: 'Example CI (simulated)', sha, state: 'success', url: '' },
    ],
    deployments: [
      {
        id: 1,
        environment: 'Example environment (simulated)',
        sha,
        createdAt: new Date().toISOString(),
        state:
          stageIndex === 0
            ? 'deploying'
            : stageIndex === pipeline.stages.length - 1
              ? 'deployment_failed'
              : 'deployed',
        detail: 'Example outcome only',
        logUrl: null,
        environmentUrl: null,
      },
    ],
  };
}
