import type {
  GithubState,
  IntegrationHealth,
  Pipeline,
  WebhookObservation,
} from '../shared/types.js';
import { config, demo } from './config.js';
import { installation, repoArgs } from './github.js';
import { get } from './store.js';
import { requirementChecks, stageRequirements } from './stage-requirements.js';
import {
  deliveryInspectionLimit,
  webhookDeliveryHealth,
} from './webhook-delivery-health.js';

const requiredPermissions = [
  ['contents', 'write', 'Contents'],
  ['pull_requests', 'write', 'Pull requests'],
  ['administration', 'write', 'Administration'],
  ['metadata', 'read', 'Metadata'],
  ['checks', 'read', 'Checks'],
  ['statuses', 'read', 'Commit statuses'],
] as const;
const statusOf = (error: unknown) =>
  error && typeof error === 'object' && 'status' in error
    ? error.status
    : undefined;

export async function integrationHealth(
  pipeline: Pipeline,
): Promise<IntegrationHealth> {
  const [c, observation, state] = await Promise.all([
    config(),
    get<WebhookObservation>(`P#${pipeline.id}`, 'WEBHOOK'),
    get<GithubState>(`P#${pipeline.id}`, 'GITHUB'),
  ]);
  const checks: IntegrationHealth['checks'] = [];
  const add = (
    id: string,
    title: string,
    status: IntegrationHealth['checks'][number]['status'],
    detail: string,
  ) => checks.push({ id, title, status, detail });
  const credentials = !!(c.githubAppId && c.githubPrivateKey);
  add(
    'credentials',
    'GitHub App credentials',
    credentials ? 'passed' : 'failed',
    credentials
      ? 'App ID and private key are configured. Live access is checked below.'
      : 'Configure GitHub App ID and private key in Secrets Manager. OAuth sign-in credentials do not grant repository access.',
  );
  add(
    'webhook-secret',
    'Webhook secret',
    c.githubWebhookSecret ? 'passed' : 'failed',
    c.githubWebhookSecret
      ? 'A webhook secret is configured. Its presence does not prove GitHub uses the same value.'
      : 'Set the same webhook secret in GitHub App settings and Secrets Manager.',
  );
  const queueConfigured = !!process.env.WEBHOOK_QUEUE_URL?.trim();
  add(
    'webhook-queue',
    'Durable queue configuration',
    queueConfigured ? 'passed' : 'failed',
    queueConfigured
      ? 'A webhook queue URL is configured. This does not verify queue access or processor execution. Check Durable webhook deliveries after a signed test push; use the AWS console for backlog and dead-letter recovery.'
      : 'The runtime has no webhook queue URL. Deploy the CDK stack, API and webhook processor together; for a real local API, set WEBHOOK_QUEUE_URL from the stack output. Live deliveries cannot be queued until this is repaired.',
  );
  if (demo) {
    checks.splice(0);
    add(
      'simulation',
      'GitHub access',
      'unknown',
      'Local demo: installation permissions, repository settings and branches are simulated. No GitHub request was made.',
    );
    checks.push(
      ...pipeline.stages.flatMap((_, index) =>
        requirementChecks(index).map((check) => ({
          ...check,
          detail:
            'Local demo: stage requirements are unverified. Inspect requirements and bypass permissions in GitHub for a real installation.',
        })),
      ),
    );
    pipeline.stages.forEach((_, index) =>
      add(
        `branch-protection-${index + 1}`,
        `Stage ${index + 1} protection`,
        'unknown',
        'Local demo: stage protection is not inspected. Verify reviews, required checks and bypass permissions in GitHub for a real installation.',
      ),
    );
  } else if (credentials) {
    try {
      const gh = await installation(pipeline);
      const request = { timeout: 4000 };
      // auth-app selects App JWT authentication for these App endpoints; repository reads
      // below use the configured installation's token. No write probes are used.
      const [
        appResult,
        repoResult,
        webhookResult,
        deliveryResult,
        ...branches
      ] = await Promise.allSettled([
        gh.apps.getInstallation({
          installation_id: pipeline.installationId,
          request,
        }),
        gh.repos.get({ ...repoArgs(pipeline), request }),
        gh.apps.getWebhookConfigForApp({ request }),
        gh.apps.listWebhookDeliveries({
          per_page: deliveryInspectionLimit,
          request,
        }),
        ...pipeline.stages.map((stage) =>
          gh.repos.getBranch({
            ...repoArgs(pipeline),
            branch: stage.branch,
            request,
          }),
        ),
      ]);
      if (deliveryResult.status === 'fulfilled') {
        const repositoryId =
          repoResult.status === 'fulfilled' &&
          repoResult.value.data.full_name?.toLowerCase() ===
            pipeline.repository.toLowerCase()
            ? repoResult.value.data.id
            : undefined;
        checks.push(
          webhookDeliveryHealth(
            deliveryResult.value.data,
            pipeline.installationId,
            repositoryId,
          ),
        );
      } else {
        add(
          'github-webhook-delivery',
          'GitHub webhook delivery',
          'unknown',
          'Could not read GitHub App delivery summaries. Verify App credentials, GitHub availability and rate limits, then retry. Inspect Recent deliveries manually; recorded signed processing remains separate evidence.',
        );
      }
      if (webhookResult.status === 'fulfilled') {
        const data = webhookResult.value.data;
        let expectedUrl: string | undefined;
        try {
          const origin = new URL(c.appUrl);
          if (
            ['https:', 'http:'].includes(origin.protocol) &&
            origin.origin === c.appUrl
          )
            expectedUrl = `${origin.origin}/api/webhooks/github`;
        } catch {
          /* Missing or invalid appUrl leaves comparison unverified. */
        }
        add(
          'webhook-url',
          'Webhook callback URL',
          !expectedUrl || typeof data.url !== 'string'
            ? 'unknown'
            : data.url === expectedUrl
              ? 'passed'
              : 'failed',
          !expectedUrl
            ? 'Set appUrl in Secrets Manager to the deployed origin (scheme and host, without a path or trailing slash), then refresh health. The webhook callback cannot be compared until this is configured.'
            : typeof data.url !== 'string'
              ? 'GitHub did not return a webhook URL. Verify the Webhook URL in GitHub App settings and refresh health.'
              : data.url === expectedUrl
                ? 'The GitHub App Webhook URL matches the configured appUrl plus /api/webhooks/github. This does not prove delivery; verify Active in App settings and send a test push.'
                : 'Set the GitHub App Webhook URL to the deployed appUrl plus /api/webhooks/github. Check appUrl in Secrets Manager first; this App has one webhook URL shared by its installations. Refresh health after correcting it.',
        );
        add(
          'webhook-format',
          'Webhook payload format',
          data.content_type === 'json'
            ? 'passed'
            : data.content_type === 'form'
              ? 'failed'
              : 'unknown',
          data.content_type === 'json'
            ? 'GitHub is configured to send JSON payloads.'
            : data.content_type === 'form'
              ? 'Set Content type to application/json in GitHub App webhook settings. This handler requires JSON payloads.'
              : 'GitHub did not return a recognized payload format. Verify application/json in GitHub App webhook settings and refresh health.',
        );
        const ssl = data.insecure_ssl;
        add(
          'webhook-ssl',
          'Webhook SSL verification',
          ssl === '0' || ssl === 0
            ? 'passed'
            : ssl === '1' || ssl === 1
              ? 'failed'
              : 'unknown',
          ssl === '0' || ssl === 0
            ? 'GitHub is configured to verify the webhook server certificate.'
            : ssl === '1' || ssl === 1
              ? 'Enable SSL verification in GitHub App webhook settings. Repair the deployed endpoint certificate if delivery fails; keep verification enabled.'
              : 'GitHub did not return a recognized SSL verification setting. Verify SSL verification is enabled in GitHub App settings and refresh health.',
        );
      } else {
        for (const [id, title] of [
          ['webhook-url', 'Webhook callback URL'],
          ['webhook-format', 'Webhook payload format'],
          ['webhook-ssl', 'Webhook SSL verification'],
        ]) {
          add(
            id,
            title,
            'unknown',
            'Could not read GitHub App webhook configuration. Verify App credentials, check GitHub availability or rate limits, and retry. Manually verify Webhook URL, application/json, SSL verification and Active in App settings.',
          );
        }
      }
      if (appResult.status === 'fulfilled') {
        const data = appResult.value.data as {
          suspended_at?: string | null;
          permissions?: Record<string, string>;
          events?: string[];
        };
        add(
          'installation',
          'GitHub App installation',
          data.suspended_at ? 'failed' : 'passed',
          data.suspended_at
            ? 'Installation is suspended. Ask the GitHub organization or repository administrator to restore access.'
            : 'The configured installation belongs to this GitHub App and is not suspended.',
        );
        for (const [key, needed, label] of requiredPermissions) {
          const granted = data.permissions?.[key];
          const ok =
            granted === 'write' || (granted === 'read' && needed === 'read');
          add(
            `permission-${key}`,
            `${label} permission`,
            ok ? 'passed' : 'failed',
            ok
              ? `Required ${needed} permission is granted.`
              : `Grant ${label} ${needed} permission in GitHub App settings, then approve updated permissions on this installation.`,
          );
        }
        for (const [key, label] of [
          ['deployments', 'Deployments'],
          ['actions', 'Actions'],
        ] as const) {
          const granted = data.permissions?.[key];
          const ok = granted === 'read' || granted === 'write';
          add(
            `permission-${key}`,
            `${label} permission`,
            ok ? 'passed' : 'warning',
            ok
              ? 'Deployment tracking read permission is granted.'
              : `For deployment tracking, grant ${label} read permission and approve updated permissions on this installation. Promotion does not require this permission.`,
          );
        }
        const ok = ['push', 'pull_request', 'delete'].every((event) =>
          data.events?.includes(event),
        );
        add(
          'subscriptions',
          'Webhook subscriptions',
          ok ? 'passed' : 'failed',
          ok
            ? 'Push, Pull request, and Branch or tag deletion events are subscribed.'
            : 'Subscribe to Push, Pull request, and Branch or tag deletion events in GitHub App settings; approve installation changes.',
        );
      } else {
        add(
          'installation',
          'GitHub App installation',
          [401, 404].includes(Number(statusOf(appResult.reason)))
            ? 'failed'
            : 'unknown',
          'Could not verify the installation. Check the App ID, private key, installation ID, suspension or removal, and GitHub availability; retry.',
        );
      }
      if (repoResult.status === 'fulfilled') {
        const data = repoResult.value.data as {
          archived?: boolean;
          disabled?: boolean;
          full_name?: string;
          allow_squash_merge?: boolean;
          allow_merge_commit?: boolean;
          allow_rebase_merge?: boolean;
        };
        const correctRepo =
          data.full_name?.toLowerCase() === pipeline.repository.toLowerCase();
        add(
          'repository',
          'Repository access',
          correctRepo ? 'passed' : 'failed',
          correctRepo
            ? 'The configured installation can read this repository.'
            : 'Repository identity changed. Verify the pipeline repository and installation selection before promoting.',
        );
        const ok =
          !data.archived &&
          !data.disabled &&
          data.allow_squash_merge === true &&
          data.allow_merge_commit === false &&
          data.allow_rebase_merge === false;
        const incompatible =
          data.archived ||
          data.disabled ||
          data.allow_squash_merge === false ||
          data.allow_merge_commit === true ||
          data.allow_rebase_merge === true;
        add(
          'merge-settings',
          'Repository merge settings',
          ok ? 'passed' : incompatible ? 'failed' : 'unknown',
          ok
            ? 'Repository is active and allows squash merging only. Keep required reviews, checks and branch protections enabled.'
            : incompatible
              ? 'Use an active repository with squash merging enabled and merge commits/rebase merging disabled. Preserve reviews, checks and branch protections.'
              : 'GitHub did not return complete merge settings. Verify squash-only settings in GitHub and refresh health.',
        );
      } else {
        add(
          'repository',
          'Repository access',
          [401, 404].includes(Number(statusOf(repoResult.reason)))
            ? 'failed'
            : 'unknown',
          'Could not read repository settings. Verify repository selection, installation access and permissions; check GitHub availability or rate limits and retry.',
        );
        add(
          'merge-settings',
          'Repository merge settings',
          'unknown',
          'Repository settings could not be inspected. Restore repository access and refresh health.',
        );
      }
      const verifiedStages: boolean[] = [];
      branches.forEach((result, index) => {
        const missing =
          result.status === 'rejected' &&
          statusOf(result.reason) === 404 &&
          repoResult.status === 'fulfilled';
        add(
          `branch-${index + 1}`,
          `Stage branch ${index + 1}`,
          result.status === 'fulfilled'
            ? 'passed'
            : missing
              ? 'failed'
              : 'unknown',
          result.status === 'fulfilled'
            ? 'The configured stage branch is readable.'
            : missing
              ? 'Stage branch is missing or inaccessible. Match this stage number to the pipeline board and verify it in GitHub; restore the intended branch from a reviewed baseline.'
              : 'Could not inspect this stage branch. Restore Contents read access, check GitHub availability and retry.',
        );
        // A branch read can follow a rename/redirect. Do not attribute protection
        // to the configured stage unless both repository and branch match.
        const verified =
          repoResult.status === 'fulfilled' &&
          repoResult.value.data.full_name?.toLowerCase() ===
            pipeline.repository.toLowerCase() &&
          result.status === 'fulfilled' &&
          result.value.data.name === pipeline.stages[index].branch;
        verifiedStages.push(verified);
        const protectedBranch =
          verified && result.status === 'fulfilled'
            ? result.value.data.protected
            : undefined;
        add(
          `branch-protection-${index + 1}`,
          `Stage ${index + 1} protection`,
          protectedBranch === true
            ? 'passed'
            : protectedBranch === false
              ? 'warning'
              : 'unknown',
          protectedBranch === true
            ? 'GitHub reports this stage branch as protected. This does not verify required reviews, required checks or bypass permissions. Inspect branch protection and active rulesets in GitHub; keep the App out of bypass lists.'
            : protectedBranch === false
              ? 'GitHub reports this stage branch as unprotected. Ask a repository administrator to configure branch protection or an active ruleset requiring pull requests, reviews and CI checks. Keep the App out of bypass lists, then refresh health.'
              : 'Stage protection could not be verified for the configured repository and branch. Restore read access, verify stage names and retry. Inspect branch protection and active rulesets in GitHub; do not assume reviews or checks are required.',
        );
      });
      checks.push(...(await stageRequirements(gh, pipeline, verifiedStages)));
    } catch {
      add(
        'github-access',
        'GitHub access',
        'unknown',
        'Could not initialize GitHub diagnostics. Verify App credentials and installation access, then retry.',
      );
    }
  } else {
    add(
      'github-access',
      'GitHub access',
      'unknown',
      'Configure GitHub App credentials before checking installation access, repository settings and stage branches.',
    );
  }
  const webhook =
    demo || !observation
      ? null
      : {
          event: observation.event,
          receivedAt: observation.receivedAt,
          outcome: observation.outcome,
          ...(observation.finishedAt
            ? { finishedAt: observation.finishedAt }
            : {}),
        };
  add(
    'webhook-delivery',
    'Signed webhook processing',
    !webhook
      ? 'unknown'
      : webhook.outcome === 'failed'
        ? 'failed'
        : webhook.outcome === 'processing'
          ? 'warning'
          : 'passed',
    !webhook
      ? 'No matching signed event has been recorded by this version. Push a test change, then inspect GitHub App Recent deliveries, callback URL, secret and HTTP response. Manual reconciliation does not prove webhook delivery.'
      : webhook.outcome === 'processed'
        ? 'The latest recorded matching signed event finished processing. This does not prove every event was delivered; check Recent deliveries for gaps.'
        : webhook.outcome === 'failed'
          ? 'The latest recorded signed event failed processing. Restore integration access, inspect Recent deliveries, and redeliver the failed event; reconcile GitHub to recover missed changes.'
          : 'Processing started but completion is unconfirmed. Refresh; if unchanged, inspect the delivery response and API logs, then redeliver.',
  );
  const unacknowledgedAlerts =
    state?.alerts.filter((alert) => !alert.acknowledgedAt).length ?? 0;
  add(
    'reconciliation',
    'Reconciliation alerts',
    unacknowledgedAlerts ? 'warning' : state ? 'passed' : 'unknown',
    unacknowledgedAlerts
      ? 'Review the outstanding GitHub reconciliation alerts on the pipeline board. Health checks do not acknowledge alerts or update Git progress.'
      : state
        ? 'No outstanding alerts at the last reconciliation. Run Reconcile GitHub for a fresh comparison.'
        : 'No reconciliation snapshot is recorded. Run Reconcile GitHub after restoring access.',
  );
  return {
    simulated: demo,
    checkedAt: new Date().toISOString(),
    checks,
    webhook,
    reconciliation: {
      checkedAt: state?.checkedAt ?? null,
      unacknowledgedAlerts,
    },
  };
}
