import { z } from 'zod';
import type { IntegrationHealth } from '../shared/types.js';

export const deliveryInspectionLimit = 20;
const summaries = z.array(
  z.object({
    installation_id: z.number().int().nullable(),
    repository_id: z.number().int().nullable(),
    event: z.string(),
    delivered_at: z.iso.datetime({ offset: true }),
    status_code: z.number().int().min(0).max(599).nullable(),
  }),
);

// Only summary metadata is read. Never request delivery bodies or return upstream
// messages, repository IDs, delivery IDs, URLs, headers or payloads.
export function webhookDeliveryHealth(
  data: unknown,
  installationId: number,
  repositoryId: number | undefined,
): IntegrationHealth['checks'][number] {
  const result = summaries.safeParse(data);
  const check: IntegrationHealth['checks'][number] = {
    id: 'github-webhook-delivery',
    title: 'GitHub webhook delivery',
    status: 'unknown',
    detail: '',
  };
  const bounded = ` Inspected at most ${deliveryInspectionLimit} recent App-wide delivery attempts; older matching attempts may be outside this window. Inspect GitHub App Recent deliveries for full details.`;
  const finish = (status: typeof check.status, detail: string) => ({
    ...check,
    status,
    detail: detail + bounded,
  });
  if (!Number.isSafeInteger(repositoryId) || repositoryId! <= 0)
    return finish(
      'unknown',
      'Repository identity could not be verified for delivery matching. Restore repository access and refresh integration health.',
    );
  if (!result.success)
    return finish(
      'unknown',
      'GitHub returned incomplete delivery summaries. Refresh integration health and verify Recent deliveries manually.',
    );
  const matching = result.data
    .slice(0, deliveryInspectionLimit)
    .filter(
      (row) =>
        row.installation_id === installationId &&
        row.repository_id === repositoryId &&
        ['push', 'pull_request', 'delete'].includes(row.event),
    );
  if (!matching.length)
    return finish(
      'unknown',
      'No matching Push, Pull request or Branch or tag deletion attempt was found. Push a test change; verify webhook Active, subscriptions and installation repository selection. No matching attempt does not prove the webhook is disabled.',
    );
  const latestTime = Math.max(
    ...matching.map((row) => Date.parse(row.delivered_at)),
  );
  const latest = matching.filter(
    (row) => Date.parse(row.delivered_at) === latestTime,
  );
  if (new Set(latest.map((row) => row.status_code)).size !== 1)
    return finish(
      'unknown',
      'The latest matching attempts have conflicting HTTP outcomes at the same time. Inspect Recent deliveries before retrying.',
    );
  const code = latest[0].status_code;
  const at = new Date(latestTime).toISOString();
  if (code === null)
    return finish(
      'unknown',
      `The latest matching attempt at ${at} has no HTTP result yet. Refresh and inspect its delivery status.`,
    );
  if (code === 202)
    return finish(
      'passed',
      `The latest matching attempt at ${at} received HTTP 202. This confirms queue acceptance only and does not prove signature verification or app processing; check Durable webhook deliveries and Signed webhook processing separately. This does not establish that every event arrived.`,
    );
  if (code >= 200 && code < 300)
    return finish(
      'passed',
      `The latest matching attempt at ${at} received HTTP ${code}. HTTP acceptance does not prove signature verification or app processing; compare Signed webhook processing separately. This does not establish that every event arrived.`,
    );
  if (code >= 300 && code < 400)
    return finish(
      'warning',
      `The latest matching attempt at ${at} received HTTP ${code}, a redirect. Verify the exact deployed webhook callback and inspect the response; a redirect does not establish app processing.`,
    );
  if (code === 0)
    return finish(
      'failed',
      `The latest matching attempt at ${at} has no HTTP response. Check endpoint availability, DNS and TLS in Recent deliveries, repair the cause, then redeliver manually.`,
    );
  if (code >= 400) {
    const recovery =
      code === 401 || code === 403
        ? 'Check that webhook secrets match and inspect endpoint access restrictions.'
        : code === 404
          ? 'Verify the deployed appUrl plus /api/webhooks/github callback and API routing.'
          : code === 429
            ? 'Inspect rate limits and endpoint capacity; wait before redelivering.'
            : code >= 500
              ? 'Check API availability, private server logs and GitHub integration access.'
              : 'Inspect the delivery response and verify JSON payload configuration and endpoint handling.';
    return finish(
      'failed',
      `The latest matching attempt at ${at} received HTTP ${code}. ${recovery} Repair the cause, then redeliver manually; reconcile GitHub to recover missed changes.`,
    );
  }
  return finish(
    'unknown',
    `The latest matching attempt at ${at} has an unrecognized HTTP outcome. Inspect Recent deliveries manually.`,
  );
}
