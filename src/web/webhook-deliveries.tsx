import React, { useEffect, useState } from 'react';
import type {
  WebhookDeliveryHistory,
  WebhookDeliverySummary,
} from '../shared/types';

export function WebhookDeliveriesPanel({ pipelineId }: { pipelineId: string }) {
  const [data, setData] = useState<WebhookDeliveryHistory | null>(null),
    [error, setError] = useState('');
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0),
    [notice, setNotice] = useState('');
  const path = `/api/pipelines/${encodeURIComponent(pipelineId)}/webhook-deliveries`;
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(null);
    setError('');
    fetch(path, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok)
          throw new Error(
            result.error ||
              'Could not load delivery history. Refresh to retry.',
          );
        if (!controller.signal.aborted) setData(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [path, revision]);
  async function retry(delivery: WebhookDeliverySummary) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(
        `${path}/${encodeURIComponent(delivery.deliveryId)}/retry`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: delivery.version }),
        },
      );
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          result.error ||
            'Retry could not be confirmed. Refresh delivery history.',
        );
      setNotice(
        'Retry queued. This does not confirm processing; refresh delivery history to check the result.',
      );
      setRevision((value) => value + 1);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Retry could not be confirmed. Refresh delivery history.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-label="Durable webhook deliveries"
      aria-busy={loading || busy}
    >
      <h3>Durable webhook deliveries</h3>
      <p>
        Latest 20 deliveries that began processing, retained for about 30 days.
        Accepted events may still be waiting in the queue. A 202 response
        confirms queue acceptance, not successful processing.
      </p>
      <button
        className="button"
        disabled={loading || busy}
        onClick={() => {
          setNotice('');
          setRevision((value) => value + 1);
        }}
      >
        Refresh delivery history
      </button>
      {loading && <p role="status">Loading delivery history…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {data && (
        <WebhookDeliverySnapshot data={data} busy={busy} onRetry={retry} />
      )}
    </section>
  );
}

export function WebhookDeliverySnapshot({
  data,
  busy,
  onRetry,
}: {
  data: WebhookDeliveryHistory;
  busy: boolean;
  onRetry: (delivery: WebhookDeliverySummary) => void;
}) {
  if (data.simulated)
    return (
      <p className="notice">
        SIMULATED · Local demo does not enqueue durable deliveries or contact
        AWS. No live queue recovery is demonstrated.
      </p>
    );
  return (
    <>
      {!data.deliveries.length && (
        <p>
          No retained processing receipts. Check GitHub Recent deliveries and
          the AWS queue if a signed event was accepted but has not appeared
          here.
        </p>
      )}
      <ul className="readiness-checks">
        {data.deliveries.map((delivery) => (
          <li key={delivery.deliveryId}>
            <span
              className={`item-status ${delivery.status === 'failed' ? 'failed' : ''}`}
            >
              {delivery.status}
            </span>
            <span>
              <strong>
                {delivery.event} · {delivery.deliveryId}
              </strong>
              <small>
                {delivery.attempts} processing attempt(s) · received{' '}
                {delivery.receivedAt} · updated {delivery.updatedAt}
              </small>
            </span>
            {delivery.status === 'failed' && (
              <button
                className="button"
                disabled={busy}
                onClick={() => onRetry(delivery)}
              >
                Retry failed delivery
              </button>
            )}
          </li>
        ))}
      </ul>
      <p>
        Failures retry automatically up to five queue receives, then move to the
        AWS dead-letter queue. Restore GitHub access before requesting a retry.
        Retries read current GitHub state and preserve promotion checks. They
        can open development PRs and record verified external merges. A failed
        receipt may already have an automatic retry pending; completed receipts
        suppress duplicate processing.
      </p>
      <p>
        If processing stays unconfirmed after a timeout, inspect the processor
        logs and dead-letter queue using the AWS recovery guide. Retrying places
        the event at the queue tail. Queue order reflects arrival, and cannot
        establish the order events happened in GitHub. Payloads and provider
        errors are omitted here and from the redacted report.
      </p>
    </>
  );
}
