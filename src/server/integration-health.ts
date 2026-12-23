import type { GithubState, IntegrationHealth, Pipeline, WebhookObservation } from '../shared/types.js';
import { config, demo } from './config.js';
import { installation, repoArgs } from './github.js';
import { get } from './store.js';

const requiredPermissions = [
  ['contents', 'write', 'Contents'], ['pull_requests', 'write', 'Pull requests'],
  ['administration', 'write', 'Administration'], ['metadata', 'read', 'Metadata'],
  ['checks', 'read', 'Checks'], ['statuses', 'read', 'Commit statuses']
] as const;
const statusOf = (error: unknown) => error && typeof error === 'object' && 'status' in error ? error.status : undefined;

export async function integrationHealth(pipeline: Pipeline): Promise<IntegrationHealth> {
  const [c, observation, state] = await Promise.all([
    config(), get<WebhookObservation>(`P#${pipeline.id}`, 'WEBHOOK'), get<GithubState>(`P#${pipeline.id}`, 'GITHUB')
  ]);
  const checks: IntegrationHealth['checks'] = [];
  const add = (id: string, title: string, status: IntegrationHealth['checks'][number]['status'], detail: string) => checks.push({ id, title, status, detail });
  const credentials = !!(c.githubAppId && c.githubPrivateKey);
  add('credentials', 'GitHub App credentials', credentials ? 'passed' : 'failed', credentials ? 'App ID and private key are configured. Live access is checked below.' : 'Configure GitHub App ID and private key in Secrets Manager. OAuth sign-in credentials do not grant repository access.');
  add('webhook-secret', 'Webhook secret', c.githubWebhookSecret ? 'passed' : 'failed', c.githubWebhookSecret ? 'A webhook secret is configured. Its presence does not prove GitHub uses the same value.' : 'Set the same webhook secret in GitHub App settings and Secrets Manager.');
  if (demo) {
    checks.splice(0);
    add('simulation', 'GitHub access', 'unknown', 'Local demo: installation permissions, repository settings and branches are simulated. No GitHub request was made.');
  } else if (credentials) {
    try {
      const gh = await installation(pipeline);
      const request = { timeout: 4000 };
      // auth-app selects App JWT authentication for this endpoint; repository reads
      // below use the configured installation's token. No write probes are used.
      const [appResult, repoResult, ...branches] = await Promise.allSettled([
        gh.apps.getInstallation({ installation_id: pipeline.installationId, request }),
        gh.repos.get({ ...repoArgs(pipeline), request }),
        ...pipeline.stages.map(stage => gh.repos.getBranch({ ...repoArgs(pipeline), branch: stage.branch, request }))
      ]);
      if (appResult.status === 'fulfilled') {
        const data = appResult.value.data as { suspended_at?: string | null; permissions?: Record<string, string>; events?: string[] };
        add('installation', 'GitHub App installation', data.suspended_at ? 'failed' : 'passed', data.suspended_at ? 'Installation is suspended. Ask the GitHub organization or repository administrator to restore access.' : 'The configured installation belongs to this GitHub App and is not suspended.');
        for (const [key, needed, label] of requiredPermissions) {
          const granted = data.permissions?.[key];
          const ok = granted === 'write' || granted === 'read' && needed === 'read';
          add(`permission-${key}`, `${label} permission`, ok ? 'passed' : 'failed', ok ? `Required ${needed} permission is granted.` : `Grant ${label} ${needed} permission in GitHub App settings, then approve updated permissions on this installation.`);
        }
        for (const [key, label] of [['deployments', 'Deployments'], ['actions', 'Actions']] as const) {
          const granted = data.permissions?.[key];
          const ok = granted === 'read' || granted === 'write';
          add(`permission-${key}`, `${label} permission`, ok ? 'passed' : 'warning', ok ? 'Deployment tracking read permission is granted.' : `For deployment tracking, grant ${label} read permission and approve updated permissions on this installation. Promotion does not require this permission.`);
        }
        const ok = ['push', 'pull_request', 'delete'].every(event => data.events?.includes(event));
        add('subscriptions', 'Webhook subscriptions', ok ? 'passed' : 'failed', ok ? 'Push, Pull request, and Branch or tag deletion events are subscribed.' : 'Subscribe to Push, Pull request, and Branch or tag deletion events in GitHub App settings; approve installation changes.');
      } else {
        add('installation', 'GitHub App installation', [401, 404].includes(Number(statusOf(appResult.reason))) ? 'failed' : 'unknown', 'Could not verify the installation. Check the App ID, private key, installation ID, suspension or removal, and GitHub availability; retry.');
      }
      if (repoResult.status === 'fulfilled') {
        const data = repoResult.value.data as { archived?: boolean; disabled?: boolean; full_name?: string; allow_squash_merge?: boolean; allow_merge_commit?: boolean; allow_rebase_merge?: boolean };
        const correctRepo = data.full_name?.toLowerCase() === pipeline.repository.toLowerCase();
        add('repository', 'Repository access', correctRepo ? 'passed' : 'failed', correctRepo ? 'The configured installation can read this repository.' : 'Repository identity changed. Verify the pipeline repository and installation selection before promoting.');
        const ok = !data.archived && !data.disabled && data.allow_squash_merge === true && data.allow_merge_commit === false && data.allow_rebase_merge === false;
        const incompatible = data.archived || data.disabled || data.allow_squash_merge === false || data.allow_merge_commit === true || data.allow_rebase_merge === true;
        add('merge-settings', 'Repository merge settings', ok ? 'passed' : incompatible ? 'failed' : 'unknown', ok ? 'Repository is active and allows squash merging only. Keep required reviews, checks and branch protections enabled.' : incompatible ? 'Use an active repository with squash merging enabled and merge commits/rebase merging disabled. Preserve reviews, checks and branch protections.' : 'GitHub did not return complete merge settings. Verify squash-only settings in GitHub and refresh health.');
      } else {
        add('repository', 'Repository access', [401, 404].includes(Number(statusOf(repoResult.reason))) ? 'failed' : 'unknown', 'Could not read repository settings. Verify repository selection, installation access and permissions; check GitHub availability or rate limits and retry.');
        add('merge-settings', 'Repository merge settings', 'unknown', 'Repository settings could not be inspected. Restore repository access and refresh health.');
      }
      branches.forEach((result, index) => {
        const missing = result.status === 'rejected' && statusOf(result.reason) === 404 && repoResult.status === 'fulfilled';
        add(`branch-${index + 1}`, `Stage branch ${index + 1}`, result.status === 'fulfilled' ? 'passed' : missing ? 'failed' : 'unknown', result.status === 'fulfilled' ? 'The configured stage branch is readable.' : missing ? 'Stage branch is missing or inaccessible. Match this stage number to the pipeline board and verify it in GitHub; restore the intended branch from a reviewed baseline.' : 'Could not inspect this stage branch. Restore Contents read access, check GitHub availability and retry.');
      });
    } catch {
      add('github-access', 'GitHub access', 'unknown', 'Could not initialize GitHub diagnostics. Verify App credentials and installation access, then retry.');
    }
  } else {
    add('github-access', 'GitHub access', 'unknown', 'Configure GitHub App credentials before checking installation access, repository settings and stage branches.');
  }
  const webhook = demo || !observation ? null : { event: observation.event, receivedAt: observation.receivedAt, outcome: observation.outcome, ...(observation.finishedAt ? { finishedAt: observation.finishedAt } : {}) };
  add('webhook-delivery', 'Signed webhook processing', !webhook ? 'unknown' : webhook.outcome === 'failed' ? 'failed' : webhook.outcome === 'processing' ? 'warning' : 'passed', !webhook ? 'No matching signed event has been recorded by this version. Push a test change, then inspect GitHub App Recent deliveries, callback URL, secret and HTTP response. Manual reconciliation does not prove webhook delivery.' : webhook.outcome === 'processed' ? 'The latest recorded matching signed event finished processing. This does not prove every event was delivered; check Recent deliveries for gaps.' : webhook.outcome === 'failed' ? 'The latest recorded signed event failed processing. Restore integration access, inspect Recent deliveries, and redeliver the failed event; reconcile GitHub to recover missed changes.' : 'Processing started but completion is unconfirmed. Refresh; if unchanged, inspect the delivery response and API logs, then redeliver.');
  const unacknowledgedAlerts = state?.alerts.filter(alert => !alert.acknowledgedAt).length ?? 0;
  add('reconciliation', 'Reconciliation alerts', unacknowledgedAlerts ? 'warning' : state ? 'passed' : 'unknown', unacknowledgedAlerts ? 'Review the outstanding GitHub reconciliation alerts on the pipeline board. Health checks do not acknowledge alerts or update Git progress.' : state ? 'No outstanding alerts at the last reconciliation. Run Reconcile GitHub for a fresh comparison.' : 'No reconciliation snapshot is recorded. Run Reconcile GitHub after restoring access.');
  return { simulated: demo, checkedAt: new Date().toISOString(), checks, webhook, reconciliation: { checkedAt: state?.checkedAt ?? null, unacknowledgedAlerts } };
}
