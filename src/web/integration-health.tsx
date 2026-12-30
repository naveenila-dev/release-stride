import React, { useEffect, useState } from 'react';
import type { IntegrationHealth } from '../shared/types';
import { WebhookDeliveriesPanel } from './webhook-deliveries';

export function IntegrationHealthPanel({ pipelineId }: { pipelineId: string }) {
  const [data, setData] = useState<IntegrationHealth | null>(null),
    [error, setError] = useState('');
  const [loading, setLoading] = useState(true),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(null);
    setError('');
    fetch(
      `/api/pipelines/${encodeURIComponent(pipelineId)}/integration-health`,
      { credentials: 'same-origin', signal: controller.signal },
    )
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok)
          throw new Error(result.error || 'Could not load integration health.');
        if (!controller.signal.aborted) setData(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [pipelineId, revision]);
  function download() {
    if (!data) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(healthReport(data), null, 2)], {
        type: 'application/json',
      }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'release-stride-integration-health.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section
      className="readiness-panel"
      aria-label="Integration health"
      aria-busy={loading}
    >
      <p>
        Read-only checks of GitHub access, stage protection, recent GitHub
        delivery outcomes and recorded webhook processing. These checks do not
        change repository settings, branches, reviews or Git progress.
      </p>
      <div className="onboarding-actions">
        <button
          className="button"
          disabled={loading}
          onClick={() => setRevision((value) => value + 1)}
        >
          Refresh integration health
        </button>
        <button
          className="button"
          disabled={loading || !data}
          onClick={download}
        >
          Download redacted report
        </button>
      </div>
      <p className="muted">
        The report contains check results and timestamps. Repository, branch and
        pipeline names, people, installation IDs, payloads and credentials are
        omitted. Review it before sharing.
      </p>
      {loading && <p role="status">Checking integration health…</p>}
      {error && (
        <p className="form-error" role="alert">
          {error} Refresh integration health to retry.
        </p>
      )}
      {data && <IntegrationHealthSnapshot data={data} />}
      <WebhookDeliveriesPanel pipelineId={pipelineId} />
    </section>
  );
}

// Explicitly select supported fields; never export a raw API/provider response.
export function healthReport(data: IntegrationHealth) {
  return {
    schemaVersion: 1,
    simulated: data.simulated,
    checkedAt: data.checkedAt,
    checks: data.checks.map(({ id, title, status, detail }) => ({
      id,
      title,
      status,
      detail,
    })),
    webhook: data.webhook
      ? {
          event: data.webhook.event,
          outcome: data.webhook.outcome,
          receivedAt: data.webhook.receivedAt,
          finishedAt: data.webhook.finishedAt,
        }
      : null,
    reconciliation: {
      checkedAt: data.reconciliation.checkedAt,
      unacknowledgedAlerts: data.reconciliation.unacknowledgedAlerts,
    },
  };
}

export function IntegrationHealthSnapshot({
  data,
}: {
  data: IntegrationHealth;
}) {
  return (
    <>
      {data.simulated && (
        <p className="notice">
          SIMULATED · Local demo diagnostics. No GitHub request was made; no
          real delivery is verified.
        </p>
      )}
      <p>
        <small>Checked {new Date(data.checkedAt).toLocaleString()}</small>
      </p>
      <p>
        Stage numbers follow the pipeline board order. Protection results report
        GitHub's branch flag. Separate requirement checks inspect classic
        protection and active branch rules for approving-review counts, named
        status checks, code-owner approvals, stale-review dismissal, latest-push
        approval, required conversation resolution and required workflows.
        Passed means a requirement was observed. Warning means the available
        inspection was complete and found no such requirement. Unknown means the
        evidence was incomplete. Stale-review dismissal removes old approvals
        after new reviewable commits; latest-push approval requires someone
        other than the pusher to approve the most recent reviewable push. These
        settings are separate and do not prove the current PR is approved. Ask a
        repository administrator to review bypass permissions and any other
        merge requirements in GitHub, then refresh after changes.
      </p>
      <ul className="readiness-checks">
        {data.checks.map((check) => (
          <li key={check.id}>
            <span
              className={`item-status ${check.status === 'failed' ? 'failed' : check.status === 'warning' ? 'running' : ''}`}
            >
              {check.status}
            </span>
            <span>
              <strong>{check.title}</strong>
              <small>{check.detail}</small>
            </span>
          </li>
        ))}
      </ul>
      <dl>
        <dt>Latest recorded signed event</dt>
        <dd>
          {data.webhook
            ? `${data.webhook.event} · ${data.webhook.outcome} · received ${data.webhook.receivedAt}${data.webhook.finishedAt ? ` · finished ${data.webhook.finishedAt}` : ''}`
            : 'No matching delivery recorded'}
        </dd>
        <dt>Last reconciliation</dt>
        <dd>{data.reconciliation.checkedAt ?? 'Not recorded'}</dd>
        <dt>Outstanding reconciliation alerts</dt>
        <dd>{data.reconciliation.unacknowledgedAlerts}</dd>
      </dl>
      <p>
        A quiet repository may have no recent events. GitHub HTTP delivery and
        recorded signed processing are separate evidence; neither proves every
        event arrived. Inspect GitHub App Recent deliveries after a test push to
        verify delivery. Sign-in and repository access are configured
        separately. Required reviews, checks and branch protections remain
        authoritative.
      </p>
    </>
  );
}
